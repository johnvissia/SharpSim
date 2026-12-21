/**
 * Unified Odds Provider Helper
 * ----------------------------
 * Supports PropLine (1,000 free req/day, 1 req = 1 HTTP call, no market multiplier)
 * with seamless fallback to The Odds API (`ODDS_API_KEY`).
 *
 * Set `ODDS_PROVIDER=the_odds_api` to force The Odds API, or leave unset to
 * prefer PropLine whenever `PROPLINE_API_KEY` is configured.
 */

export type OddsProviderName = 'propline' | 'the_odds_api';

export interface OddsProviderConfig {
  provider: OddsProviderName;
  baseUrl: string;
  apiKey: string;
  headers: Record<string, string>;
  hasFallback: boolean;
}

const PROPLINE_BASE = 'https://api.prop-line.com/v1';
const THE_ODDS_API_BASE = 'https://api.the-odds-api.com/v4';

export function getOddsProviderChain(): OddsProviderConfig[] {
  const proplineKey = process.env.PROPLINE_API_KEY || '';
  const oddsApiKey = process.env.ODDS_API_KEY || process.env.NEXT_PUBLIC_ODDS_API_KEY || '';
  const forced = (process.env.ODDS_PROVIDER || '').toLowerCase();

  const proplineCfg: OddsProviderConfig | null = proplineKey
    ? {
        provider: 'propline',
        baseUrl: PROPLINE_BASE,
        apiKey: proplineKey,
        headers: { 'X-API-Key': proplineKey, 'User-Agent': 'StatLoq/1.0' },
        hasFallback: Boolean(oddsApiKey),
      }
    : null;

  const oddsApiCfg: OddsProviderConfig | null = oddsApiKey
    ? {
        provider: 'the_odds_api',
        baseUrl: THE_ODDS_API_BASE,
        apiKey: oddsApiKey,
        headers: { 'User-Agent': 'StatLoq/1.0' },
        hasFallback: false,
      }
    : null;

  if (forced === 'the_odds_api') {
    return [oddsApiCfg, proplineCfg].filter(Boolean) as OddsProviderConfig[];
  }
  return [proplineCfg, oddsApiCfg].filter(Boolean) as OddsProviderConfig[];
}

export function buildProviderUrl(cfg: OddsProviderConfig, path: string, query: Record<string, string> = {}): string {
  const params = new URLSearchParams(query);
  if (cfg.provider === 'the_odds_api') {
    params.set('apiKey', cfg.apiKey);
  }
  const qs = params.toString();
  return `${cfg.baseUrl}${path}${qs ? `?${qs}` : ''}`;
}

export function getRemainingFromHeaders(res: Response, cfg: OddsProviderConfig): number | null {
  const raw =
    cfg.provider === 'propline'
      ? res.headers.get('x-daily-remaining') ?? res.headers.get('x-ratelimit-remaining')
      : res.headers.get('x-requests-remaining');
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Strip alternate/team/period sub-markets from PropLine game-line responses and
 * normalize abbreviated team names (`"ORL Magic"`) to full `home_team` / `away_team`
 * using `outcome.side`, keeping Firestore docs compact and 100% Odds-API compatible.
 */
export function normalizeGameLineBookmakers(game: any, preferredKeys = ['draftkings', 'fanduel', 'pinnacle', 'betmgm']): any[] {
  const rawBooks = Array.isArray(game?.bookmakers) ? game.bookmakers : [];
  const homeTeam = String(game?.home_team || '');
  const awayTeam = String(game?.away_team || '');

  const filtered = rawBooks.filter((b: any) => !preferredKeys.length || preferredKeys.includes(b.key));
  const toUse = filtered.length > 0 ? filtered : rawBooks.slice(0, 4);

  return toUse
    .map((b: any) => {
      const markets = (Array.isArray(b.markets) ? b.markets : [])
        .filter((m: any) => {
          if (!['h2h', 'spreads', 'totals'].includes(m.key)) return false;
          // Exclude PropLine alternates, period lines, and team totals
          if (m.line_type && m.line_type !== 'main') return false;
          if (m.period) return false;
          if (m.team) return false;
          return true;
        })
        .slice(0, 3)
        .map((m: any) => ({
          key: m.key,
          outcomes: (Array.isArray(m.outcomes) ? m.outcomes : []).map((o: any) => {
            let name = String(o.name || '');
            if (o.side === 'home' && homeTeam) name = homeTeam;
            else if (o.side === 'away' && awayTeam) name = awayTeam;
            else if (o.side === 'draw') name = 'Draw';
            return {
              name,
              price: Number(o.price ?? 0),
              ...(o.point !== null && o.point !== undefined ? { point: Number(o.point) } : {}),
            };
          }),
        }));

      if (markets.length === 0) return null;
      return {
        key: String(b.key || ''),
        title: String(b.title || b.key || ''),
        markets,
      };
    })
    .filter(Boolean);
}

export interface ParsedPropOutcome {
  playerName: string;
  line: number;
  side: 'over' | 'under' | 'yes';
  price: number;
  isAlt: boolean;
}

/**
 * Parse both standard The Odds API player-prop outcomes (`Over`/`Under`/`Yes` + `point`)
 * and PropLine milestone outcomes (`"150+ Passing Yards"` with `point: null`,
 * or anytime TD where `name === description === playerName`).
 */
export function parseProviderPropOutcome(outcome: any, isOneSided: boolean): ParsedPropOutcome | null {
  const playerName = String(outcome?.description || outcome?.name || '').trim();
  const rawName = String(outcome?.name || '').trim();
  const price = Number(outcome?.price);
  if (!playerName || !Number.isFinite(price) || price === 0) return null;

  const hasPoint = outcome?.point !== null && outcome?.point !== undefined && Number.isFinite(Number(outcome.point));

  if (rawName === 'Over' && hasPoint) {
    return { playerName, line: Number(outcome.point), side: 'over', price, isAlt: false };
  }
  if (rawName === 'Under' && hasPoint) {
    return { playerName, line: Number(outcome.point), side: 'under', price, isAlt: false };
  }
  if (rawName === 'Yes' && isOneSided) {
    return { playerName, line: hasPoint ? Number(outcome.point) : 0.5, side: 'yes', price, isAlt: false };
  }

  // PropLine milestone format e.g. "10+ Points", "150+ Passing Yards", "2+ Receptions", "1+ Shots"
  const milestoneMatch = rawName.match(/^(\d+(?:\.\d+)?)\+\s*/);
  if (milestoneMatch) {
    return {
      playerName,
      line: parseFloat(milestoneMatch[1]),
      side: 'over',
      price,
      isAlt: true,
    };
  }

  // PropLine anytime TD / goalscorer format where name === playerName (no "Yes")
  if (isOneSided && rawName.toLowerCase() === playerName.toLowerCase()) {
    return { playerName, line: 0.5, side: 'yes', price, isAlt: false };
  }

  return null;
}
