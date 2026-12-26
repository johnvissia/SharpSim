import { unstable_cache, revalidateTag } from 'next/cache';
import { db } from '@/lib/firebase';
import { canSpendFirestore, recordFirestoreUsage } from '@/lib/firestore-quota';
import { readSnapshot, writeSnapshot, clearSnapshotMemoryCache } from '@/lib/snapshots';
import type { DailyGame, Game, SportName, SportsbookOdds, Team } from '@/lib/types';
import { sportNameMapping } from '@/lib/sports';
import { getConference } from '@/lib/ncaa-conferences';
import { power4TeamNames } from '@/lib/power-4-teams';
import { normalizeTeamName } from '@/lib/team-names';

export const DASHBOARD_CACHE_TAG = 'dashboard-slate-v2';
export const DASHBOARD_TTL_SECONDS = 900; // 15 minutes (saves ~80% of Firestore reads vs 3m)
const MEMORY_TTL_MS = DASHBOARD_TTL_SECONDS * 1000;
const STATIC_META_TTL_MS = 30 * 60 * 1000; // 30 minutes for rankings & model_predictions
const LOGO_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const LINE_LOCK_PRUNE_MS = 72 * 60 * 60 * 1000; // keep locked lines 72h past start
const MISSING_LINES_RETRY_MS = 30 * 60 * 1000; // wait 30m before re-checking Firestore for still-unposted lines
const LOCKED_LINE_SPORTS = new Set<SportName>(['NBA', 'NFL', 'EPL']);

interface LockedGameLine {
  id: string;
  sport: SportName;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  matchupKey: string;
  odds?: Game['odds'];
  allOdds?: SportsbookOdds[];
  lockedAt: number;
}

const LOCKED_LINES_GLOBAL_KEY = '__statloqLockedGameLines__';
const LAST_DAILY_GAMES_CHECK_KEY = '__statloqLastDailyGamesCheck__';

function getLockedLinesMap(): Map<string, LockedGameLine> {
  if (!(globalThis as any)[LOCKED_LINES_GLOBAL_KEY]) {
    (globalThis as any)[LOCKED_LINES_GLOBAL_KEY] = new Map<string, LockedGameLine>();
  }
  return (globalThis as any)[LOCKED_LINES_GLOBAL_KEY];
}

function getLastDailyGamesCheck(): number {
  return Number((globalThis as any)[LAST_DAILY_GAMES_CHECK_KEY] || 0);
}

function setLastDailyGamesCheck(ts: number): void {
  (globalThis as any)[LAST_DAILY_GAMES_CHECK_KEY] = ts;
}

function pruneLockedLines(now: number): void {
  const map = getLockedLinesMap();
  for (const [k, entry] of map.entries()) {
    const startMs = new Date(entry.commenceTime).getTime();
    if (Number.isFinite(startMs) && now - startMs > LINE_LOCK_PRUNE_MS) {
      map.delete(k);
    }
  }
}

let cachedRankings: { expiresAt: number; map: Map<string, { rank: number; conference: string }> } | null = null;
let cachedPredictions: { expiresAt: number; count: number; map: Map<string, any> } | null = null;

export interface DashboardPayload {
  games: Game[];
  cachedAt: string;
  stale?: boolean;
  stats: {
    totalGames: number;
    espnGames: number;
    firestoreGames: number;
    rankingsCount: number;
    predictionsCount: number;
    firestoreDegraded: boolean;
  };
}

const ESPN_SOURCES: Array<{ url: string; slug: string; sport: SportName }> = [
  { url: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard', slug: 'nba', sport: 'NBA' },
  { url: 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard', slug: 'nfl', sport: 'NFL' },
  { url: 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard', slug: 'nhl', sport: 'NHL' },
  { url: 'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard', slug: 'mlb', sport: 'MLB' },
  { url: 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard', slug: 'mens-college-basketball', sport: 'NCAAM' },
  { url: 'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard', slug: 'epl', sport: 'EPL' },
  { url: 'https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/scoreboard', slug: 'mls', sport: 'MLS' },
  { url: 'https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.champions/scoreboard', slug: 'ucl', sport: 'UCL' },
];

const LOGO_SPORTS = [
  'basketball/nba',
  'football/nfl',
  'hockey/nhl',
  'basketball/mens-college-basketball',
  'baseball/mlb',
  'soccer/eng.1',
  'soccer/usa.1',
  'soccer/uefa.champions',
];

const LIVE_SCORE_TTL_MS = 60_000; // 60s refresh for live/in-progress games (0 Firestore reads!)
const STALE_OVERLAY_TTL_MS = 5 * 60_000; // 5m refresh for missing pregame odds / stale statuses (0 Firestore reads!)
const SOCCER_STANDINGS_TTL_MS = 60 * 60_000; // 1h cache for soccer table positions (0 Firestore reads!)
const LIVE_SCORE_CACHE_KEY = '__statloqLiveEspnScores__';
const SOCCER_STANDINGS_CACHE_KEY = '__statloqSoccerStandings__';
const SOCCER_SPORTS = new Set<SportName>(['EPL', 'UCL', 'MLS']);
const SOCCER_STANDINGS_PATHS: Partial<Record<SportName, string>> = {
  EPL: 'soccer/eng.1',
  UCL: 'soccer/uefa.champions',
  MLS: 'soccer/usa.1',
};

function formatOrdinal(n: number): string {
  const v = Math.round(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  const mod100 = v % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${v}th`;
  switch (v % 10) {
    case 1:
      return `${v}st`;
    case 2:
      return `${v}nd`;
    case 3:
      return `${v}rd`;
    default:
      return `${v}th`;
  }
}

async function getSoccerTablePositions(sport: SportName): Promise<Map<string, string>> {
  const path = SOCCER_STANDINGS_PATHS[sport];
  if (!path) return new Map();

  if (!(globalThis as any)[SOCCER_STANDINGS_CACHE_KEY]) {
    (globalThis as any)[SOCCER_STANDINGS_CACHE_KEY] = new Map<
      string,
      { expiresAt: number; map: Map<string, string> }
    >();
  }
  const cache: Map<string, { expiresAt: number; map: Map<string, string> }> = (globalThis as any)[
    SOCCER_STANDINGS_CACHE_KEY
  ];
  const now = Date.now();
  const cached = cache.get(sport);
  if (cached && cached.expiresAt > now) {
    return cached.map;
  }

  const map = new Map<string, string>();
  try {
    const res = await fetch(`https://site.api.espn.com/apis/v2/sports/${path}/standings`, {
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      const children = Array.isArray(data?.children) ? data.children : [];
      for (const group of children) {
        const entries = Array.isArray(group?.standings?.entries) ? group.standings.entries : [];
        for (const entry of entries) {
          const rankStat = (entry?.stats || []).find((s: any) => s?.name === 'rank');
          const rankVal = Number(rankStat?.value);
          const ordinal = formatOrdinal(rankVal);
          if (!ordinal) continue;
          const teamId = entry?.team?.id ? String(entry.team.id) : '';
          const displayName = entry?.team?.displayName ? String(entry.team.displayName).toLowerCase() : '';
          if (teamId) map.set(`id:${teamId}`, ordinal);
          if (displayName) map.set(`name:${displayName}`, ordinal);
        }
      }
    }
  } catch {
    // Non-fatal: omit position if ESPN standings temporarily fail
  }

  if (map.size > 0) {
    cache.set(sport, { expiresAt: now + SOCCER_STANDINGS_TTL_MS, map });
  }
  return map;
}

function lookupSoccerPosition(map: Map<string, string>, teamId?: string, teamName?: string): string | undefined {
  if (teamId) {
    const byId = map.get(`id:${teamId}`);
    if (byId) return byId;
  }
  if (teamName) {
    const byName = map.get(`name:${teamName.toLowerCase()}`);
    if (byName) return byName;
  }
  return undefined;
}

interface LiveScorePatch {
  liveScore: { home: number; away: number };
  statusDetail?: string;
  statusState?: Game['statusState'];
  completed: boolean;
  homeRecord?: string;
  awayRecord?: string;
  odds?: Game['odds'];
  allOdds?: SportsbookOdds[];
}

function parseEspnTeamRecord(competitor: any): string | undefined {
  const recs = competitor?.records;
  if (!recs) return undefined;
  const list = Array.isArray(recs) ? recs : [recs];
  const overall =
    list.find((r: any) => String(r?.type || '').toLowerCase() === 'total') ||
    list.find((r: any) => String(r?.name || '').toLowerCase() === 'overall') ||
    list[0];
  const summary = typeof overall?.summary === 'string' ? overall.summary.trim() : '';
  return summary || undefined;
}

function parseAmericanOddsValue(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toUpperCase();
    if (!trimmed) return 0;
    if (trimmed === 'EVEN' || trimmed === 'EV' || trimmed === 'PK') return 100;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function parseLineNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toUpperCase();
    if (!trimmed) return null;
    if (trimmed === 'PK' || trimmed === 'EVEN' || trimmed === 'EV') return 0;
    const stripped = trimmed.replace(/^[OU]\s*/, '');
    const n = parseFloat(stripped);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function hasCompleteMoneyline(odds?: Game['odds']): boolean {
  return Boolean(odds && (odds.moneyline?.home !== 0 || odds.moneyline?.away !== 0));
}

function isEspnBackedGame(game: Game): boolean {
  return Boolean(game.sportSlug || game.liveScore !== undefined || game.statusState);
}

function mergeGameRecords(base: Game, incoming: Game): Game {
  // Prefer the ESPN-backed record for identity, full team names, logos, live scores, and records.
  const primary = isEspnBackedGame(base)
    ? base
    : isEspnBackedGame(incoming)
      ? incoming
      : base;
  const secondary = primary === base ? incoming : base;

  const primaryHasCompleteMl = hasCompleteMoneyline(primary.odds);
  const secondaryHasCompleteMl = hasCompleteMoneyline(secondary.odds);
  const primaryBooks = primary.allOdds?.length || 0;
  const secondaryBooks = secondary.allOdds?.length || 0;

  let chosenOdds = primary.odds;
  let chosenAllOdds = primary.allOdds;
  let chosenOddsApiId = primary.oddsApiId;

  if (!primaryHasCompleteMl && secondaryHasCompleteMl) {
    chosenOdds = secondary.odds;
    chosenAllOdds = secondary.allOdds && secondary.allOdds.length > 0 ? secondary.allOdds : primary.allOdds;
    chosenOddsApiId = secondary.oddsApiId || primary.oddsApiId;
  } else if (primaryHasCompleteMl === secondaryHasCompleteMl) {
    if (!chosenOdds && secondary.odds) {
      chosenOdds = secondary.odds;
      chosenOddsApiId = secondary.oddsApiId || chosenOddsApiId;
    }
    if (secondaryBooks > primaryBooks) {
      chosenAllOdds = secondary.allOdds;
    }
  }

  return {
    ...primary,
    odds: chosenOdds,
    allOdds: chosenAllOdds,
    oddsApiId: chosenOddsApiId || secondary.oddsApiId,
    modelPrediction: primary.modelPrediction || secondary.modelPrediction,
    homeTeam: {
      ...primary.homeTeam,
      logo: primary.homeTeam.logo || secondary.homeTeam.logo || '',
      record: primary.homeTeam.record || secondary.homeTeam.record,
      rank: primary.homeTeam.rank ?? secondary.homeTeam.rank,
      conference: primary.homeTeam.conference || secondary.homeTeam.conference,
    },
    awayTeam: {
      ...primary.awayTeam,
      logo: primary.awayTeam.logo || secondary.awayTeam.logo || '',
      record: primary.awayTeam.record || secondary.awayTeam.record,
      rank: primary.awayTeam.rank ?? secondary.awayTeam.rank,
      conference: primary.awayTeam.conference || secondary.awayTeam.conference,
    },
  };
}

function dedupeDashboardGames(games: Game[]): Game[] {
  const byKey = new Map<string, Game>();
  for (const game of games) {
    const homeName = normalizeTeamName(game.homeTeam?.name || '');
    const awayName = normalizeTeamName(game.awayTeam?.name || '');
    const dateKey = getEtDateKeyFromIso(game.startTime || '');
    const exactKey = `${game.sport}-${homeName}-${awayName}-${dateKey}`;
    const startMs = new Date(game.startTime || '').getTime();

    let matchKey = byKey.has(exactKey) ? exactKey : '';
    if (!matchKey && homeName && awayName && Number.isFinite(startMs)) {
      for (const [k, existing] of byKey.entries()) {
        if (
          existing.sport === game.sport &&
          normalizeTeamName(existing.homeTeam?.name || '') === homeName &&
          normalizeTeamName(existing.awayTeam?.name || '') === awayName
        ) {
          const existingMs = new Date(existing.startTime || '').getTime();
          if (Number.isFinite(existingMs) && Math.abs(existingMs - startMs) < 24 * 60 * 60 * 1000) {
            matchKey = k;
            break;
          }
        }
      }
    }

    if (matchKey) {
      byKey.set(matchKey, mergeGameRecords(byKey.get(matchKey)!, game));
    } else {
      byKey.set(exactKey, game);
    }
  }
  return Array.from(byKey.values());
}

function parseEspnOdds(
  comp: any,
  home: any,
  away: any
): { odds: Game['odds']; allOdds: SportsbookOdds[] } | null {
  const rawOdds = Array.isArray(comp?.odds) ? comp.odds[0] : null;
  if (!rawOdds) return null;

  const homeAbbr = String(home?.team?.abbreviation || '').toUpperCase();
  const awayAbbr = String(away?.team?.abbreviation || '').toUpperCase();

  // Spread points: prefer ESPN's structured pointSpread, then details, then legacy rawOdds.spread
  let homeSpreadPts: number | null =
    parseLineNumber(rawOdds.pointSpread?.home?.close?.line) ??
    parseLineNumber(rawOdds.pointSpread?.home?.open?.line);
  if (homeSpreadPts === null) {
    const awayPts =
      parseLineNumber(rawOdds.pointSpread?.away?.close?.line) ??
      parseLineNumber(rawOdds.pointSpread?.away?.open?.line);
    if (awayPts !== null) homeSpreadPts = -awayPts;
  }
  if (homeSpreadPts === null && typeof rawOdds.details === 'string' && rawOdds.details.trim()) {
    const dMatch = rawOdds.details.trim().match(/^([A-Za-z0-9]+)\s+([-+]?\d+(?:\.\d+)?)$/);
    if (dMatch) {
      const favAbbr = dMatch[1].toUpperCase();
      const val = parseFloat(dMatch[2]);
      if (favAbbr === homeAbbr) homeSpreadPts = val;
      else if (favAbbr === awayAbbr) homeSpreadPts = -val;
    } else if (/even|pk/i.test(rawOdds.details)) {
      homeSpreadPts = 0;
    }
  }
  if (homeSpreadPts === null && typeof rawOdds.spread === 'number' && Number.isFinite(rawOdds.spread)) {
    homeSpreadPts = rawOdds.spread;
  }

  // Total points: prefer structured total.{over,under}.close.line, then legacy rawOdds.overUnder
  const totalPts =
    parseLineNumber(rawOdds.total?.over?.close?.line) ??
    parseLineNumber(rawOdds.total?.under?.close?.line) ??
    (typeof rawOdds.overUnder === 'number' && Number.isFinite(rawOdds.overUnder) ? rawOdds.overUnder : null) ??
    parseLineNumber(rawOdds.total?.over?.open?.line);

  // Moneyline: prefer ESPN's nested moneyline.{home,away,draw}.close.odds, then legacy *TeamOdds.moneyLine
  const mlHome =
    parseAmericanOddsValue(rawOdds.moneyline?.home?.close?.odds) ||
    parseAmericanOddsValue(rawOdds.homeTeamOdds?.moneyLine) ||
    parseAmericanOddsValue(rawOdds.moneyline?.home?.open?.odds);
  const mlAway =
    parseAmericanOddsValue(rawOdds.moneyline?.away?.close?.odds) ||
    parseAmericanOddsValue(rawOdds.awayTeamOdds?.moneyLine) ||
    parseAmericanOddsValue(rawOdds.moneyline?.away?.open?.odds);
  const mlDraw =
    parseAmericanOddsValue(rawOdds.moneyline?.draw?.close?.odds) ||
    parseAmericanOddsValue(rawOdds.drawOdds?.moneyLine) ||
    parseAmericanOddsValue(rawOdds.moneyline?.draw?.open?.odds);

  const hasMoneyline = mlHome !== 0 || mlAway !== 0;
  if (homeSpreadPts === null && totalPts === null && !hasMoneyline) {
    return null;
  }

  const homeSpreadJuice =
    parseAmericanOddsValue(rawOdds.pointSpread?.home?.close?.odds) ||
    parseAmericanOddsValue(rawOdds.homeTeamOdds?.spreadOdds) ||
    parseAmericanOddsValue(rawOdds.pointSpread?.home?.open?.odds) ||
    -110;
  const awaySpreadJuice =
    parseAmericanOddsValue(rawOdds.pointSpread?.away?.close?.odds) ||
    parseAmericanOddsValue(rawOdds.awayTeamOdds?.spreadOdds) ||
    parseAmericanOddsValue(rawOdds.pointSpread?.away?.open?.odds) ||
    -110;
  const overJuice =
    parseAmericanOddsValue(rawOdds.total?.over?.close?.odds) ||
    parseAmericanOddsValue(rawOdds.overOdds) ||
    parseAmericanOddsValue(rawOdds.total?.over?.open?.odds) ||
    -110;
  const underJuice =
    parseAmericanOddsValue(rawOdds.total?.under?.close?.odds) ||
    parseAmericanOddsValue(rawOdds.underOdds) ||
    parseAmericanOddsValue(rawOdds.total?.under?.open?.odds) ||
    -110;

  const parsedOdds: NonNullable<Game['odds']> = {
    moneyline: { home: mlHome, away: mlAway, draw: mlDraw },
    spread: { points: homeSpreadPts ?? 0, home: homeSpreadJuice, away: awaySpreadJuice },
    total: { points: totalPts ?? 0, over: overJuice, under: underJuice },
  };

  return {
    odds: parsedOdds,
    allOdds: [
      {
        sportsbook: String(rawOdds.provider?.name || rawOdds.provider?.displayName || 'Consensus'),
        odds: parsedOdds,
      },
    ],
  };
}

function getLiveScoreCache(): Map<string, { expiresAt: number; byId: Map<string, LiveScorePatch> }> {
  if (!(globalThis as any)[LIVE_SCORE_CACHE_KEY]) {
    (globalThis as any)[LIVE_SCORE_CACHE_KEY] = new Map();
  }
  return (globalThis as any)[LIVE_SCORE_CACHE_KEY];
}

function getEtDateStrFromMs(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));
  const year = parts.find(p => p.type === 'year')?.value || '';
  const month = parts.find(p => p.type === 'month')?.value || '';
  const day = parts.find(p => p.type === 'day')?.value || '';
  return `${year}${month}${day}`;
}

/**
 * Overlay live scores, stale final statuses, and newly posted ESPN odds
 * on top of the cached `snapshots/dashboard` payload.
 * Makes ZERO Firestore reads and only queries sports/dates that need updates.
 */
async function overlayLiveEspnScores(payload: DashboardPayload): Promise<DashboardPayload> {
  const now = Date.now();
  const sportNeeds = new Map<SportName, { hasLive: boolean; dates: Set<string> }>();

  for (const g of payload.games) {
    const startMs = new Date(g.startTime || '').getTime();
    if (!Number.isFinite(startMs)) continue;

    const isSoccer = SOCCER_SPORTS.has(g.sport);
    const hasOrdinalPosition = (rec?: string) => Boolean(rec && /^\d+(st|nd|rd|th)$/.test(rec));
    const isMissingRecord = isSoccer
      ? !hasOrdinalPosition(g.homeTeam?.record) || !hasOrdinalPosition(g.awayTeam?.record)
      : !g.homeTeam?.record || !g.awayTeam?.record;
    const isFinished = Boolean(g.completed || g.statusState === 'post');
    if (isFinished && !isMissingRecord) continue;

    const isLiveWindow = !isFinished && startMs <= now + 5 * 60_000 && now - startMs <= 4.5 * 60 * 60_000;
    const isStaleUnfinished = !isFinished && now - startMs > 4.5 * 60 * 60_000 && now - startMs <= 48 * 60 * 60_000;
    const isMissingOdds = !isFinished && (!g.odds || !hasCompleteMoneyline(g.odds));

    if (isLiveWindow || isStaleUnfinished || isMissingOdds || isMissingRecord) {
      let entry = sportNeeds.get(g.sport);
      if (!entry) {
        entry = { hasLive: false, dates: new Set() };
        sportNeeds.set(g.sport, entry);
      }
      if (isLiveWindow) entry.hasLive = true;
      entry.dates.add(getEtDateStrFromMs(startMs));
    }
  }
  if (sportNeeds.size === 0) return payload;

  const cache = getLiveScoreCache();
  const mergedPatches = new Map<string, LiveScorePatch>();

  await Promise.allSettled(
    Array.from(sportNeeds.entries()).map(async ([sport, need]) => {
      const src = ESPN_SOURCES.find(s => s.sport === sport);
      if (!src) return;

      // Query at most the 2 closest dates per sport (e.g. yesterday for stale finals + today for live/odds)
      const datesToFetch = Array.from(need.dates).sort().slice(-2);
      const ttl = need.hasLive ? LIVE_SCORE_TTL_MS : STALE_OVERLAY_TTL_MS;

      const isSoccer = SOCCER_SPORTS.has(sport);
      const soccerStandings = isSoccer ? await getSoccerTablePositions(sport) : new Map<string, string>();

      await Promise.allSettled(
        datesToFetch.map(async dt => {
          const cacheKey = `${sport}:${dt}`;
          const cached = cache.get(cacheKey);
          if (cached && cached.expiresAt > now) {
            for (const [id, patch] of cached.byId.entries()) mergedPatches.set(id, patch);
            return;
          }

          try {
            const res = await fetch(`${src.url}?dates=${dt}&limit=100`, { cache: 'no-store' });
            if (!res.ok) return;
            const data = await res.json();
            const byId = new Map<string, LiveScorePatch>();
            for (const ev of data?.events || []) {
              const comp = ev?.competitions?.[0];
              if (!comp) continue;
              const home = comp.competitors?.find((c: any) => c.homeAway === 'home');
              const away = comp.competitors?.find((c: any) => c.homeAway === 'away');
              if (!home || !away) continue;
              const espnOddsParsed = parseEspnOdds(comp, home, away);
              const homeRecord = isSoccer
                ? lookupSoccerPosition(soccerStandings, String(home.team?.id || home.id || ''), String(home.team?.displayName || ''))
                : parseEspnTeamRecord(home);
              const awayRecord = isSoccer
                ? lookupSoccerPosition(soccerStandings, String(away.team?.id || away.id || ''), String(away.team?.displayName || ''))
                : parseEspnTeamRecord(away);
              const patch: LiveScorePatch = {
                liveScore: {
                  home: isNaN(parseInt(home.score, 10)) ? 0 : parseInt(home.score, 10),
                  away: isNaN(parseInt(away.score, 10)) ? 0 : parseInt(away.score, 10),
                },
                statusDetail: comp.status?.type?.detail,
                statusState: comp.status?.type?.state,
                completed: comp.status?.type?.completed ?? comp.status?.type?.state === 'post',
                ...(homeRecord ? { homeRecord } : {}),
                ...(awayRecord ? { awayRecord } : {}),
                ...(espnOddsParsed ? { odds: espnOddsParsed.odds, allOdds: espnOddsParsed.allOdds } : {}),
              };
              byId.set(String(ev.id), patch);
              mergedPatches.set(String(ev.id), patch);
            }
            cache.set(cacheKey, { expiresAt: now + ttl, byId });
          } catch {
            // Non-fatal: keep snapshot state if ESPN temporarily fails
          }
        })
      );
    })
  );

  if (mergedPatches.size === 0) return payload;
  return {
    ...payload,
    games: payload.games.map(g => {
      const patch = mergedPatches.get(g.id);
      if (!patch) return g;

      const updated: Game = {
        ...g,
        liveScore: patch.liveScore,
        statusDetail: patch.statusDetail,
        statusState: patch.statusState,
        completed: patch.completed,
        homeTeam: patch.homeRecord ? { ...g.homeTeam, record: patch.homeRecord } : g.homeTeam,
        awayTeam: patch.awayRecord ? { ...g.awayTeam, record: patch.awayRecord } : g.awayTeam,
      };

      // Only fill missing odds or incomplete moneylines — never overwrite real multi-book lines
      if (patch.odds) {
        if (!g.odds) {
          updated.odds = patch.odds;
          updated.allOdds = patch.allOdds;
        } else if (!hasCompleteMoneyline(g.odds) && hasCompleteMoneyline(patch.odds)) {
          updated.odds = {
            ...g.odds,
            moneyline: patch.odds.moneyline,
            spread: g.odds.spread?.points ? g.odds.spread : patch.odds.spread,
            total: g.odds.total?.points ? g.odds.total : patch.odds.total,
          };
          if (!g.allOdds || g.allOdds.length <= 1) {
            updated.allOdds = patch.allOdds;
          }
        }
      }

      return updated;
    }),
  };
}

let serverLogoCache: { expiresAt: number; map: Map<string, string> } | null = null;
let memoryCache: { expiresAt: number; payload: DashboardPayload } | null = null;
let inFlightPromise: Promise<DashboardPayload> | null = null;

function getEtDateStr(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const year = parts.find(p => p.type === 'year')?.value || '';
  const month = parts.find(p => p.type === 'month')?.value || '';
  const day = parts.find(p => p.type === 'day')?.value || '';
  return `${year}${month}${day}`;
}

function getEtDateKeyFromIso(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const year = parts.find(p => p.type === 'year')?.value || '';
  const month = parts.find(p => p.type === 'month')?.value || '';
  const day = parts.find(p => p.type === 'day')?.value || '';
  return `${year}-${month}-${day}`;
}

async function getServerTeamLogos(): Promise<Map<string, string>> {
  const now = Date.now();
  if (serverLogoCache && serverLogoCache.expiresAt > now) {
    return serverLogoCache.map;
  }

  const map = new Map<string, string>();
  await Promise.allSettled(
    LOGO_SPORTS.map(async sport => {
      try {
        const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sport}/teams?limit=500`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = await res.json();
        const teams = data?.sports?.[0]?.leagues?.[0]?.teams || [];
        for (const t of teams) {
          const td = t?.team;
          if (td?.displayName && td?.logos?.[0]?.href) {
            map.set(String(td.displayName), String(td.logos[0].href));
          }
        }
      } catch {
        // Non-fatal
      }
    })
  );

  if (map.size > 0) {
    serverLogoCache = { expiresAt: now + LOGO_TTL_MS, map };
  }
  return map;
}

/**
 * Fetch only the 3-day Dashboard slate (Yesterday / Today / Tomorrow = 24 ESPN calls vs 80 before).
 */
async function fetchThreeDayEspnSchedule(): Promise<Game[]> {
  const dates = [-1, 0, 1].map(getEtDateStr);
  const [results, eplStandings, uclStandings, mlsStandings] = await Promise.all([
    Promise.allSettled(
      ESPN_SOURCES.flatMap(src =>
        dates.map(async dt => {
          const res = await fetch(`${src.url}?dates=${dt}&limit=100`, { cache: 'no-store' });
          if (!res.ok) return { data: null, src };
          const data = await res.json();
          return { data, src };
        })
      )
    ),
    getSoccerTablePositions('EPL'),
    getSoccerTablePositions('UCL'),
    getSoccerTablePositions('MLS'),
  ]);

  const soccerStandingsBySport: Partial<Record<SportName, Map<string, string>>> = {
    EPL: eplStandings,
    UCL: uclStandings,
    MLS: mlsStandings,
  };

  const byId = new Map<string, Game>();

  for (const r of results) {
    if (r.status !== 'fulfilled' || !r.value.data?.events) continue;
    const { data, src } = r.value;
    const leagueName = data.leagues?.[0]?.name || '';

    for (const ev of data.events) {
      const comp = ev?.competitions?.[0];
      if (!comp) continue;
      const home = comp.competitors?.find((c: any) => c.homeAway === 'home');
      const away = comp.competitors?.find((c: any) => c.homeAway === 'away');
      if (!home || !away) continue;

      const getLogo = (c: any) =>
        c.team?.logo ||
        c.team?.logos?.find((l: any) => l.rel?.includes('default'))?.href ||
        c.team?.logos?.[0]?.href ||
        '';

      const getSafeId = (c: any) => {
        const id1 = c.id;
        const id2 = c.team?.id;
        return id1 && !isNaN(parseInt(id1, 10)) ? String(id1) : String(id2 || '');
      };

      const compNotes = comp.notes?.[0]?.headline || '';
      const leagueContext = [leagueName, compNotes].filter(Boolean).join(' • ');

      const isSoccer = SOCCER_SPORTS.has(src.sport);
      const soccerStandings = isSoccer ? soccerStandingsBySport[src.sport] : undefined;
      const homeRecord =
        isSoccer && soccerStandings
          ? lookupSoccerPosition(soccerStandings, getSafeId(home), String(home.team?.displayName || ''))
          : isSoccer
            ? undefined
            : parseEspnTeamRecord(home);
      const awayRecord =
        isSoccer && soccerStandings
          ? lookupSoccerPosition(soccerStandings, getSafeId(away), String(away.team?.displayName || ''))
          : isSoccer
            ? undefined
            : parseEspnTeamRecord(away);
      const homeTeam: Team = {
        id: getSafeId(home),
        name: String(home.team?.displayName || ''),
        logo: getLogo(home),
        players: [],
        ...(homeRecord ? { record: homeRecord } : {}),
      };
      const awayTeam: Team = {
        id: getSafeId(away),
        name: String(away.team?.displayName || ''),
        logo: getLogo(away),
        players: [],
        ...(awayRecord ? { record: awayRecord } : {}),
      };

      if (!homeTeam.name || !awayTeam.name) continue;

      // Parse free ESPN DraftKings/consensus moneyline, spread & total as fallback when Firestore daily_games is unavailable
      const espnOddsParsed = parseEspnOdds(comp, home, away);

      const game: Game = {
        id: String(ev.id),
        sport: src.sport,
        sportSlug: src.slug,
        startTime: String(ev.date || comp.date || ''),
        homeTeam,
        awayTeam,
        ...(leagueContext ? { leagueContext } : {}),
        ...(espnOddsParsed ? { odds: espnOddsParsed.odds, allOdds: espnOddsParsed.allOdds } : {}),
        liveScore: {
          home: isNaN(parseInt(home.score, 10)) ? 0 : parseInt(home.score, 10),
          away: isNaN(parseInt(away.score, 10)) ? 0 : parseInt(away.score, 10),
        },
        statusDetail: comp.status?.type?.detail,
        statusState: comp.status?.type?.state,
        completed: comp.status?.type?.completed ?? comp.status?.type?.state === 'post',
      };

      byId.set(game.id, game);
    }
  }

  return Array.from(byId.values());
}

function parseDailyGameOdds(dg: DailyGame): SportsbookOdds[] {
  const out: SportsbookOdds[] = [];
  const normalizedHome = normalizeTeamName(dg.homeTeam);
  const normalizedAway = normalizeTeamName(dg.awayTeam);

  for (const jsonString of dg.bookmakerOdds || []) {
    try {
      const bookmaker = JSON.parse(jsonString);
      const markets = Array.isArray(bookmaker?.markets) ? bookmaker.markets : [];
      const h2hMarket = markets.find((m: any) => m.key === 'h2h');
      const spreadsMarket = markets.find((m: any) => m.key === 'spreads');
      const totalsMarket = markets.find((m: any) => m.key === 'totals');
      if (!h2hMarket && !spreadsMarket && !totalsMarket) continue;

      const moneyline = {
        home: h2hMarket?.outcomes?.find((o: any) => normalizeTeamName(o.name) === normalizedHome)?.price || 0,
        away: h2hMarket?.outcomes?.find((o: any) => normalizeTeamName(o.name) === normalizedAway)?.price || 0,
        draw: h2hMarket?.outcomes?.find((o: any) => o.name?.toLowerCase() === 'draw')?.price || 0,
      };

      let spread = { points: 0, home: 0, away: 0 };
      if (spreadsMarket) {
        const homeSpread = spreadsMarket.outcomes?.find((o: any) => normalizeTeamName(o.name) === normalizedHome);
        const awaySpread = spreadsMarket.outcomes?.find((o: any) => normalizeTeamName(o.name) === normalizedAway);
        if (homeSpread && awaySpread) {
          spread = { points: homeSpread.point, home: homeSpread.price, away: awaySpread.price };
        }
      }

      let total = { points: 0, over: 0, under: 0 };
      if (totalsMarket && totalsMarket.outcomes?.length >= 2) {
        total = {
          points: totalsMarket.outcomes[0].point,
          over: totalsMarket.outcomes.find((o: any) => o.name === 'Over')?.price || 0,
          under: totalsMarket.outcomes.find((o: any) => o.name === 'Under')?.price || 0,
        };
      }

      out.push({
        sportsbook: String(bookmaker.title || bookmaker.key || ''),
        odds: { moneyline, spread, total },
      });
    } catch {
      // Skip malformed bookmaker entry
    }
  }
  return out;
}

async function computeDashboardPayload(options?: { forceRebuildFromCollections?: boolean }): Promise<DashboardPayload> {
  const now = Date.now();
  pruneLockedLines(now);
  const lockedLines = getLockedLinesMap();

  // 1. FAST PATH: Read the single-document `snapshots/dashboard` (1 Firestore read vs ~921!)
  if (!options?.forceRebuildFromCollections) {
    try {
      const snap = await readSnapshot<DashboardPayload>('dashboard');
      if (snap?.data && Array.isArray(snap.data.games) && snap.data.games.length > 0) {
        const dedupedGames = dedupeDashboardGames(snap.data.games);
        // Seed lockedGameLines only from games with real sportsbook lines (never incomplete ESPN fallbacks)
        for (const g of dedupedGames) {
          if (!g.odds && (!g.allOdds || g.allOdds.length === 0)) continue;
          if (!g.oddsApiId && !hasCompleteMoneyline(g.odds)) continue;
          const homeName = normalizeTeamName(g.homeTeam?.name || '');
          const awayName = normalizeTeamName(g.awayTeam?.name || '');
          const dateKey = getEtDateKeyFromIso(g.startTime || '');
          const matchupKey = `${g.sport}-${homeName}-${awayName}-${dateKey}`;
          if (!lockedLines.has(matchupKey)) {
            lockedLines.set(matchupKey, {
              id: g.oddsApiId || g.id,
              sport: g.sport,
              homeTeam: g.homeTeam.name,
              awayTeam: g.awayTeam.name,
              commenceTime: g.startTime,
              matchupKey,
              odds: g.odds,
              allOdds: g.allOdds,
              lockedAt: now,
            });
          }
        }
        return {
          ...snap.data,
          games: dedupedGames,
          cachedAt: snap.updatedAt || snap.data.cachedAt,
          stats: {
            ...snap.data.stats,
            totalGames: dedupedGames.length,
            firestoreDegraded: false,
          },
        };
      }
    } catch {
      // Fall through to legacy collection rebuild if snapshot is unavailable
    }
  }

  // Active 3-day slate window with buffer for UTC/ET offsets
  const minIso = new Date(now - 36 * 60 * 60 * 1000).toISOString();
  const maxIso = new Date(now + 48 * 60 * 60 * 1000).toISOString();

  // Fetch free ESPN schedule + logos + (stale-only) rankings/predictions first
  const hasFreshRankings = Boolean(cachedRankings && cachedRankings.expiresAt > now);
  const hasFreshPredictions = Boolean(cachedPredictions && cachedPredictions.expiresAt > now);
  const allowReads = canSpendFirestore({ reads: 100 });

  const [espnRes, logosRes, rankingsRes, predsRes] = await Promise.allSettled([
    fetchThreeDayEspnSchedule(),
    getServerTeamLogos(),
    hasFreshRankings
      ? Promise.resolve(null)
      : allowReads
        ? db.collection('rankings').select('teamName', 'rank', 'conference').get()
        : Promise.reject(new Error('Firestore daily read budget reached')),
    hasFreshPredictions
      ? Promise.resolve(null)
      : allowReads
        ? db
            .collection('model_predictions')
            .select('gameId', 'sport', 'homeTeam', 'awayTeam', 'recommendedSide', 'projectedSpread', 'betSignal', 'zScore')
            .get()
        : Promise.reject(new Error('Firestore daily read budget reached')),
  ]);

  const espnGames = espnRes.status === 'fulfilled' ? espnRes.value : [];
  const logoMap = logosRes.status === 'fulfilled' ? logosRes.value : new Map<string, string>();

  // Check if any active NBA/NFL/EPL game is still missing a locked sportsbook line
  const hasLockedLineForGame = (g: Game): boolean => {
    const homeName = normalizeTeamName(g.homeTeam.name);
    const awayName = normalizeTeamName(g.awayTeam.name);
    const dateKey = getEtDateKeyFromIso(g.startTime);
    const key = `${g.sport}-${homeName}-${awayName}-${dateKey}`;
    if (lockedLines.has(key)) return true;
    const gMs = new Date(g.startTime).getTime();
    for (const entry of lockedLines.values()) {
      if (
        entry.sport === g.sport &&
        normalizeTeamName(entry.homeTeam) === homeName &&
        normalizeTeamName(entry.awayTeam) === awayName &&
        Math.abs(new Date(entry.commenceTime).getTime() - gMs) < 24 * 60 * 60 * 1000
      ) {
        return true;
      }
    }
    return false;
  };

  const hasMissingLine =
    lockedLines.size === 0 ||
    espnGames.some(g => LOCKED_LINE_SPORTS.has(g.sport) && !g.completed && !hasLockedLineForGame(g));
  const shouldFetchDailyGames =
    allowReads &&
    (options?.forceRebuildFromCollections ||
      (hasMissingLine && (lockedLines.size === 0 || now - getLastDailyGamesCheck() >= MISSING_LINES_RETRY_MS)));

  let dailyGamesRes: PromiseSettledResult<FirebaseFirestore.QuerySnapshot | null> = {
    status: 'fulfilled',
    value: null,
  };
  if (shouldFetchDailyGames) {
    setLastDailyGamesCheck(now);
    const [dgRes] = await Promise.allSettled([
      db
        .collection('daily_games')
        .where('commenceTime', '>=', minIso)
        .where('commenceTime', '<=', maxIso)
        .orderBy('commenceTime')
        .select('sportKey', 'commenceTime', 'homeTeam', 'awayTeam', 'bookmakerOdds')
        .get(),
    ]);
    dailyGamesRes = dgRes;
  }

  const firestoreDegraded =
    (shouldFetchDailyGames && dailyGamesRes.status === 'rejected') ||
    (!hasFreshRankings && rankingsRes.status === 'rejected') ||
    (!hasFreshPredictions && predsRes.status === 'rejected');

  let rankingsMap = cachedRankings?.map ?? new Map<string, { rank: number; conference: string }>();
  if (!hasFreshRankings && rankingsRes.status === 'fulfilled' && rankingsRes.value) {
    recordFirestoreUsage({ reads: Math.max(1, rankingsRes.value.size), source: 'dashboard-cache:rankings' });
    rankingsMap = new Map<string, { rank: number; conference: string }>();
    rankingsRes.value.forEach(doc => {
      const r = doc.data() as any;
      if (r.teamName) {
        rankingsMap.set(String(r.teamName), {
          rank: Number(r.rank),
          conference: String(r.conference || ''),
        });
      }
    });
    cachedRankings = { expiresAt: now + STATIC_META_TTL_MS, map: rankingsMap };
  }

  let predictionsMap = cachedPredictions?.map ?? new Map<string, any>();
  let predictionsCount = cachedPredictions?.count ?? 0;
  if (!hasFreshPredictions && predsRes.status === 'fulfilled' && predsRes.value) {
    recordFirestoreUsage({ reads: Math.max(1, predsRes.value.size), source: 'dashboard-cache:model_predictions' });
    predictionsMap = new Map<string, any>();
    predictionsCount = predsRes.value.size;
    predsRes.value.forEach(doc => {
      const p = doc.data() as any;
      if (p.gameId) predictionsMap.set(String(p.gameId), p);
      predictionsMap.set(doc.id, p);
      const hName = normalizeTeamName(p.homeTeam || '');
      const aName = normalizeTeamName(p.awayTeam || '');
      if (hName && aName && p.sport) {
        predictionsMap.set(`${p.sport}-${hName}-${aName}`, p);
      }
    });
    cachedPredictions = { expiresAt: now + STATIC_META_TTL_MS, count: predictionsCount, map: predictionsMap };
  }

  // Lock any newly discovered game lines from Firestore daily_games (never overwrite an already-locked line)
  if (dailyGamesRes.status === 'fulfilled' && dailyGamesRes.value) {
    recordFirestoreUsage({ reads: Math.max(1, dailyGamesRes.value.size), source: 'dashboard-cache:daily_games' });
    dailyGamesRes.value.forEach(doc => {
      const dg = { id: doc.id, ...(doc.data() as Omit<DailyGame, 'id'>) };
      const sportName = sportNameMapping[dg.sportKey];
      if (!sportName) return;

      const homeName = normalizeTeamName(dg.homeTeam);
      const awayName = normalizeTeamName(dg.awayTeam);
      const dateKey = getEtDateKeyFromIso(dg.commenceTime);
      const matchupKey = `${sportName}-${homeName}-${awayName}-${dateKey}`;
      const existingLocked = lockedLines.get(matchupKey);
      if (
        existingLocked &&
        !options?.forceRebuildFromCollections &&
        hasCompleteMoneyline(existingLocked.odds) &&
        (existingLocked.allOdds?.length || 0) > 1
      ) {
        return;
      }

      const allOdds = parseDailyGameOdds(dg);
      const bestOdds =
        allOdds.find(o => o.odds.spread?.points !== 0 && o.odds.total?.points !== 0) ||
        allOdds.find(o => o.odds.total?.points !== 0) ||
        allOdds.find(o => o.odds.spread?.points !== 0) ||
        allOdds[0];

      // Don't downgrade an already-locked complete line with an empty doc
      if (existingLocked && allOdds.length === 0 && hasCompleteMoneyline(existingLocked.odds)) {
        return;
      }

      lockedLines.set(matchupKey, {
        id: dg.id,
        sport: sportName,
        homeTeam: dg.homeTeam,
        awayTeam: dg.awayTeam,
        commenceTime: dg.commenceTime,
        matchupKey,
        odds: bestOdds?.odds,
        allOdds: allOdds.length > 0 ? allOdds : undefined,
        lockedAt: now,
      });
    });
  }

  const dailyGamesCount = lockedLines.size;

  const toLightPred = (pred: any) =>
    pred
      ? {
          recommendedSide: pred.recommendedSide,
          projectedSpread: pred.projectedSpread,
          betSignal: pred.betSignal,
          zScore: pred.zScore,
        }
      : undefined;

  const finalGames = new Map<string, Game>();
  const espnGameIds = new Set<string>();

  for (const espnGame of espnGames) {
    espnGameIds.add(espnGame.id);
    const homeName = normalizeTeamName(espnGame.homeTeam.name);
    const awayName = normalizeTeamName(espnGame.awayTeam.name);
    const dateKey = getEtDateKeyFromIso(espnGame.startTime);
    const key = `${espnGame.sport}-${homeName}-${awayName}-${dateKey}`;

    const homeRank = rankingsMap.get(espnGame.homeTeam.name);
    const awayRank = rankingsMap.get(espnGame.awayTeam.name);
    const pred =
      predictionsMap.get(espnGame.id) ||
      predictionsMap.get(`${espnGame.sport}-${homeName}-${awayName}`);

    finalGames.set(key, {
      ...espnGame,
      modelPrediction: toLightPred(pred),
      homeTeam: {
        ...espnGame.homeTeam,
        logo: espnGame.homeTeam.logo || logoMap.get(espnGame.homeTeam.name) || '',
        rank: homeRank?.rank,
        conference: homeRank?.conference || getConference(espnGame.homeTeam.name),
      },
      awayTeam: {
        ...espnGame.awayTeam,
        logo: espnGame.awayTeam.logo || logoMap.get(espnGame.awayTeam.name) || '',
        rank: awayRank?.rank,
        conference: awayRank?.conference || getConference(espnGame.awayTeam.name),
      },
    });
  }

  for (const locked of lockedLines.values()) {
    const startMs = new Date(locked.commenceTime).getTime();
    if (Number.isFinite(startMs) && (locked.commenceTime < minIso || locked.commenceTime > maxIso)) {
      continue;
    }

    const sportName = locked.sport;
    const homeName = normalizeTeamName(locked.homeTeam);
    const awayName = normalizeTeamName(locked.awayTeam);
    const key = locked.matchupKey;

    let existing = finalGames.get(key);
    let targetKey = key;

    if (!existing) {
      for (const [k, g] of finalGames.entries()) {
        if (
          g.sport === sportName &&
          normalizeTeamName(g.homeTeam.name) === homeName &&
          normalizeTeamName(g.awayTeam.name) === awayName
        ) {
          if (Math.abs(new Date(g.startTime).getTime() - startMs) < 24 * 60 * 60 * 1000) {
            existing = g;
            targetKey = k;
            break;
          }
        }
      }
    }

    const pred =
      predictionsMap.get(locked.id) ||
      predictionsMap.get(`${sportName}-${homeName}-${awayName}`);

    if (existing) {
      const existingHasCompleteMl = hasCompleteMoneyline(existing.odds);
      const lockedHasCompleteMl = hasCompleteMoneyline(locked.odds);
      const useLockedOdds =
        Boolean(locked.odds) &&
        (!existing.odds || lockedHasCompleteMl || !existingHasCompleteMl);
      const lockedAllOddsLen = locked.allOdds?.length || 0;
      const useLockedAllOdds =
        lockedAllOddsLen > 0 &&
        (!existing.allOdds ||
          existing.allOdds.length === 0 ||
          (lockedHasCompleteMl && !existingHasCompleteMl) ||
          (lockedHasCompleteMl === existingHasCompleteMl &&
            lockedAllOddsLen >= existing.allOdds.length));

      finalGames.set(targetKey, {
        ...existing,
        odds: useLockedOdds ? locked.odds : existing.odds,
        allOdds: useLockedAllOdds ? locked.allOdds : existing.allOdds,
        oddsApiId: useLockedOdds ? locked.id : (existing.oddsApiId || locked.id),
        modelPrediction: existing.modelPrediction || toLightPred(pred),
      });
    } else {
      if (sportName === 'NCAAM') continue; // ESPN authoritative for NCAAM

      const homeRank = rankingsMap.get(locked.homeTeam);
      const awayRank = rankingsMap.get(locked.awayTeam);
      finalGames.set(key, {
        id: locked.id,
        oddsApiId: locked.id,
        sport: sportName,
        startTime: locked.commenceTime,
        homeTeam: {
          id: locked.homeTeam,
          name: locked.homeTeam,
          logo: logoMap.get(locked.homeTeam) || '',
          players: [],
          rank: homeRank?.rank,
          conference: homeRank?.conference || getConference(locked.homeTeam),
        },
        awayTeam: {
          id: locked.awayTeam,
          name: locked.awayTeam,
          logo: logoMap.get(locked.awayTeam) || '',
          players: [],
          rank: awayRank?.rank,
          conference: awayRank?.conference || getConference(locked.awayTeam),
        },
        odds: locked.odds,
        allOdds: locked.allOdds,
        modelPrediction: toLightPred(pred),
      });
    }
  }

  const games = dedupeDashboardGames(
    Array.from(finalGames.values()).filter(game => {
      if (game.sport === 'NCAAM') {
        if (espnGameIds.has(game.id)) return true;
        return power4TeamNames.has(game.homeTeam.name) || power4TeamNames.has(game.awayTeam.name);
      }
      return true;
    })
  );

  return {
    games,
    cachedAt: new Date(now).toISOString(),
    stats: {
      totalGames: games.length,
      espnGames: espnGames.length,
      firestoreGames: dailyGamesCount,
      rankingsCount: rankingsMap.size,
      predictionsCount,
      firestoreDegraded,
    },
  };
}

const fetchDashboardWithNextCache = unstable_cache(
  computeDashboardPayload,
  [DASHBOARD_CACHE_TAG],
  {
    revalidate: DASHBOARD_TTL_SECONDS,
    tags: [DASHBOARD_CACHE_TAG],
  }
);

export async function getCachedDashboardData(): Promise<DashboardPayload> {
  const now = Date.now();
  if (memoryCache && memoryCache.expiresAt > now) {
    // Overlay free live ESPN scores (60s cached per sport, 0 Firestore reads!)
    return overlayLiveEspnScores(memoryCache.payload);
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = (async () => {
    try {
      const payload = await fetchDashboardWithNextCache();
      // Cache degraded (quota-limited) responses briefly so we recover quickly once quota resets
      const ttl = payload.stats.firestoreDegraded ? 60_000 : MEMORY_TTL_MS;
      memoryCache = {
        expiresAt: Date.now() + ttl,
        payload,
      };
      return overlayLiveEspnScores(payload);
    } catch (err) {
      if (memoryCache) {
        return { ...(await overlayLiveEspnScores(memoryCache.payload)), stale: true };
      }
      throw err;
    } finally {
      inFlightPromise = null;
    }
  })();

  return inFlightPromise;
}

export async function publishDashboardSnapshot() {
  getLockedLinesMap().clear();
  setLastDailyGamesCheck(0);
  getLiveScoreCache().clear();
  const payload = await computeDashboardPayload({ forceRebuildFromCollections: true });
  const result = await writeSnapshot('dashboard', payload, payload.games.length);
  memoryCache = { expiresAt: Date.now() + MEMORY_TTL_MS, payload };
  try {
    revalidateTag(DASHBOARD_CACHE_TAG);
  } catch {
    // No-op outside request context
  }
  return result;
}

export function invalidateDashboardCache(clearLockedLines = false): void {
  memoryCache = null;
  cachedRankings = null;
  cachedPredictions = null;
  clearSnapshotMemoryCache('dashboard');
  if (clearLockedLines) {
    getLockedLinesMap().clear();
    setLastDailyGamesCheck(0);
  }
  try {
    revalidateTag(DASHBOARD_CACHE_TAG);
  } catch {
    // No-op outside request context
  }
}
