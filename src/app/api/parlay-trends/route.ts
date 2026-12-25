import { NextRequest, NextResponse } from 'next/server';
import {
  resolveTeamColors,
  normalizeLogoKey,
  stripNameSuffix,
  type PlayerMeta,
  type EspnTeamInfo,
} from '@/lib/prop-shared';
import { normalizePlayerName, type ActivePropSport } from '@/lib/prop-utils';

export const dynamic = 'force-dynamic';

interface TrendGameRequest {
  id?: string;
  sport: string;
  homeTeam: string;
  awayTeam: string;
}

interface TrendPlayerRequest {
  sport: string;
  playerName: string;
  athleteId?: string;
  matchup?: string;
}

function getEspnSportPath(sport: string): string {
  switch (sport.toUpperCase()) {
    case 'NBA':
      return 'basketball/nba';
    case 'NFL':
      return 'football/nfl';
    case 'EPL':
      return 'soccer/eng.1';
    default:
      return 'basketball/nba';
  }
}

function toNum(v: any): number {
  if (v === null || v === undefined || v === '-' || v === '') return 0;
  const n = Number(String(v).split('-')[0]);
  return Number.isFinite(n) ? n : 0;
}

const TEAMS_CACHE = new Map<string, { expiresAt: number; teams: EspnTeamInfo[] }>();
const ROSTER_CACHE = new Map<string, { expiresAt: number; map: Record<string, PlayerMeta> }>();
const GAMELOG_CACHE = new Map<string, { expiresAt: number; games: any[] }>();

const TEAMS_TTL_MS = 24 * 60 * 60 * 1000;
const ROSTER_TTL_MS = 6 * 60 * 60 * 1000;
const GAMELOG_TTL_MS = 60 * 60 * 1000;

async function getTeamsForSport(sport: string): Promise<EspnTeamInfo[]> {
  const sportPath = getEspnSportPath(sport);
  const now = Date.now();
  const cached = TEAMS_CACHE.get(sportPath);
  if (cached && cached.expiresAt > now) return cached.teams;

  const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sportPath}/teams?limit=100`, {
    cache: 'no-store',
  });
  if (!res.ok) return [];

  const data = await res.json();
  const rawTeams = data.sports?.[0]?.leagues?.[0]?.teams || [];
  const teams: EspnTeamInfo[] = rawTeams
    .map((t: any) => {
      const name = String(t.team?.displayName || '');
      const [primaryColor, altColor] = resolveTeamColors(
        name,
        t.team?.color ? String(t.team.color) : undefined,
        t.team?.alternateColor ? String(t.team.alternateColor) : undefined
      );
      return {
        id: String(t.team?.id || ''),
        name,
        abbr: String(t.team?.abbreviation || ''),
        color: primaryColor,
        altColor,
        logo: t.team?.logos?.[0]?.href || undefined,
      };
    })
    .filter((t: EspnTeamInfo) => t.id && t.name);

  if (teams.length > 0) {
    TEAMS_CACHE.set(sportPath, { expiresAt: now + TEAMS_TTL_MS, teams });
  }
  return teams;
}

async function getRosterForTeam(sport: string, team: EspnTeamInfo): Promise<Record<string, PlayerMeta>> {
  const sportPath = getEspnSportPath(sport);
  const ck = `${sportPath}:${team.id}`;
  const now = Date.now();
  const cached = ROSTER_CACHE.get(ck);
  if (cached && cached.expiresAt > now) return cached.map;

  const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sportPath}/teams/${team.id}/roster`, {
    cache: 'no-store',
  });
  if (!res.ok) return {};

  const data = await res.json();
  const rawAthletes = data.athletes || [];
  const flat = rawAthletes.flatMap((entry: any) => (Array.isArray(entry.items) ? entry.items : [entry]));
  const map: Record<string, PlayerMeta> = {};

  for (const a of flat) {
    if (!a?.displayName) continue;
    const info: PlayerMeta = {
      jersey: a.jersey ? String(a.jersey) : undefined,
      position: a.position?.abbreviation,
      athleteId: a.id ? String(a.id) : undefined,
      teamAbbr: team.abbr || undefined,
      teamName: team.name || undefined,
      teamColor: team.color || undefined,
      teamAltColor: team.altColor || undefined,
      teamLogo: team.logo || null,
    };
    const fullKey = normalizePlayerName(a.displayName);
    map[fullKey] = info;
    const noSuffixKey = stripNameSuffix(fullKey);
    if (noSuffixKey !== fullKey) map[noSuffixKey] = info;
  }

  ROSTER_CACHE.set(ck, { expiresAt: now + ROSTER_TTL_MS, map });
  return map;
}

function findMetaInMap(playerName: string, rosterMap: Record<string, PlayerMeta>): PlayerMeta | undefined {
  const fullNorm = normalizePlayerName(playerName);
  if (rosterMap[fullNorm]) return rosterMap[fullNorm];
  const noSuffix = stripNameSuffix(fullNorm);
  if (rosterMap[noSuffix]) return rosterMap[noSuffix];

  const parts = playerName.trim().split(/\s+/).filter(Boolean);
  const last = normalizePlayerName(parts[parts.length - 1] || '');
  const firstInit = (parts[0] || '')[0]?.toLowerCase() || '';
  if (last.length > 2) {
    const candidates = Object.entries(rosterMap).filter(([k]) => k.endsWith(last) || k.includes(last));
    if (candidates.length === 1) return candidates[0][1];
    const firstMatched = candidates.find(([k]) => k.startsWith(firstInit));
    if (firstMatched) return firstMatched[1];
  }
  return undefined;
}

async function fetchAthleteGamelog(sport: string, athleteId: string): Promise<any[]> {
  const sportUpper = sport.toUpperCase();
  const cacheKey = `${sportUpper}:${athleteId}`;
  const now = Date.now();
  const cached = GAMELOG_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.games;
  }

  const sportPath = getEspnSportPath(sportUpper);
  const url = `https://site.web.api.espn.com/apis/common/v3/sports/${sportPath}/athletes/${athleteId}/gamelog`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    GAMELOG_CACHE.set(cacheKey, { expiresAt: now + 10 * 60 * 1000, games: [] });
    return [];
  }

  const data = await res.json();
  const statNames: string[] = data.names || [];
  // Flatten ALL categories (e.g. December, November, October) in the Regular Season
  // so players always get their true last 10 games PLAYED instead of just the current month.
  const seasonTypes: any[] = Array.isArray(data.seasonTypes) ? data.seasonTypes : [];
  const regSeason =
    seasonTypes.find(st => /regular/i.test(String(st?.displayName || ''))) || seasonTypes[0];
  const rawEvents: any[] = Array.isArray(regSeason?.categories)
    ? regSeason.categories.flatMap((c: any) => (Array.isArray(c?.events) ? c.events : []))
    : [];
  const seenEventIds = new Set<string>();
  const minutesIdx = statNames.indexOf('minutes');
  const recent = rawEvents
    .filter((e: any) => {
      const id = String(e?.eventId || '');
      if (!id || seenEventIds.has(id)) return false;
      // Skip 0-minute appearances if ESPN includes minutes in the gamelog
      if (minutesIdx !== -1) {
        const minRaw = e?.stats?.[minutesIdx];
        if (minRaw === '0' || minRaw === '0:00' || minRaw === 0 || minRaw === '-') return false;
      }
      seenEventIds.add(id);
      return true;
    })
    .sort((a: any, b: any) => {
      const ta = new Date(data.events?.[a.eventId]?.gameDate || 0).getTime();
      const tb = new Date(data.events?.[b.eventId]?.gameDate || 0).getTime();
      return tb - ta;
    })
    .slice(0, 15);
  const idx = (name: string) => statNames.indexOf(name);

  const games = recent
    .map((e: any) => {
      const ev = data.events?.[e.eventId] || {};
      const opp = ev.opponent?.abbreviation || 'OPP';
      const date = ev.gameDate
        ? new Date(ev.gameDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : '';
      const stats = e.stats || [];
      const base = {
        date,
        opponent: (ev.atVs === 'vs' ? 'vs ' : '@ ') + opp,
        result: ev.gameResult || '',
        score: ev.score || '',
      };

      if (sportUpper === 'NFL') {
        const passYds = toNum(stats[idx('passingYards')]);
        const passTds = toNum(stats[idx('passingTouchdowns')]);
        const rushYds = toNum(stats[idx('rushingYards')]);
        const rushTds = toNum(stats[idx('rushingTouchdowns')]);
        const recYds = toNum(stats[idx('receivingYards')]);
        const recTds = toNum(stats[idx('receivingTouchdowns')]);
        const receptions = toNum(stats[idx('receptions')]);
        return {
          ...base,
          pass_yds: passYds,
          pass_tds: passTds,
          rush_yds: rushYds,
          rush_tds: rushTds,
          reception_yds: recYds,
          receiving_tds: recTds,
          receptions,
          anytime_td: rushTds + recTds,
        };
      }

      if (sportUpper === 'EPL') {
        const goals = toNum(stats[idx('totalGoals')]);
        const assists = toNum(stats[idx('goalAssists')]);
        const shots = toNum(stats[idx('totalShots')]);
        const shotsOnTarget = toNum(stats[idx('shotsOnTarget')]);
        return {
          ...base,
          goal_scorer_anytime: goals,
          goals,
          assists,
          shots,
          shots_on_target: shotsOnTarget,
        };
      }

      const points = toNum(stats[idx('points')]);
      const rebounds = toNum(stats[idx('totalRebounds')]);
      const assists = toNum(stats[idx('assists')]);
      const steals = toNum(stats[idx('steals')]);
      const blocks = toNum(stats[idx('blocks')]);
      const turnovers = toNum(stats[idx('turnovers')]);
      const threesIdx = statNames.findIndex(n => n.includes('threePointFieldGoalsMade'));
      const threes = toNum(stats[threesIdx]);

      return {
        ...base,
        points,
        rebounds,
        assists,
        threes,
        steals,
        blocks,
        turnovers,
        points_rebounds_assists: points + rebounds + assists,
      };
    })
    .reverse();

  GAMELOG_CACHE.set(cacheKey, { expiresAt: now + GAMELOG_TTL_MS, games });
  return games;
}

async function runWithConcurrency<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      await fn(items[i]);
    }
  });
  await Promise.allSettled(workers);
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const games: TrendGameRequest[] = Array.isArray(body?.games) ? body.games : [];
    const players: TrendPlayerRequest[] = Array.isArray(body?.players) ? body.players.slice(0, 180) : [];

    // 1. Server-side ESPN team + roster resolution (zero browser CORS issues)
    // Keep per-team rosters so each player lookup is strictly scoped to their own game's two teams.
    const teamRosterBySport = new Map<string, Map<string, { team: EspnTeamInfo; normName: string; roster: Record<string, PlayerMeta> }>>();
    const rosterBySport = new Map<string, Record<string, PlayerMeta>>();
    const rosterOut: Record<string, PlayerMeta> = {};

    const gamesBySport = new Map<string, TrendGameRequest[]>();
    for (const g of games) {
      const sp = (g.sport || '').toUpperCase();
      if (!sp) continue;
      if (!gamesBySport.has(sp)) gamesBySport.set(sp, []);
      gamesBySport.get(sp)!.push(g);
    }

    // Also include sports/matchups inferred from players if games omitted
    for (const p of players) {
      const sp = (p.sport || '').toUpperCase();
      if (!sp) continue;
      if (p.matchup && p.matchup.includes('@')) {
        const [away, home] = p.matchup.split('@').map(s => s.trim());
        if (away && home) {
          if (!gamesBySport.has(sp)) gamesBySport.set(sp, []);
          const list = gamesBySport.get(sp)!;
          if (!list.some(g => normalizeLogoKey(g.homeTeam) === normalizeLogoKey(home) && normalizeLogoKey(g.awayTeam) === normalizeLogoKey(away))) {
            list.push({ sport: sp, awayTeam: away, homeTeam: home });
          }
        }
      }
    }

    await Promise.allSettled(
      Array.from(gamesBySport.entries()).map(async ([sport, sportGames]) => {
        const teams = await getTeamsForSport(sport);
        if (teams.length === 0) return;

        const matchedTeams = new Map<string, EspnTeamInfo>();
        for (const g of sportGames) {
          const homeNorm = normalizeLogoKey(g.homeTeam);
          const awayNorm = normalizeLogoKey(g.awayTeam);
          for (const t of teams) {
            const tn = normalizeLogoKey(t.name);
            if (tn.includes(homeNorm) || homeNorm.includes(tn) || tn.includes(awayNorm) || awayNorm.includes(tn)) {
              matchedTeams.set(t.id, t);
            }
          }
        }

        const perTeam = new Map<string, { team: EspnTeamInfo; normName: string; roster: Record<string, PlayerMeta> }>();
        const merged: Record<string, PlayerMeta> = {};
        await Promise.allSettled(
          Array.from(matchedTeams.values()).map(async team => {
            const rMap = await getRosterForTeam(sport, team);
            perTeam.set(team.id, { team, normName: normalizeLogoKey(team.name), roster: rMap });
            Object.assign(merged, rMap);
          })
        );
        teamRosterBySport.set(sport, perTeam);
        rosterBySport.set(sport, merged);
      })
    );

    // When called with games only (no players list), return the full team rosters for those games
    // so /player-props can render team-colored JerseyBadges without browser CORS issues.
    if (players.length === 0) {
      for (const [, merged] of rosterBySport.entries()) {
        Object.assign(rosterOut, merged);
      }
      return NextResponse.json({
        success: true,
        rosters: rosterOut,
        logs: {},
        count: 0,
        resolvedPlayers: 0,
      });
    }

    // 2. Resolve athleteId & meta strictly from the player's own matchup teams first
    const toFetch: Array<{ sport: ActivePropSport | string; playerName: string; athleteId: string }> = [];
    const seenAthlete = new Set<string>();

    for (const p of players) {
      if (!p?.sport || !p?.playerName) continue;
      const sp = p.sport.toUpperCase();
      const pNorm = normalizePlayerName(p.playerName);

      let meta: PlayerMeta | undefined;
      const perTeam = teamRosterBySport.get(sp);
      if (perTeam && p.matchup && p.matchup.includes('@')) {
        const [away, home] = p.matchup.split('@').map(s => normalizeLogoKey(s));
        const gameScopedRoster: Record<string, PlayerMeta> = {};
        for (const entry of perTeam.values()) {
          const tn = entry.normName;
          if (
            (away && (tn.includes(away) || away.includes(tn))) ||
            (home && (tn.includes(home) || home.includes(tn)))
          ) {
            Object.assign(gameScopedRoster, entry.roster);
          }
        }
        if (Object.keys(gameScopedRoster).length > 0) {
          meta = findMetaInMap(p.playerName, gameScopedRoster);
        }
      }

      if (!meta) {
        const sportRoster = rosterBySport.get(sp) || {};
        meta = findMetaInMap(p.playerName, sportRoster);
      }

      if (meta) {
        rosterOut[pNorm] = meta;
        rosterOut[`${sp}:${pNorm}`] = meta;
      }

      const athleteId = p.athleteId || meta?.athleteId;
      if (!athleteId) continue;

      const key = `${sp}:${athleteId}`;
      if (!seenAthlete.has(key)) {
        seenAthlete.add(key);
        toFetch.push({ sport: sp, playerName: p.playerName, athleteId });
      }
    }

    // 3. Batch-fetch ESPN gamelogs concurrently
    const logs: Record<string, any[]> = {};
    await runWithConcurrency(toFetch, 10, async item => {
      try {
        const recentGames = await fetchAthleteGamelog(item.sport, item.athleteId);
        if (recentGames.length > 0) {
          logs[`${item.sport}:${item.athleteId}`] = recentGames;
          logs[`${item.sport}:${normalizePlayerName(item.playerName)}`] = recentGames;
        }
      } catch {
        // Skip failed athlete lookup gracefully
      }
    });

    return NextResponse.json({
      success: true,
      rosters: rosterOut,
      logs,
      count: Object.keys(logs).length,
      resolvedPlayers: toFetch.length,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, rosters: {}, logs: {}, error: err?.message || 'Failed to load batch trends' },
      { status: 500 }
    );
  }
}
