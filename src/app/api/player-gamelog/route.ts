import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

function getEspnSportPath(sport: string): string {
  switch (sport) {
    case 'NBA': return 'basketball/nba';
    case 'NFL': return 'football/nfl';
    case 'EPL': return 'soccer/eng.1';
    case 'MLB': return 'baseball/mlb';
    default: return 'basketball/nba';
  }
}

function normName(s: string): string {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
}

function toNum(v: any): number {
  if (v === null || v === undefined || v === '-' || v === '') return 0;
  const n = Number(String(v).split('-')[0]);
  return Number.isFinite(n) ? n : 0;
}

// In-memory cache to avoid hammering ESPN teams/rosters when resolving by playerName
const ROSTER_CACHE = new Map<string, { expiresAt: number; map: Map<string, string> }>();
const TEAMS_CACHE = new Map<string, { expiresAt: number; teams: Array<{ id: string; name: string }> }>();

async function resolveAthleteIdByName(sportPath: string, playerName: string, matchup?: string): Promise<string | null> {
  const targetNorm = normName(playerName);
  if (!targetNorm) return null;

  const now = Date.now();
  let teamsEntry = TEAMS_CACHE.get(sportPath);
  if (!teamsEntry || teamsEntry.expiresAt < now) {
    const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sportPath}/teams?limit=100`, { next: { revalidate: 86400 } });
    if (!res.ok) return null;
    const data = await res.json();
    const rawTeams = data.sports?.[0]?.leagues?.[0]?.teams || [];
    teamsEntry = {
      expiresAt: now + 24 * 60 * 60 * 1000,
      teams: rawTeams.map((t: any) => ({
        id: String(t.team?.id || ''),
        name: String(t.team?.displayName || ''),
      })).filter((t: any) => t.id && t.name)
    };
    TEAMS_CACHE.set(sportPath, teamsEntry);
  }

  let candidateTeams = teamsEntry.teams;
  if (matchup) {
    const parts = matchup.split(/ @ | vs /i).map(p => normName(p));
    const matched = teamsEntry.teams.filter(t => {
      const tn = normName(t.name);
      return parts.some(p => p && (tn.includes(p) || p.includes(tn)));
    });
    if (matched.length > 0) candidateTeams = matched;
  }

  for (const team of candidateTeams.slice(0, 6)) {
    const cacheKey = `${sportPath}:${team.id}`;
    let rosterEntry = ROSTER_CACHE.get(cacheKey);
    if (!rosterEntry || rosterEntry.expiresAt < now) {
      const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sportPath}/teams/${team.id}/roster`, { next: { revalidate: 3600 } });
      if (!res.ok) continue;
      const data = await res.json();
      const rawAthletes = data.athletes || [];
      const flat = rawAthletes.flatMap((entry: any) => Array.isArray(entry.items) ? entry.items : [entry]);
      const map = new Map<string, string>();
      for (const a of flat) {
        if (a?.displayName && a?.id) {
          map.set(normName(a.displayName), String(a.id));
        }
      }
      rosterEntry = { expiresAt: now + 6 * 60 * 60 * 1000, map };
      ROSTER_CACHE.set(cacheKey, rosterEntry);
    }

    const exact = rosterEntry.map.get(targetNorm);
    if (exact) return exact;
    for (const [nameKey, id] of rosterEntry.map.entries()) {
      if (nameKey.includes(targetNorm) || targetNorm.includes(nameKey)) {
        return id;
      }
    }
  }

  return null;
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    let athleteId = searchParams.get('athleteId') || '';
    const playerName = searchParams.get('playerName') || '';
    const matchup = searchParams.get('matchup') || '';
    const sport = (searchParams.get('sport') || 'NBA').toUpperCase();
    const sportPath = getEspnSportPath(sport);

    if (!athleteId && playerName) {
      const resolved = await resolveAthleteIdByName(sportPath, playerName, matchup);
      if (resolved) athleteId = resolved;
    }

    if (!athleteId) {
      return NextResponse.json({
        success: false,
        games: [],
        message: 'Could not match player to ESPN gamelog.'
      }, { status: 200 });
    }

    const url = `https://site.web.api.espn.com/apis/common/v3/sports/${sportPath}/athletes/${athleteId}/gamelog`;
    const res = await fetch(url, { next: { revalidate: 3600 } });

    if (!res.ok) {
      return NextResponse.json({ success: false, games: [], message: 'No gamelog data found' }, { status: 200 });
    }

    const data = await res.json();
    const statNames: string[] = data.names || [];
    // Flatten ALL categories (e.g. December, November, October) in the Regular Season
    // so L10 always shows the player's true last 10 games played.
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
      .slice(0, 10);

    const idx = (name: string) => statNames.indexOf(name);

    const games = recent.map((e: any) => {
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

      if (sport === 'NFL') {
        const passYds = toNum(stats[idx('passingYards')]);
        const passTds = toNum(stats[idx('passingTouchdowns')]);
        const rushYds = toNum(stats[idx('rushingYards')]);
        const rushTds = toNum(stats[idx('rushingTouchdowns')]);
        const recYds = toNum(stats[idx('receivingYards')]);
        const recTds = toNum(stats[idx('receivingTouchdowns')]);
        const receptions = toNum(stats[idx('receptions')]);
        const anytimeTd = rushTds + recTds;

        return {
          ...base,
          pass_yds: passYds,
          pass_tds: passTds,
          rush_yds: rushYds,
          rush_tds: rushTds,
          reception_yds: recYds,
          receiving_tds: recTds,
          receptions,
          anytime_td: anytimeTd,
        };
      }

      if (sport === 'EPL') {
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

      // Default: NBA
      const ptsIdx = idx('points');
      const rebIdx = idx('totalRebounds');
      const astIdx = idx('assists');
      const stlIdx = idx('steals');
      const blkIdx = idx('blocks');
      const toIdx = idx('turnovers');
      const threesIdx = statNames.findIndex(n => n.includes('threePointFieldGoalsMade'));

      const points = toNum(stats[ptsIdx]);
      const rebounds = toNum(stats[rebIdx]);
      const assists = toNum(stats[astIdx]);
      const steals = toNum(stats[stlIdx]);
      const blocks = toNum(stats[blkIdx]);
      const turnovers = toNum(stats[toIdx]);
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
        points_rebounds: points + rebounds,
        points_assists: points + assists,
        rebounds_assists: rebounds + assists,
        steals_blocks: steals + blocks
      };
    });

    return NextResponse.json({
      success: true,
      athleteId,
      sport,
      games: games.reverse() // Chronological order (oldest to newest) for left-to-right trend chart
    });
  } catch (error: any) {
    console.error('Error fetching athlete gamelog:', error);
    return NextResponse.json({ success: false, games: [], error: error.message }, { status: 200 });
  }
}
