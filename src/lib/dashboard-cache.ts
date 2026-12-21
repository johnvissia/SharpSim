import { unstable_cache, revalidateTag } from 'next/cache';
import { db } from '@/lib/firebase';
import type { DailyGame, Game, SportName, SportsbookOdds, Team } from '@/lib/types';
import { sportNameMapping } from '@/lib/sports';
import { getConference } from '@/lib/ncaa-conferences';
import { power4TeamNames } from '@/lib/power-4-teams';
import { normalizeTeamName } from '@/lib/team-names';

export const DASHBOARD_CACHE_TAG = 'dashboard-slate-v2';
export const DASHBOARD_TTL_SECONDS = 180; // 3 minutes
const MEMORY_TTL_MS = DASHBOARD_TTL_SECONDS * 1000;
const LOGO_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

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
  const results = await Promise.allSettled(
    ESPN_SOURCES.flatMap(src =>
      dates.map(async dt => {
        const res = await fetch(`${src.url}?dates=${dt}&limit=100`, { cache: 'no-store' });
        if (!res.ok) return { data: null, src };
        const data = await res.json();
        return { data, src };
      })
    )
  );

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

      const homeTeam: Team = {
        id: getSafeId(home),
        name: String(home.team?.displayName || ''),
        logo: getLogo(home),
        players: [],
      };
      const awayTeam: Team = {
        id: getSafeId(away),
        name: String(away.team?.displayName || ''),
        logo: getLogo(away),
        players: [],
      };

      if (!homeTeam.name || !awayTeam.name) continue;

      // Parse free ESPN DraftKings/consensus spread & total as fallback when Firestore daily_games is unavailable
      const rawOdds = Array.isArray(comp.odds) ? comp.odds[0] : null;
      let espnOdds: Game['odds'] | undefined;
      let espnAllOdds: SportsbookOdds[] | undefined;

      if (rawOdds) {
        let homeSpreadPts: number | null = null;
        if (typeof rawOdds.details === 'string' && rawOdds.details.trim()) {
          const dMatch = rawOdds.details.trim().match(/^([A-Za-z0-9]+)\s+([-+]?\d+(?:\.\d+)?)$/);
          if (dMatch) {
            const favAbbr = dMatch[1].toUpperCase();
            const val = parseFloat(dMatch[2]);
            const homeAbbr = String(home.team?.abbreviation || '').toUpperCase();
            const awayAbbr = String(away.team?.abbreviation || '').toUpperCase();
            if (favAbbr === homeAbbr) homeSpreadPts = val;
            else if (favAbbr === awayAbbr) homeSpreadPts = -val;
          } else if (/even|pk/i.test(rawOdds.details)) {
            homeSpreadPts = 0;
          }
        }
        if (homeSpreadPts === null && typeof rawOdds.spread === 'number' && Number.isFinite(rawOdds.spread)) {
          homeSpreadPts = rawOdds.spread;
        }

        const totalPts =
          typeof rawOdds.overUnder === 'number' && Number.isFinite(rawOdds.overUnder)
            ? rawOdds.overUnder
            : null;

        if (homeSpreadPts !== null || totalPts !== null) {
          const parsedOdds = {
            moneyline: {
              home: Number(rawOdds.homeTeamOdds?.moneyLine) || 0,
              away: Number(rawOdds.awayTeamOdds?.moneyLine) || 0,
              draw: Number(rawOdds.drawOdds?.moneyLine) || 0,
            },
            spread: {
              points: homeSpreadPts ?? 0,
              home: Number(rawOdds.homeTeamOdds?.spreadOdds) || -110,
              away: Number(rawOdds.awayTeamOdds?.spreadOdds) || -110,
            },
            total: {
              points: totalPts ?? 0,
              over: Number(rawOdds.overOdds) || -110,
              under: Number(rawOdds.underOdds) || -110,
            },
          };
          espnOdds = parsedOdds;
          espnAllOdds = [
            {
              sportsbook: String(rawOdds.provider?.name || rawOdds.provider?.displayName || 'Consensus'),
              odds: parsedOdds,
            },
          ];
        }
      }

      const game: Game = {
        id: String(ev.id),
        sport: src.sport,
        sportSlug: src.slug,
        startTime: String(ev.date || comp.date || ''),
        homeTeam,
        awayTeam,
        ...(leagueContext ? { leagueContext } : {}),
        ...(espnOdds ? { odds: espnOdds, allOdds: espnAllOdds } : {}),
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

async function computeDashboardPayload(): Promise<DashboardPayload> {
  const now = Date.now();
  // Active 3-day slate window with buffer for UTC/ET offsets
  const minIso = new Date(now - 36 * 60 * 60 * 1000).toISOString();
  const maxIso = new Date(now + 48 * 60 * 60 * 1000).toISOString();

  // Run all independent data fetches in parallel
  const [espnRes, logosRes, dailyGamesRes, rankingsRes, predsRes] = await Promise.allSettled([
    fetchThreeDayEspnSchedule(),
    getServerTeamLogos(),
    db
      .collection('daily_games')
      .where('commenceTime', '>=', minIso)
      .where('commenceTime', '<=', maxIso)
      .orderBy('commenceTime')
      .select('sportKey', 'commenceTime', 'homeTeam', 'awayTeam', 'bookmakerOdds')
      .get(),
    db
      .collection('rankings')
      .select('teamName', 'rank', 'conference')
      .get(),
    db
      .collection('model_predictions')
      .select('gameId', 'sport', 'homeTeam', 'awayTeam', 'recommendedSide', 'projectedSpread', 'betSignal', 'zScore')
      .get(),
  ]);

  const espnGames = espnRes.status === 'fulfilled' ? espnRes.value : [];
  const logoMap = logosRes.status === 'fulfilled' ? logosRes.value : new Map<string, string>();
  const firestoreDegraded =
    dailyGamesRes.status === 'rejected' ||
    rankingsRes.status === 'rejected' ||
    predsRes.status === 'rejected';

  const rankingsMap = new Map<string, { rank: number; conference: string }>();
  if (rankingsRes.status === 'fulfilled') {
    rankingsRes.value.forEach(doc => {
      const r = doc.data() as any;
      if (r.teamName) {
        rankingsMap.set(String(r.teamName), {
          rank: Number(r.rank),
          conference: String(r.conference || ''),
        });
      }
    });
  }

  const predictionsMap = new Map<string, any>();
  let predictionsCount = 0;
  if (predsRes.status === 'fulfilled') {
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
  }

  const dailyGames: DailyGame[] = [];
  if (dailyGamesRes.status === 'fulfilled') {
    dailyGamesRes.value.forEach(doc => {
      dailyGames.push({ id: doc.id, ...(doc.data() as Omit<DailyGame, 'id'>) });
    });
  }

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

  for (const dg of dailyGames) {
    const sportName = sportNameMapping[dg.sportKey];
    if (!sportName) continue;

    const allOdds = parseDailyGameOdds(dg);
    const bestOdds =
      allOdds.find(o => o.odds.spread?.points !== 0 && o.odds.total?.points !== 0) ||
      allOdds.find(o => o.odds.total?.points !== 0) ||
      allOdds.find(o => o.odds.spread?.points !== 0) ||
      allOdds[0];

    const homeName = normalizeTeamName(dg.homeTeam);
    const awayName = normalizeTeamName(dg.awayTeam);
    const dateKey = getEtDateKeyFromIso(dg.commenceTime);
    const key = `${sportName}-${homeName}-${awayName}-${dateKey}`;

    let existing = finalGames.get(key);
    let targetKey = key;

    if (!existing) {
      const dgMs = new Date(dg.commenceTime).getTime();
      for (const [k, g] of finalGames.entries()) {
        if (
          g.sport === sportName &&
          normalizeTeamName(g.homeTeam.name) === homeName &&
          normalizeTeamName(g.awayTeam.name) === awayName
        ) {
          if (Math.abs(new Date(g.startTime).getTime() - dgMs) < 24 * 60 * 60 * 1000) {
            existing = g;
            targetKey = k;
            break;
          }
        }
      }
    }

    const pred =
      predictionsMap.get(dg.id) ||
      predictionsMap.get(`${sportName}-${homeName}-${awayName}`);

    if (existing) {
      finalGames.set(targetKey, {
        ...existing,
        odds: bestOdds?.odds,
        allOdds: allOdds.length > 0 ? allOdds : undefined,
        oddsApiId: dg.id,
        modelPrediction: existing.modelPrediction || toLightPred(pred),
      });
    } else {
      if (sportName === 'NCAAM') continue; // ESPN authoritative for NCAAM

      const homeRank = rankingsMap.get(dg.homeTeam);
      const awayRank = rankingsMap.get(dg.awayTeam);
      finalGames.set(key, {
        id: dg.id,
        oddsApiId: dg.id,
        sport: sportName,
        startTime: dg.commenceTime,
        homeTeam: {
          id: dg.homeTeam,
          name: dg.homeTeam,
          logo: logoMap.get(dg.homeTeam) || '',
          players: [],
          rank: homeRank?.rank,
          conference: homeRank?.conference || getConference(dg.homeTeam),
        },
        awayTeam: {
          id: dg.awayTeam,
          name: dg.awayTeam,
          logo: logoMap.get(dg.awayTeam) || '',
          players: [],
          rank: awayRank?.rank,
          conference: awayRank?.conference || getConference(dg.awayTeam),
        },
        odds: bestOdds?.odds,
        allOdds: allOdds.length > 0 ? allOdds : undefined,
        modelPrediction: toLightPred(pred),
      });
    }
  }

  const games = Array.from(finalGames.values()).filter(game => {
    if (game.sport === 'NCAAM') {
      if (espnGameIds.has(game.id)) return true;
      return power4TeamNames.has(game.homeTeam.name) || power4TeamNames.has(game.awayTeam.name);
    }
    return true;
  });

  return {
    games,
    cachedAt: new Date(now).toISOString(),
    stats: {
      totalGames: games.length,
      espnGames: espnGames.length,
      firestoreGames: dailyGames.length,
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
    return memoryCache.payload;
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
      return payload;
    } catch (err) {
      if (memoryCache) {
        return { ...memoryCache.payload, stale: true };
      }
      throw err;
    } finally {
      inFlightPromise = null;
    }
  })();

  return inFlightPromise;
}

export function invalidateDashboardCache(): void {
  memoryCache = null;
  try {
    revalidateTag(DASHBOARD_CACHE_TAG);
  } catch {
    // No-op outside request context
  }
}
