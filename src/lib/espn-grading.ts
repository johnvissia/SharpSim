import { normalizeTeamName } from '@/lib/team-names';
import type { ParlayLeg, SportName, UserBet } from '@/lib/types';

export type EspnEventState = 'final' | 'canceled' | 'postponed' | 'pending';

export interface EspnScoreboardEvent {
  id: string;
  sport: SportName;
  sportPath: string;
  commenceTime: string;
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  state: EspnEventState;
  statusName: string;
  finalScore: string;
}

export interface ParsedBoxScorePlayer {
  athleteId: string;
  name: string;
  played: boolean;
  stats: Record<string, number>;
}

const SPORT_TO_ESPN_PATH: Record<string, string> = {
  NBA: 'basketball/nba',
  BASKETBALL_NBA: 'basketball/nba',
  NFL: 'football/nfl',
  AMERICANFOOTBALL_NFL: 'football/nfl',
  MLB: 'baseball/mlb',
  BASEBALL_MLB: 'baseball/mlb',
  NCAAM: 'basketball/mens-college-basketball',
  BASKETBALL_NCAAB: 'basketball/mens-college-basketball',
  EPL: 'soccer/eng.1',
  SOCCER_EPL: 'soccer/eng.1',
  UCL: 'soccer/uefa.champions',
  SOCCER_UEFA_CHAMPS_LEAGUE: 'soccer/uefa.champions',
  SOCCER_UEFA_CHAMPIONS: 'soccer/uefa.champions',
  NHL: 'hockey/nhl',
  ICEHOCKEY_NHL: 'hockey/nhl',
};

const SPORT_TO_CANONICAL: Record<string, SportName> = {
  NBA: 'NBA',
  BASKETBALL_NBA: 'NBA',
  NFL: 'NFL',
  AMERICANFOOTBALL_NFL: 'NFL',
  MLB: 'MLB',
  BASEBALL_MLB: 'MLB',
  NCAAM: 'NCAAM',
  BASKETBALL_NCAAB: 'NCAAM',
  EPL: 'EPL',
  SOCCER_EPL: 'EPL',
  UCL: 'UCL',
  SOCCER_UEFA_CHAMPS_LEAGUE: 'UCL',
  SOCCER_UEFA_CHAMPIONS: 'UCL',
  NHL: 'NHL',
  ICEHOCKEY_NHL: 'NHL',
};

const EXTRA_TEAM_ALIASES: Record<string, string> = {
  // NBA abbreviations
  phx: 'phoenix suns',
  gs: 'golden state warriors',
  gsw: 'golden state warriors',
  lal: 'los angeles lakers',
  lac: 'los angeles clippers',
  'la clippers': 'los angeles clippers',
  'la lakers': 'los angeles lakers',
  ny: 'new york knicks',
  nyk: 'new york knicks',
  bkn: 'brooklyn nets',
  brk: 'brooklyn nets',
  okc: 'oklahoma city thunder',
  nop: 'new orleans pelicans',
  no: 'new orleans pelicans',
  sas: 'san antonio spurs',
  sa: 'san antonio spurs',
  uta: 'utah jazz',
  wsh: 'washington wizards',
  was: 'washington wizards',
  // EPL / UCL aliases
  'man utd': 'manchester united',
  'man united': 'manchester united',
  'man city': 'manchester city',
  spurs: 'tottenham hotspur',
  tottenham: 'tottenham hotspur',
  wolves: 'wolverhampton wanderers',
  'nottm forest': 'nottingham forest',
  nottingham: 'nottingham forest',
  'west ham': 'west ham united',
  newcastle: 'newcastle united',
  brighton: 'brighton and hove albion',
  'crystal palace': 'crystal palace',
  leicester: 'leicester city',
  ipswich: 'ipswich town',
  leeds: 'leeds united',
  bournemouth: 'bournemouth',
  'afc bournemouth': 'bournemouth',
  psg: 'paris saint germain',
  'paris sg': 'paris saint germain',
  inter: 'inter milan',
  internazionale: 'inter milan',
  bayern: 'bayern munich',
  'fc bayern': 'bayern munich',
  barca: 'barcelona',
  atleti: 'atletico madrid',
};

export function resolveCanonicalSport(raw?: string | null): SportName | null {
  if (!raw) return null;
  const key = raw.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  return SPORT_TO_CANONICAL[key] || null;
}

export function getEspnSportPath(raw?: string | null): string | null {
  if (!raw) return null;
  const key = raw.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  return SPORT_TO_ESPN_PATH[key] || null;
}

export function isSoccerSport(raw?: string | null): boolean {
  const s = resolveCanonicalSport(raw);
  return s === 'EPL' || s === 'UCL';
}

export function canonicalizeTeam(name: string): string {
  if (!name) return '';
  const stripped = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.'’]/g, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (EXTRA_TEAM_ALIASES[stripped]) return canonicalizeCleanKey(EXTRA_TEAM_ALIASES[stripped]);

  const mapped = normalizeTeamName(name);
  const mappedLower = mapped
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.'’]/g, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (EXTRA_TEAM_ALIASES[mappedLower]) return canonicalizeCleanKey(EXTRA_TEAM_ALIASES[mappedLower]);
  return canonicalizeCleanKey(mappedLower);
}

function canonicalizeCleanKey(s: string): string {
  return s.replace(/[^a-z0-9]/g, '');
}

export function teamsMatch(a: string, b: string): boolean {
  const ca = canonicalizeTeam(a);
  const cb = canonicalizeTeam(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  if (ca.length >= 4 && cb.length >= 4) {
    return ca.includes(cb) || cb.includes(ca);
  }
  return false;
}

/**
 * Normalize a player name for matching across prop docs and ESPN box scores.
 */
export function normalizePlayerKey(name: string): string {
  return (name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Format an ISO timestamp / Date as YYYYMMDD in America/New_York (ET).
 */
export function formatEtDateYYYYMMDD(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const y = parts.find(p => p.type === 'year')?.value || '';
  const m = parts.find(p => p.type === 'month')?.value || '';
  const day = parts.find(p => p.type === 'day')?.value || '';
  return `${y}${m}${day}`;
}

/**
 * Return the ET date plus -1 and +1 day (YYYYMMDD) to eliminate UTC midnight misses.
 */
export function getCandidateDatesYYYYMMDD(iso: string): string[] {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return [];
  const out = new Set<string>();
  for (const deltaDays of [-1, 0, 1]) {
    const shifted = new Date(d.getTime() + deltaDays * 24 * 60 * 60 * 1000);
    const formatted = formatEtDateYYYYMMDD(shifted);
    if (formatted) out.add(formatted);
  }
  return Array.from(out);
}

/**
 * Strict finality gate for ESPN scoreboard events.
 */
export function classifyEspnEventStatus(event: any): { state: EspnEventState; statusName: string } {
  const type = event?.status?.type || {};
  const statusName = String(type.name || '').toUpperCase();
  const stateRaw = String(type.state || '').toLowerCase();
  const completed = type.completed === true;

  if (statusName.includes('CANCEL')) {
    return { state: 'canceled', statusName };
  }
  if (statusName.includes('POSTPON') || statusName.includes('DELAY') || statusName.includes('SUSPEND')) {
    return { state: 'postponed', statusName };
  }
  if (completed && stateRaw === 'post') {
    return { state: 'final', statusName };
  }
  return { state: 'pending', statusName };
}

export function parseEspnScoreboardEvents(sport: SportName, sportPath: string, data: any): EspnScoreboardEvent[] {
  const rawEvents: any[] = Array.isArray(data?.events) ? data.events : [];
  const out: EspnScoreboardEvent[] = [];

  for (const ev of rawEvents) {
    const id = String(ev?.id || '');
    const comp = ev?.competitions?.[0];
    const competitors: any[] = Array.isArray(comp?.competitors) ? comp.competitors : [];
    const home = competitors.find(c => c?.homeAway === 'home');
    const away = competitors.find(c => c?.homeAway === 'away');
    if (!id || !home || !away) continue;

    const homeTeam = String(home.team?.displayName || home.team?.name || '');
    const awayTeam = String(away.team?.displayName || away.team?.name || '');
    const homeScore = Number(home.score ?? 0);
    const awayScore = Number(away.score ?? 0);
    const { state, statusName } = classifyEspnEventStatus(ev);

    out.push({
      id,
      sport,
      sportPath,
      commenceTime: String(ev.date || comp?.date || ''),
      homeTeam,
      awayTeam,
      homeScore: Number.isFinite(homeScore) ? homeScore : 0,
      awayScore: Number.isFinite(awayScore) ? awayScore : 0,
      state,
      statusName,
      finalScore: `${awayScore}-${homeScore}`,
    });
  }

  return out;
}

export function findMatchingEspnEvent(
  target: {
    gameId?: string;
    espnEventId?: string;
    matchup?: string;
    pick?: string;
    commenceTime?: string;
    sport?: SportName | string;
  },
  eventsById: Map<string, EspnScoreboardEvent>,
  events: EspnScoreboardEvent[]
): EspnScoreboardEvent | null {
  // 1. Direct ESPN event ID match
  if (target.espnEventId && eventsById.has(String(target.espnEventId))) {
    return eventsById.get(String(target.espnEventId))!;
  }
  if (target.gameId && /^\d+$/.test(String(target.gameId)) && eventsById.has(String(target.gameId))) {
    return eventsById.get(String(target.gameId))!;
  }

  const targetSport = resolveCanonicalSport(target.sport);
  const targetMs = target.commenceTime ? new Date(target.commenceTime).getTime() : NaN;

  const splitMatchup = (target.matchup || '')
    .split(/\s+@\s+|\s+vs\.?\s+/i)
    .map(s => s.trim())
    .filter(Boolean);

  // 2. Match both home & away teams + date window (±36h)
  if (splitMatchup.length === 2) {
    const [teamA, teamB] = splitMatchup;
    for (const ev of events) {
      if (targetSport && ev.sport !== targetSport) continue;
      const direct = teamsMatch(teamA, ev.awayTeam) && teamsMatch(teamB, ev.homeTeam);
      const swapped = teamsMatch(teamA, ev.homeTeam) && teamsMatch(teamB, ev.awayTeam);
      if (!direct && !swapped) continue;

      if (Number.isFinite(targetMs) && ev.commenceTime) {
        const diffHours = Math.abs(targetMs - new Date(ev.commenceTime).getTime()) / 36e5;
        if (diffHours > 36) continue;
      }
      return ev;
    }
  }

  // 3. Fallback: match by pick team name + tighter date window (±24h)
  if (target.pick) {
    const pickTeamGuess = target.pick
      .replace(/\s+[-+]?\d*\.?\d+$/, '')
      .replace(/\s+(over|under|ml|moneyline).*$/i, '')
      .trim();

    if (pickTeamGuess.length >= 2) {
      for (const ev of events) {
        if (targetSport && ev.sport !== targetSport) continue;
        if (!teamsMatch(pickTeamGuess, ev.homeTeam) && !teamsMatch(pickTeamGuess, ev.awayTeam)) continue;
        if (Number.isFinite(targetMs) && ev.commenceTime) {
          const diffHours = Math.abs(targetMs - new Date(ev.commenceTime).getTime()) / 36e5;
          if (diffHours > 24) continue;
        }
        return ev;
      }
    }
  }

  return null;
}

/**
 * Grade game-line bets (moneyline/h2h, spread, total) from finalized ESPN scores.
 * Properly handles 3-way soccer regulation draws (Draw loses both Home and Away ML tickets).
 */
export function gradeGameLine(
  betType: string,
  pick: string,
  event: EspnScoreboardEvent
): 'won' | 'lost' | 'push' | null {
  const { homeTeam, awayTeam, homeScore, awayScore, sport } = event;
  const pickTrim = (pick || '').trim();
  const pickLower = pickTrim.toLowerCase();
  const normType = (betType || '').toLowerCase();

  if (normType === 'moneyline' || normType === 'h2h') {
    const soccer3Way = isSoccerSport(sport);
    const isDrawPick = pickLower === 'draw' || pickLower === 'tie' || pickLower.includes(' draw');

    if (homeScore === awayScore) {
      if (soccer3Way) {
        return isDrawPick ? 'won' : 'lost';
      }
      return 'push';
    }

    if (isDrawPick) return 'lost';

    const winner = homeScore > awayScore ? homeTeam : awayTeam;
    const loser = homeScore > awayScore ? awayTeam : homeTeam;
    const pickTeam = pickTrim.replace(/\s+(ml|moneyline)$/i, '').trim();

    if (teamsMatch(pickTeam, winner)) return 'won';
    if (teamsMatch(pickTeam, loser)) return 'lost';
    return null;
  }

  if (normType === 'spread') {
    const clean = pickTrim.replace(/\s*(pk|pick|even|ev)$/i, ' 0');
    const lastSpace = clean.lastIndexOf(' ');
    if (lastSpace === -1) return null;

    const teamPart = clean.slice(0, lastSpace).trim();
    const line = parseFloat(clean.slice(lastSpace + 1));
    if (!Number.isFinite(line)) return null;

    const isHome = teamsMatch(teamPart, homeTeam);
    const isAway = teamsMatch(teamPart, awayTeam);
    if (!isHome && !isAway) return null;

    const margin = isHome ? homeScore - awayScore : awayScore - homeScore;
    const adjusted = margin + line;
    if (adjusted > 0) return 'won';
    if (adjusted < 0) return 'lost';
    return 'push';
  }

  if (normType === 'total') {
    const matches = pickTrim.match(/\d+(?:\.\d+)?/g);
    if (!matches || matches.length === 0) return null;
    const line = parseFloat(matches[matches.length - 1]);
    if (!Number.isFinite(line)) return null;

    const total = homeScore + awayScore;
    if (total === line) return 'push';
    if (pickLower.includes('over') || /^o\s*\d/i.test(pickTrim)) {
      return total > line ? 'won' : 'lost';
    }
    if (pickLower.includes('under') || /^u\s*\d/i.test(pickTrim)) {
      return total < line ? 'won' : 'lost';
    }
    return null;
  }

  return null;
}

function toNum(v: any): number {
  if (v === null || v === undefined || v === '' || v === '-') return 0;
  const part = String(v).split(/[-/]/)[0];
  const n = Number(part);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Parse official player box-score statistics from ESPN's summary?event=... endpoint once per game.
 */
export function parseEspnSummaryBoxScore(sport: SportName, summary: any): {
  byId: Map<string, ParsedBoxScorePlayer>;
  byName: Map<string, ParsedBoxScorePlayer>;
} {
  const byId = new Map<string, ParsedBoxScorePlayer>();
  const byName = new Map<string, ParsedBoxScorePlayer>();

  const register = (player: ParsedBoxScorePlayer) => {
    if (player.athleteId) byId.set(player.athleteId, player);
    const nKey = normalizePlayerKey(player.name);
    if (nKey) byName.set(nKey, player);
  };

  if (isSoccerSport(sport)) {
    const rosters: any[] = Array.isArray(summary?.rosters) ? summary.rosters : [];
    for (const team of rosters) {
      for (const entry of team?.roster || []) {
        const athlete = entry?.athlete;
        if (!athlete?.displayName) continue;
        const stats: Record<string, number> = {};
        for (const s of entry?.stats || []) {
          if (s?.name) stats[String(s.name)] = Number(s.value ?? 0) || 0;
        }
        const goals = stats.totalGoals ?? stats.goals ?? 0;
        const assists = stats.goalAssists ?? stats.assists ?? 0;
        const shots = stats.totalShots ?? stats.shots ?? 0;
        const shotsOnTarget = stats.shotsOnTarget ?? 0;
        const appearances = stats.appearances ?? (entry?.starter ? 1 : 0);

        register({
          athleteId: String(athlete.id || ''),
          name: String(athlete.displayName),
          played: appearances > 0 || Boolean(entry?.starter) || shots > 0 || goals > 0 || assists > 0,
          stats: {
            goals,
            goal_scorer_anytime: goals,
            assists,
            shots,
            shots_on_target: shotsOnTarget,
            saves: stats.saves ?? 0,
            yellow_cards: stats.yellowCards ?? 0,
            red_cards: stats.redCards ?? 0,
          },
        });
      }
    }
    return { byId, byName };
  }

  const teams: any[] = Array.isArray(summary?.boxscore?.players) ? summary.boxscore.players : [];

  if (sport === 'NFL') {
    const acc = new Map<string, ParsedBoxScorePlayer>();
    const getOrCreate = (id: string, name: string): ParsedBoxScorePlayer => {
      const k = id || normalizePlayerKey(name);
      if (!acc.has(k)) {
        acc.set(k, { athleteId: id, name, played: true, stats: {} });
      }
      return acc.get(k)!;
    };

    for (const team of teams) {
      for (const group of team?.statistics || []) {
        const groupName = String(group?.name || '').toLowerCase();
        const labels: string[] = (group?.labels || group?.keys || []).map((l: any) => String(l).toUpperCase());
        const idxOf = (label: string) => labels.indexOf(label);

        for (const a of group?.athletes || []) {
          const id = String(a?.athlete?.id || '');
          const name = String(a?.athlete?.displayName || '');
          if (!name) continue;
          const st: any[] = a?.stats || [];
          const player = getOrCreate(id, name);

          if (groupName === 'passing') {
            player.stats.pass_yds = (player.stats.pass_yds || 0) + toNum(st[idxOf('YDS')]);
            player.stats.pass_tds = (player.stats.pass_tds || 0) + toNum(st[idxOf('TD')]);
            player.stats.interceptions = (player.stats.interceptions || 0) + toNum(st[idxOf('INT')]);
          } else if (groupName === 'rushing') {
            const rushTd = toNum(st[idxOf('TD')]);
            player.stats.rush_yds = (player.stats.rush_yds || 0) + toNum(st[idxOf('YDS')]);
            player.stats.rush_tds = (player.stats.rush_tds || 0) + rushTd;
            player.stats.anytime_td = (player.stats.anytime_td || 0) + rushTd;
          } else if (groupName === 'receiving') {
            const recTd = toNum(st[idxOf('TD')]);
            player.stats.receptions = (player.stats.receptions || 0) + toNum(st[idxOf('REC')]);
            player.stats.reception_yds = (player.stats.reception_yds || 0) + toNum(st[idxOf('YDS')]);
            player.stats.receiving_tds = (player.stats.receiving_tds || 0) + recTd;
            player.stats.anytime_td = (player.stats.anytime_td || 0) + recTd;
          }
        }
      }
    }

    for (const p of acc.values()) register(p);
    return { byId, byName };
  }

  // Default: NBA / NCAAM / MLB-style single-table stats
  for (const team of teams) {
    for (const group of team?.statistics || []) {
      const labels: string[] = (group?.labels || []).map((l: any) => String(l).toUpperCase());
      const idxOf = (...candidates: string[]) => {
        for (const c of candidates) {
          const i = labels.indexOf(c);
          if (i !== -1) return i;
        }
        return -1;
      };

      const minIdx = idxOf('MIN');
      const ptsIdx = idxOf('PTS');
      const rebIdx = idxOf('REB');
      const astIdx = idxOf('AST');
      const stlIdx = idxOf('STL');
      const blkIdx = idxOf('BLK');
      const toIdx = idxOf('TO');
      const threesIdx = idxOf('3PT', '3PM');
      // MLB batting helpers
      const hitsIdx = idxOf('H');
      const rIdx = idxOf('R');
      const rbiIdx = idxOf('RBI');
      const hrIdx = idxOf('HR');
      const soIdx = idxOf('K', 'SO');

      for (const a of group?.athletes || []) {
        const athlete = a?.athlete;
        if (!athlete?.displayName) continue;
        const st: any[] = a?.stats || [];
        const minStr = minIdx !== -1 ? String(st[minIdx] || '') : '';
        const didNotPlay = Boolean(a?.didNotPlay) || (minIdx !== -1 && (minStr === '' || minStr === '0' || minStr === '0:00' || minStr === '--'));

        const points = ptsIdx !== -1 ? toNum(st[ptsIdx]) : 0;
        const rebounds = rebIdx !== -1 ? toNum(st[rebIdx]) : 0;
        const assists = astIdx !== -1 ? toNum(st[astIdx]) : 0;
        const steals = stlIdx !== -1 ? toNum(st[stlIdx]) : 0;
        const blocks = blkIdx !== -1 ? toNum(st[blkIdx]) : 0;
        const turnovers = toIdx !== -1 ? toNum(st[toIdx]) : 0;
        const threes = threesIdx !== -1 ? toNum(st[threesIdx]) : 0;

        register({
          athleteId: String(athlete.id || ''),
          name: String(athlete.displayName),
          played: !didNotPlay,
          stats: {
            points,
            rebounds,
            assists,
            steals,
            blocks,
            turnovers,
            threes,
            points_rebounds_assists: points + rebounds + assists,
            points_rebounds: points + rebounds,
            points_assists: points + assists,
            rebounds_assists: rebounds + assists,
            steals_blocks: steals + blocks,
            hits: hitsIdx !== -1 ? toNum(st[hitsIdx]) : 0,
            runs: rIdx !== -1 ? toNum(st[rIdx]) : 0,
            rbi: rbiIdx !== -1 ? toNum(st[rbiIdx]) : 0,
            home_runs: hrIdx !== -1 ? toNum(st[hrIdx]) : 0,
            strikeouts: soIdx !== -1 ? toNum(st[soIdx]) : 0,
          },
        });
      }
    }
  }

  return { byId, byName };
}

function resolvePropStatKey(market: string): string | null {
  const m = (market || '').toLowerCase().trim().replace(/^player_/, '').replace(/_alternate$/, '');
  if (m === 'pts' || m === 'points') return 'points';
  if (m === 'reb' || m === 'rebounds') return 'rebounds';
  if (m === 'ast' || m === 'assists') return 'assists';
  if (m === 'stl' || m === 'steals') return 'steals';
  if (m === 'blk' || m === 'blocks') return 'blocks';
  if (m === 'to' || m === 'turnovers') return 'turnovers';
  if (m === '3pt' || m === 'threes' || m === 'three_pointers_made' || m === '3-pointers') return 'threes';
  if (m === 'pra' || m === 'pts+reb+ast' || m.includes('pts + reb + ast') || m === 'points_rebounds_assists') {
    return 'points_rebounds_assists';
  }
  if (m === 'pr' || m === 'pts+reb' || m === 'points_rebounds') return 'points_rebounds';
  if (m === 'pa' || m === 'pts+ast' || m === 'points_assists') return 'points_assists';
  if (m === 'ra' || m === 'reb+ast' || m === 'rebounds_assists') return 'rebounds_assists';
  if (m === 'sb' || m === 'blk+stl' || m === 'steals_blocks') return 'steals_blocks';
  if (m.includes('pass') && (m.includes('td') || m.includes('touchdown'))) return 'pass_tds';
  if (m.includes('pass') && (m.includes('yd') || m.includes('yard'))) return 'pass_yds';
  if (m.includes('rush') && (m.includes('yd') || m.includes('yard'))) return 'rush_yds';
  if ((m.includes('rec') || m.includes('receiv')) && (m.includes('yd') || m.includes('yard'))) return 'reception_yds';
  if (m === 'receptions' || m === 'rec') return 'receptions';
  if (m.includes('touchdown') || m.includes('anytime_td') || m === 'td' || m === 'tds_over') return 'anytime_td';
  if (m.includes('goal')) return 'goals';
  if (m.includes('shot') && m.includes('target')) return 'shots_on_target';
  if (m.includes('shot')) return 'shots';
  return null;
}

function findPlayerInBoxScore(
  leg: Pick<ParlayLeg, 'playerId' | 'playerName' | 'pick' | 'market'>,
  boxScore: { byId: Map<string, ParsedBoxScorePlayer>; byName: Map<string, ParsedBoxScorePlayer> }
): ParsedBoxScorePlayer | null {
  if (leg.playerId && /^\d+$/.test(leg.playerId) && boxScore.byId.has(leg.playerId)) {
    return boxScore.byId.get(leg.playerId)!;
  }

  const nameCandidates: string[] = [];
  if (leg.playerName) nameCandidates.push(leg.playerName);
  if (leg.playerId && !/^\d+$/.test(leg.playerId)) {
    nameCandidates.push(leg.playerId.replace(/_/g, ' '));
  }
  if (leg.pick) {
    // Handles "Jahmyr Gibbs Touchdowns - Anytime (Yes)" or "LeBron James Over 24.5 Points"
    const beforeDash = leg.pick.split(' - ')[0] || leg.pick;
    const beforeOU = beforeDash.replace(/\s+(over|under)\s+.*$/i, '').trim();
    const cleaned = leg.market
      ? beforeOU.replace(new RegExp(`\\s+${leg.market.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '').trim()
      : beforeOU;
    if (cleaned) nameCandidates.push(cleaned);
  }

  for (const cand of nameCandidates) {
    const key = normalizePlayerKey(cand);
    if (key && boxScore.byName.has(key)) {
      return boxScore.byName.get(key)!;
    }
  }

  // Soft substring fallback for middle initials / suffixes
  for (const cand of nameCandidates) {
    const key = normalizePlayerKey(cand);
    if (key.length < 5) continue;
    for (const [k, player] of boxScore.byName.entries()) {
      if (k.includes(key) || key.includes(k)) {
        return player;
      }
    }
  }

  return null;
}

export function gradePlayerPropLeg(
  leg: Pick<ParlayLeg, 'playerId' | 'playerName' | 'pick' | 'market' | 'line'>,
  boxScore: { byId: Map<string, ParsedBoxScorePlayer>; byName: Map<string, ParsedBoxScorePlayer> }
): 'won' | 'lost' | 'push' | null {
  if (!leg.market) return null;
  const statKey = resolvePropStatKey(leg.market);
  if (!statKey) return null;

  const player = findPlayerInBoxScore(leg, boxScore);
  // DNP or not listed in completed game box score -> void/push
  if (!player || !player.played) {
    return 'push';
  }

  const actual = player.stats[statKey];
  if (typeof actual !== 'number' || !Number.isFinite(actual)) {
    return null;
  }

  const pickLower = (leg.pick || '').toLowerCase();
  const isOneSidedYes =
    statKey === 'anytime_td' ||
    statKey === 'goals' ||
    pickLower.includes('anytime') ||
    pickLower.includes('(yes)') ||
    /\d\+\s*tds?/.test(pickLower);

  const line = typeof leg.line === 'number' && Number.isFinite(leg.line) ? leg.line : isOneSidedYes ? 0.5 : NaN;
  if (!Number.isFinite(line)) return null;

  if (isOneSidedYes) {
    return actual > line ? 'won' : 'lost';
  }

  // Milestone alt props like "25+", "3+ Threes", "10+ Rebounds" win on exact hit (no push)
  const isMilestonePlus = /\d+(?:\.\d+)?\+/.test(pickLower);
  if (isMilestonePlus) {
    return actual >= line ? 'won' : 'lost';
  }

  if (actual === line) return 'push';
  if (pickLower.includes('under')) {
    return actual < line ? 'won' : 'lost';
  }
  return actual > line ? 'won' : 'lost';
}

export function americanToDecimal(americanOdds: number): number {
  if (!Number.isFinite(americanOdds) || americanOdds === 0) return 1.0;
  return americanOdds > 0 ? 1 + americanOdds / 100 : 1 + 100 / Math.abs(americanOdds);
}

/**
 * Compute parlay settlement payout, recalculating combined multiplier strictly over 'won' legs if any pushed/voided.
 */
export function computeParlaySettlement(
  stake: number,
  legs: Array<Pick<ParlayLeg, 'status' | 'legStatus' | 'odds'>>,
  profitBoostPercent?: number
): { status: 'pending' | 'won' | 'lost' | 'push'; payout: number } {
  const states = legs.map(l => l.legStatus || l.status || 'pending');

  // If ANY leg lost, immediately settle entire parlay as lost
  if (states.some(s => s === 'lost')) {
    return { status: 'lost', payout: 0 };
  }

  // Still waiting on at least one leg
  if (states.some(s => s === 'pending')) {
    return { status: 'pending', payout: 0 };
  }

  const wonLegs = legs.filter((_, i) => states[i] === 'won');
  if (wonLegs.length === 0) {
    // All legs pushed or voided -> full stake refund
    return { status: 'push', payout: Number(stake.toFixed(2)) };
  }

  const combinedDecimal = wonLegs.reduce((acc, l) => acc * americanToDecimal(l.odds), 1);
  const boostMult =
    profitBoostPercent && Number.isFinite(profitBoostPercent) && profitBoostPercent > 0
      ? 1 + profitBoostPercent / 100
      : 1;
  const baseProfit = stake * (combinedDecimal - 1);
  return {
    status: 'won',
    payout: Number((stake + baseProfit * boostMult).toFixed(2)),
  };
}

export function computeSingleSettlement(
  stake: number,
  potentialWinnings: number,
  odds: number,
  result: 'won' | 'lost' | 'push'
): number {
  if (result === 'lost') return 0;
  if (result === 'push') return Number(stake.toFixed(2));
  if (Number.isFinite(potentialWinnings) && potentialWinnings > 0) {
    return Number(potentialWinnings.toFixed(2));
  }
  return Number((stake * americanToDecimal(odds)).toFixed(2));
}
