import { normalizePlayerName, normalizeMarketKey, type ActivePropSport } from '@/lib/prop-utils';
import { teamNameMap } from '@/lib/team-names';

export interface GameTile {
  id: string;
  sport: ActivePropSport;
  sportKey: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
}

export interface LoadedProp {
  id: string;
  gameId?: string;
  sport?: string;
  matchup?: string;
  commenceTime?: string;
  playerId: string;
  playerName: string;
  market: string;
  marketKey?: string;
  line: number;
  overOdds: number;
  underOdds: number | null;
  isAlt?: boolean;
}

export interface PlayerMeta {
  jersey?: string;
  position?: string;
  athleteId?: string;
  teamAbbr?: string;
  teamName?: string;
  teamColor?: string;
  teamAltColor?: string;
  teamLogo?: string | null;
}

export interface EspnTeamInfo {
  id: string;
  name: string;
  abbr: string;
  color?: string;
  altColor?: string;
  logo?: string;
}

export const LEAGUE_ORDER: ActivePropSport[] = ['EPL', 'NFL', 'NBA'];

export const GAMELOG_CACHE = new Map<string, any[]>();
export const ROSTER_CACHE = new Map<string, Record<string, PlayerMeta>>();
export const TEAMS_CACHE = new Map<string, EspnTeamInfo[]>();

// Reliable team color fallback map (primary, secondary) if ESPN omits hex colors
export const FALLBACK_TEAM_COLORS: Record<string, [string, string]> = {
  arsenal: ['EF0107', 'FFFFFF'],
  astonvilla: ['670E36', '95BFE5'],
  bournemouth: ['DA291C', '000000'],
  brentford: ['E30613', 'FFFFFF'],
  brighton: ['0057B8', 'FFFFFF'],
  chelsea: ['034694', 'FFFFFF'],
  crystalpalace: ['1B458F', 'C4122E'],
  everton: ['003399', 'FFFFFF'],
  fulham: ['111111', 'FFFFFF'],
  ipswich: ['0044A9', 'FFFFFF'],
  leeds: ['FFFFFF', '1D428A'],
  liverpool: ['C8102E', 'F6EB61'],
  manchestercity: ['6CABDD', '1C2C5B'],
  manchesterunited: ['DA291C', 'FBE122'],
  newcastle: ['241F20', 'FFFFFF'],
  nottingham: ['DD0000', 'FFFFFF'],
  sunderland: ['EB172B', 'FFFFFF'],
  tottenham: ['132257', 'FFFFFF'],
  westham: ['7A263A', '1BB1E7'],
  wolverhampton: ['FDB913', '231F20'],
  chiefs: ['E31837', 'FFB81C'],
  eagles: ['004C54', 'A5ACAF'],
  bills: ['00338D', 'C60C30'],
  ravens: ['241773', '9E7C0C'],
  giants: ['0B2265', 'A71930'],
  browns: ['311D00', 'FF3C00'],
  cowboys: ['003594', '869397'],
  celtics: ['007A33', 'BA9653'],
  lakers: ['552583', 'FDB927'],
};

export function getEspnSportPath(sport: ActivePropSport): string {
  if (sport === 'NFL') return 'football/nfl';
  if (sport === 'EPL') return 'soccer/eng.1';
  return 'basketball/nba';
}

export function normalizeLogoKey(name: string): string {
  return (name || '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

export function stripNameSuffix(norm: string): string {
  return norm.replace(/(jr|sr|ii|iii|iv|v)$/, '');
}

export function resolveTeamColors(teamName: string, primary?: string, secondary?: string): [string, string] {
  const validHex = (h?: string) => {
    const clean = (h || '').replace('#', '');
    return /^[0-9a-fA-F]{6}$/.test(clean) ? clean : '';
  };
  const p = validHex(primary);
  const s = validHex(secondary);
  if (p) return [p, s || 'FFFFFF'];

  const norm = normalizeLogoKey(teamName);
  for (const [key, pair] of Object.entries(FALLBACK_TEAM_COLORS)) {
    if (norm.includes(key)) return pair;
  }
  return ['3b4252', 'cbd5e1'];
}

export function findTeamLogo(teamName: string, logoIndex: Map<string, string>): string | null {
  const norm = normalizeLogoKey(teamName);
  if (!norm) return null;
  const exact = logoIndex.get(norm);
  if (exact) return exact;
  for (const [k, url] of logoIndex.entries()) {
    if (k.includes(norm) || norm.includes(k)) return url;
  }
  const tokens = teamName.toLowerCase().replace(/&/g, '').split(/\s+/).filter(t => t.length > 3);
  if (tokens.length > 0) {
    for (const [k, url] of logoIndex.entries()) {
      if (tokens.every(tok => k.includes(tok))) return url;
    }
    const lastToken = tokens[tokens.length - 1];
    for (const [k, url] of logoIndex.entries()) {
      if (k.includes(lastToken)) return url;
    }
  }
  return null;
}

export function getTrendStatValue(game: any, marketKey: string): number {
  const m = normalizeMarketKey(marketKey).replace(/[^a-z_]/g, '');
  if (m in game && typeof game[m] === 'number') return game[m];
  if (m.includes('pass') && m.includes('td')) return game.pass_tds ?? 0;
  if (m.includes('pass') && m.includes('yd')) return game.pass_yds ?? 0;
  if (m.includes('rush') && m.includes('yd')) return game.rush_yds ?? 0;
  if (m.includes('reception') && m.includes('yd')) return game.reception_yds ?? 0;
  if (m.includes('receptions')) return game.receptions ?? 0;
  if (m.includes('anytime') && m.includes('td')) return game.anytime_td ?? 0;
  if (m.includes('goal')) return game.goal_scorer_anytime ?? game.goals ?? 0;
  if (m.includes('shots_on_target') || (m.includes('shot') && m.includes('target'))) return game.shots_on_target ?? 0;
  if (m.includes('shot')) return game.shots ?? 0;
  if (m.includes('point') && m.includes('rebound') && m.includes('assist')) return game.points_rebounds_assists ?? 0;
  if (m.includes('point')) return game.points ?? 0;
  if (m.includes('rebound')) return game.rebounds ?? 0;
  if (m.includes('assist')) return game.assists ?? 0;
  if (m.includes('three')) return game.threes ?? 0;
  return 0;
}

export function didStatHit(
  value: number,
  line: number,
  side: 'over' | 'under',
  isAlt = false
): boolean {
  if (side === 'under') return value < line;
  if (isAlt && Number.isInteger(line)) return value >= line;
  return value > line;
}

export function lookupPlayerMeta(
  playerName: string,
  rosterMap: Record<string, PlayerMeta>
): PlayerMeta | undefined {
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

export async function fetchRostersForGames(
  games: GameTile[],
  logoIndex: Map<string, string>
): Promise<Record<string, PlayerMeta>> {
  const merged: Record<string, PlayerMeta> = {};
  const bySport = new Map<ActivePropSport, GameTile[]>();
  for (const g of games) {
    if (!bySport.has(g.sport)) bySport.set(g.sport, []);
    bySport.get(g.sport)!.push(g);
  }

  await Promise.allSettled(
    Array.from(bySport.entries()).map(async ([sport, sportGames]) => {
      const sportPath = getEspnSportPath(sport);
      let teams = TEAMS_CACHE.get(sportPath);
      if (!teams) {
        const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sportPath}/teams?limit=100`);
        if (res.ok) {
          const data = await res.json();
          const rawTeams = data.sports?.[0]?.leagues?.[0]?.teams || [];
          teams = rawTeams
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
          TEAMS_CACHE.set(sportPath, teams!);
        }
      }
      if (!teams) return;

      const matchedTeamIds = new Map<string, EspnTeamInfo>();
      for (const game of sportGames) {
        const homeNorm = normalizeLogoKey(game.homeTeam);
        const awayNorm = normalizeLogoKey(game.awayTeam);
        for (const t of teams) {
          const tn = normalizeLogoKey(t.name);
          if (tn.includes(homeNorm) || homeNorm.includes(tn) || tn.includes(awayNorm) || awayNorm.includes(tn)) {
            matchedTeamIds.set(t.id, t);
          }
        }
      }

      await Promise.allSettled(
        Array.from(matchedTeamIds.values()).map(async team => {
          const ck = `${sportPath}:${team.id}`;
          if (ROSTER_CACHE.has(ck)) {
            Object.assign(merged, ROSTER_CACHE.get(ck)!);
            return;
          }
          const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sportPath}/teams/${team.id}/roster`);
          if (!res.ok) return;
          const data = await res.json();
          const rawAthletes = data.athletes || [];
          const flat = rawAthletes.flatMap((entry: any) => (Array.isArray(entry.items) ? entry.items : [entry]));
          const map: Record<string, PlayerMeta> = {};
          const teamLogo = team.logo || findTeamLogo(team.name, logoIndex);
          for (const a of flat) {
            if (a?.displayName) {
              const info: PlayerMeta = {
                jersey: a.jersey ? String(a.jersey) : undefined,
                position: a.position?.abbreviation,
                athleteId: a.id ? String(a.id) : undefined,
                teamAbbr: team.abbr || undefined,
                teamColor: team.color || undefined,
                teamAltColor: team.altColor || undefined,
                teamLogo,
              };
              const fullKey = normalizePlayerName(a.displayName);
              map[fullKey] = info;
              const noSuffixKey = stripNameSuffix(fullKey);
              if (noSuffixKey !== fullKey) map[noSuffixKey] = info;
            }
          }
          ROSTER_CACHE.set(ck, map);
          Object.assign(merged, map);
        })
      );
    })
  );

  return merged;
}

export function getTeamAbbrev(teamName: string): string {
  const parts = (teamName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].slice(0, 3).toUpperCase();
  const last = parts[parts.length - 1];
  return last.slice(0, 3).toUpperCase();
}

const TEAM_CITY_OVERRIDES: Record<string, string> = {
  'Philadelphia Eagles': 'Philly',
  'Philadelphia 76ers': 'Philly',
  'Philadelphia Flyers': 'Philly',
  'Philadelphia Phillies': 'Philly',
  'Los Angeles Chargers': 'LA Chargers',
  'Los Angeles Rams': 'LA Rams',
  'Los Angeles Lakers': 'LA Lakers',
  'Los Angeles Clippers': 'LA Clippers',
  'New York Giants': 'NY Giants',
  'New York Jets': 'NY Jets',
  'New York Knicks': 'New York',
  'Manchester City': 'Man City',
  'Manchester United': 'Man United',
  'Wolverhampton Wanderers': 'Wolves',
  'Brighton & Hove Albion': 'Brighton',
  'Brighton and Hove Albion': 'Brighton',
  'Tottenham Hotspur': 'Tottenham',
  'West Ham United': 'West Ham',
  'Newcastle United': 'Newcastle',
  'Nottingham Forest': 'Nottingham',
  'AFC Bournemouth': 'Bournemouth',
  'Leeds United': 'Leeds',
  'Leicester City': 'Leicester',
  'Ipswich Town': 'Ipswich',
  'Portland Trail Blazers': 'Portland',
  'Boston Red Sox': 'Boston',
  'Chicago White Sox': 'Chicago',
  'Toronto Blue Jays': 'Toronto',
  'Golden State Warriors': 'Golden State',
  'San Francisco 49ers': 'San Francisco',
  'New England Patriots': 'New England',
  'New Orleans Saints': 'New Orleans',
  'New Orleans Pelicans': 'New Orleans',
  'Oklahoma City Thunder': 'Oklahoma City',
  'Green Bay Packers': 'Green Bay',
  'Kansas City Chiefs': 'Kansas City',
  'Las Vegas Raiders': 'Las Vegas',
  'San Antonio Spurs': 'San Antonio',
  'Tampa Bay Buccaneers': 'Tampa Bay',
};

const TEAM_MASCOTS_RE =
  /\s+(Cardinals|Falcons|Ravens|Bills|Panthers|Bears|Bengals|Browns|Cowboys|Broncos|Lions|Packers|Texans|Colts|Jaguars|Chiefs|Raiders|Chargers|Rams|Dolphins|Vikings|Patriots|Saints|Giants|Jets|Eagles|Steelers|49ers|Seahawks|Buccaneers|Titans|Commanders|Hawks|Celtics|Nets|Hornets|Bulls|Cavaliers|Mavericks|Nuggets|Pistons|Warriors|Rockets|Pacers|Clippers|Lakers|Grizzlies|Heat|Bucks|Timberwolves|Pelicans|Knicks|Thunder|Magic|76ers|Sixers|Suns|Trail Blazers|Blazers|Kings|Spurs|Raptors|Jazz|Wizards|United|City|Hotspur|Wanderers|Albion|Town|Forest)$/i;

export function getTeamCityName(teamName: string): string {
  const raw = (teamName || '').trim();
  if (!raw) return '';
  const canonical = teamNameMap[raw] || teamNameMap[raw.toUpperCase()] || raw;
  if (TEAM_CITY_OVERRIDES[canonical]) return TEAM_CITY_OVERRIDES[canonical];
  if (TEAM_CITY_OVERRIDES[raw]) return TEAM_CITY_OVERRIDES[raw];
  const stripped = canonical.replace(TEAM_MASCOTS_RE, '').trim();
  if (!stripped) return canonical;
  if (stripped === 'Philadelphia') return 'Philly';
  return stripped;
}
