'use client';

import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
  Loader2,
  AlertCircle,
  Search,
  ArrowLeft,
  RefreshCw,
  X,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Check,
  BarChart3,
  Layers,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useBetSlip } from '@/context/BetSlipContext';
import { useOddsFormat } from '@/context/OddsFormatContext';
import { useRetroLogos } from '@/context/RetroLogosContext';
import { useToast } from '@/hooks/use-toast';
import { fetchAllTeamLogos } from '@/lib/espn';
import { normalizeTeamName } from '@/lib/team-names';
import {
  type ActivePropSport,
  isOneSidedMarket,
  americanToImpliedProb,
  normalizePlayerName,
  normalizeMarketKey,
  getMarketMeta,
  getMarketPriority,
  selectCleanAltMilestones,
} from '@/lib/prop-utils';

interface GameTile {
  id: string;
  sport: ActivePropSport;
  sportKey: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
}

interface LoadedProp {
  id: string;
  playerId: string;
  playerName: string;
  market: string;
  marketKey?: string;
  line: number;
  overOdds: number;
  underOdds: number | null;
  isAlt?: boolean;
}

interface PlayerMeta {
  jersey?: string;
  position?: string;
  athleteId?: string;
  teamAbbr?: string;
  teamColor?: string;
  teamAltColor?: string;
  teamLogo?: string | null;
}

interface EspnTeamInfo {
  id: string;
  name: string;
  abbr: string;
  color?: string;
  altColor?: string;
  logo?: string;
}

// Reliable team color fallback map (primary, secondary) if ESPN omits hex colors (common for some EPL clubs)
const FALLBACK_TEAM_COLORS: Record<string, [string, string]> = {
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
  // Common NFL/NBA accents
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

function resolveTeamColors(teamName: string, primary?: string, secondary?: string): [string, string] {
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

interface LadderTile {
  id: string;
  label: string;
  odds: number;
  line: number;
  side: 'over' | 'under';
  pickString: string;
  marketId: string;
  isAlt: boolean;
}

interface GroupedPlayerRow {
  playerId: string;
  playerName: string;
  primaryLine: number;
  primaryImpliedProb: number;
  tiles: LadderTile[];
}

const LEAGUE_ORDER: ActivePropSport[] = ['EPL', 'NFL', 'NBA'];

const GAMELOG_CACHE = new Map<string, any[]>();
const ROSTER_CACHE = new Map<string, Record<string, PlayerMeta>>();
const TEAMS_CACHE = new Map<string, EspnTeamInfo[]>();

function getEspnSportPath(sport: ActivePropSport): string {
  if (sport === 'NFL') return 'football/nfl';
  if (sport === 'EPL') return 'soccer/eng.1';
  return 'basketball/nba';
}

function normalizeLogoKey(name: string): string {
  return (name || '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function stripNameSuffix(norm: string): string {
  return norm.replace(/(jr|sr|ii|iii|iv|v)$/, '');
}

function findTeamLogo(teamName: string, logoIndex: Map<string, string>): string | null {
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

function formatStartTime(iso: string): { time: string; dayLabel: string | null } {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return { time: '', dayLabel: null };
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isTomorrow = d.toDateString() === tomorrow.toDateString();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (isToday) return { time, dayLabel: null };
  if (isTomorrow) return { time, dayLabel: 'Tomorrow' };
  return {
    time,
    dayLabel: d.toLocaleDateString('en-US', { weekday: 'short' }),
  };
}

function formatCompactDateTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function getOneSidedLabel(sport: ActivePropSport): string {
  if (sport === 'NFL') return '1+ TD';
  if (sport === 'EPL') return 'Goal';
  return '1+';
}

function formatMilestone(line: number): string {
  const threshold = Number.isInteger(line) ? line : Math.ceil(line);
  return `${threshold}+`;
}

function getTrendStatValue(game: any, marketKey: string): number {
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

function TeamLogoImg({ src, name, size = 'md' }: { src: string | null; name: string; size?: 'xs' | 'sm' | 'md' }) {
  const [failed, setFailed] = useState(false);
  const dim = size === 'xs' ? 'w-3.5 h-3.5' : size === 'sm' ? 'w-5 h-5' : 'w-6 h-6';
  const initials = (name || '?')
    .split(/\s+/)
    .map(w => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  if (!src || failed) {
    return (
      <div className={`${dim} rounded-full bg-slate-800 flex items-center justify-center text-[7px] font-bold text-slate-400 shrink-0`}>
        {initials}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={name}
      className={`${dim} object-contain shrink-0`}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

/**
 * Clean FanDuel-style jersey SVG avatar with team primary + secondary trim colors,
 * player jersey number (when available), and overlapping miniature team logo badge.
 */
function JerseyBadge({ meta, fallbackLogo }: { meta?: PlayerMeta; fallbackLogo?: string | null }) {
  const [logoFailed, setLogoFailed] = useState(false);
  const rawPrimary = (meta?.teamColor || '').replace('#', '');
  const rawAlt = (meta?.teamAltColor || '').replace('#', '');
  const jerseyFill = /^[0-9a-fA-F]{6}$/.test(rawPrimary) ? `#${rawPrimary}` : '#334155';
  const trimColor = /^[0-9a-fA-F]{6}$/.test(rawAlt) ? `#${rawAlt}` : 'rgba(255,255,255,0.45)';
  const isLightFill =
    jerseyFill.toLowerCase() === '#ffffff' ||
    jerseyFill.toLowerCase() === '#f6eb61' ||
    jerseyFill.toLowerCase() === '#fdb913';
  const numColor = isLightFill ? '#0f172a' : '#ffffff';
  const badgeLogo = meta?.teamLogo || fallbackLogo || null;
  const jerseyNum = meta?.jersey ? String(meta.jersey).slice(0, 2) : '';

  return (
    <div className="relative w-10 h-10 shrink-0 flex items-center justify-center">
      <div
        style={{ backgroundColor: `${jerseyFill}1f`, borderColor: `${jerseyFill}66` }}
        className="w-10 h-10 rounded-full border flex items-center justify-center overflow-hidden"
      >
        <svg viewBox="0 0 36 36" className="w-7 h-7" aria-hidden="true">
          <path
            d="M11 6 L14.5 6 C15.2 8.2 16.4 9.2 18 9.2 C19.6 9.2 20.8 8.2 21.5 6 L25 6 L31 11.5 L27.2 15.5 L25 13.8 L25 30 L11 30 L11 13.8 L8.8 15.5 L5 11.5 Z"
            fill={jerseyFill}
            stroke={trimColor}
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path
            d="M14.5 6 C15.2 8.2 16.4 9.2 18 9.2 C19.6 9.2 20.8 8.2 21.5 6"
            fill="none"
            stroke={trimColor}
            strokeWidth="1.4"
          />
          {jerseyNum ? (
            <text
              x="18"
              y="22.8"
              textAnchor="middle"
              fill={numColor}
              fontSize="10.5"
              fontWeight="800"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {jerseyNum}
            </text>
          ) : null}
        </svg>
      </div>

      {badgeLogo && !logoFailed && (
        <div className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[#0f121b] ring-1 ring-slate-700/90 flex items-center justify-center overflow-hidden p-[1px]">
          <img
            src={badgeLogo}
            alt=""
            className="w-full h-full object-contain"
            loading="lazy"
            onError={() => setLogoFailed(true)}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Scrollable horizontal odds strip with hidden native scrollbars,
 * subtle left/right fade masks, and smooth hover chevron scroll buttons.
 */
function HorizontalOddsStrip({ children }: { children: React.ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const checkScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 4);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    checkScroll();
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(checkScroll);
    ro.observe(el);
    return () => ro.disconnect();
  }, [checkScroll, children]);

  const scrollBy = (delta: number) => {
    scrollRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  return (
    <div className="relative flex-1 min-w-0 group/strip">
      {canLeft && (
        <>
          <div className="pointer-events-none absolute inset-y-0 left-0 w-10 bg-gradient-to-r from-[#0f121b] via-[#0f121b]/80 to-transparent z-10" />
          <button
            type="button"
            aria-label="Scroll odds left"
            onClick={() => scrollBy(-280)}
            className="hidden sm:flex items-center justify-center absolute left-1 top-1/2 -translate-y-1/2 z-20 w-7 h-7 rounded-full bg-slate-900/95 border border-slate-700 text-slate-200 hover:bg-indigo-600 hover:border-indigo-500 shadow-lg opacity-0 group-hover/strip:opacity-100 transition-opacity"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        </>
      )}

      <div
        ref={scrollRef}
        onScroll={checkScroll}
        className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div className="flex items-center gap-2 sm:justify-end min-w-max py-0.5">
          {children}
        </div>
      </div>

      {canRight && (
        <>
          <div className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-[#0f121b] via-[#0f121b]/80 to-transparent z-10" />
          <button
            type="button"
            aria-label="Scroll odds right"
            onClick={() => scrollBy(280)}
            className="hidden sm:flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 z-20 w-7 h-7 rounded-full bg-slate-900/95 border border-slate-700 text-slate-200 hover:bg-indigo-600 hover:border-indigo-500 shadow-lg opacity-0 group-hover/strip:opacity-100 transition-opacity"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </>
      )}
    </div>
  );
}

function PlayerTrendPanel({
  athleteId,
  playerName,
  matchup,
  sport,
  marketKey,
  line,
}: {
  athleteId?: string;
  playerName: string;
  matchup: string;
  sport: ActivePropSport;
  marketKey: string;
  line: number;
}) {
  const cacheKey = `${sport}:${athleteId || normalizePlayerName(playerName)}`;
  const [games, setGames] = useState<any[]>(() => GAMELOG_CACHE.get(cacheKey) || []);
  const [loading, setLoading] = useState<boolean>(() => !GAMELOG_CACHE.has(cacheKey));
  const [gameCount, setGameCount] = useState<5 | 10>(10);

  useEffect(() => {
    if (GAMELOG_CACHE.has(cacheKey)) {
      setGames(GAMELOG_CACHE.get(cacheKey)!);
      setLoading(false);
      return;
    }

    let isMounted = true;
    setLoading(true);
    const params = new URLSearchParams({ sport, playerName, matchup });
    if (athleteId) params.set('athleteId', athleteId);

    fetch(`/api/player-gamelog?${params.toString()}`)
      .then(r => r.json())
      .then(data => {
        if (isMounted && data.success && Array.isArray(data.games)) {
          GAMELOG_CACHE.set(cacheKey, data.games);
          setGames(data.games);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [cacheKey, sport, athleteId, playerName, matchup]);

  if (loading) {
    return (
      <div className="bg-[#0b0e17] px-5 py-6 flex items-center justify-center gap-2 text-xs text-slate-400">
        <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />
        <span>Loading game logs...</span>
      </div>
    );
  }

  if (games.length === 0) {
    return (
      <div className="bg-[#0b0e17] px-5 py-5 text-center text-xs text-slate-500">
        No recent ESPN game log found for {playerName}.
      </div>
    );
  }

  const displayed = games.slice(-gameCount);
  const values = displayed.map(g => getTrendStatValue(g, marketKey));
  const maxVal = Math.max(...values, line, 1) * 1.18;
  const lineBottomPct = Math.min(Math.max((line / maxVal) * 100, 4), 92);
  const overCount = values.filter(v => v > line).length;
  const hitPct = displayed.length > 0 ? Math.round((overCount / displayed.length) * 100) : 0;
  const avgVal = values.length > 0 ? (values.reduce((a, b) => a + b, 0) / values.length).toFixed(1) : '0.0';

  return (
    <div className="bg-[#0b0e17] px-4 sm:px-6 pt-3 pb-4 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-4 text-xs">
          <span className="text-slate-400">Last {displayed.length}</span>
          <span className="text-slate-400">
            Avg <span className="font-mono font-semibold text-white tabular-nums ml-0.5">{avgVal}</span>
          </span>
          <span className="text-slate-400">
            Line <span className="font-mono font-semibold text-white tabular-nums ml-0.5">{line}</span>
          </span>
          <span className="text-slate-400">
            Hit{' '}
            <span className={`font-mono font-semibold tabular-nums ml-0.5 ${hitPct >= 50 ? 'text-emerald-400/90' : 'text-rose-400/90'}`}>
              {overCount}/{displayed.length} ({hitPct}%)
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1">
          {([5, 10] as const).map(n => (
            <button
              key={n}
              type="button"
              onClick={() => setGameCount(n)}
              className={`text-[11px] font-medium px-2.5 py-1 rounded-md transition-colors tabular-nums ${
                gameCount === n ? 'bg-slate-800 text-white' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {n}G
            </button>
          ))}
        </div>
      </div>

      <div className="pt-1">
        <div className="relative h-28 flex items-end justify-around gap-1.5 sm:gap-2.5 border-b border-slate-800/80">
          <div
            className="absolute left-0 right-0 h-0 border-t border-dashed border-slate-400/50 pointer-events-none z-10"
            style={{ bottom: `${lineBottomPct}%` }}
          >
            <span className="absolute right-0 top-0 text-[10px] font-mono text-slate-300 bg-[#0b0e17] pl-1.5 -translate-y-1/2 tabular-nums leading-none">
              {line}
            </span>
          </div>

          {displayed.map((g, idx) => {
            const val = values[idx];
            const isOver = val > line;
            const isPush = val === line;
            const heightPct = val === 0 ? 0 : Math.max((val / maxVal) * 100, 5);

            return (
              <div key={idx} className="flex-1 flex flex-col items-center justify-end h-full relative z-20">
                {val > 0 ? (
                  <div
                    style={{ height: `${heightPct}%` }}
                    className={`w-full ${gameCount === 10 ? 'max-w-[28px]' : 'max-w-[44px]'} rounded-t-[3px] transition-all ${
                      isOver ? 'bg-emerald-500/70' : isPush ? 'bg-slate-500/70' : 'bg-rose-500/60'
                    }`}
                  />
                ) : (
                  <div className="w-full max-w-[28px] h-[2px] bg-rose-500/45 rounded-full" />
                )}
              </div>
            );
          })}
        </div>

        <div className="flex items-start justify-around gap-1.5 sm:gap-2.5 pt-2">
          {displayed.map((g, idx) => {
            const val = values[idx];
            const isOver = val > line;
            const isPush = val === line;

            return (
              <div key={idx} className="flex-1 flex flex-col items-center min-w-0">
                <span
                  className={`text-[11px] font-mono font-semibold tabular-nums leading-tight ${
                    isOver ? 'text-emerald-400/90' : isPush ? 'text-slate-300' : 'text-rose-400/85'
                  }`}
                >
                  {val}
                </span>
                <span className="text-[10px] text-slate-500 truncate max-w-full mt-0.5">
                  {g.opponent}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default function PlayerPropsPage() {
  const { toast } = useToast();
  const { addPick, picks } = useBetSlip();
  const { formatOdds } = useOddsFormat();
  const { getTeamLogo } = useRetroLogos();

  const [selectedSport, setSelectedSport] = useState<'ALL' | ActivePropSport>('ALL');
  const [teamSearch, setTeamSearch] = useState('');
  const [selectedGame, setSelectedGame] = useState<GameTile | null>(null);
  const [loadedProps, setLoadedProps] = useState<LoadedProp[]>([]);
  const [propsLoading, setPropsLoading] = useState(false);
  const [propsError, setPropsError] = useState<string | null>(null);
  const [propsSource, setPropsSource] = useState<'cache' | 'live' | null>(null);
  const [activeMarketFilter, setActiveMarketFilter] = useState<string>('ALL');
  const [collapsedMarkets, setCollapsedMarkets] = useState<Record<string, boolean>>({});
  const [playerSearch, setPlayerSearch] = useState('');
  const [expandedRowKey, setExpandedRowKey] = useState<string | null>(null);
  const [rosterMap, setRosterMap] = useState<Record<string, PlayerMeta>>({});
  const [logoIndex, setLogoIndex] = useState<Map<string, string>>(new Map());
  const cachedSlatePropsRef = useRef<LoadedProp[] | null>(null);
  const slatePropsPromiseRef = useRef<Promise<LoadedProp[]> | null>(null);

  const loadCachedSlateProps = useCallback(async (): Promise<LoadedProp[]> => {
    if (cachedSlatePropsRef.current) return cachedSlatePropsRef.current;
    if (slatePropsPromiseRef.current) return slatePropsPromiseRef.current;

    slatePropsPromiseRef.current = fetch('/api/player-props')
      .then(async res => {
        if (!res.ok) return [];
        const data = await res.json().catch(() => null);
        const list: LoadedProp[] = Array.isArray(data?.props) ? data.props : [];
        cachedSlatePropsRef.current = list;
        return list;
      })
      .catch(() => [])
      .finally(() => {
        slatePropsPromiseRef.current = null;
      });

    return slatePropsPromiseRef.current;
  }, []);

  // Warm the shared 5-minute server cache once on mount (0 direct Firestore player_props reads)
  useEffect(() => {
    loadCachedSlateProps();
  }, [loadCachedSlateProps]);

  useEffect(() => {
    fetchAllTeamLogos()
      .then(logosMap => {
        const idx = new Map<string, string>();
        for (const [name, url] of Object.entries(logosMap || {})) {
          if (url) idx.set(normalizeLogoKey(name), url);
        }
        setLogoIndex(idx);
      })
      .catch(() => {});
  }, []);

  // Load upcoming games from the cached /api/dashboard snapshot feed (NO live Firestore onSnapshot listener)
  const [gameTiles, setGameTiles] = useState<GameTile[]>([]);
  const [gamesLoading, setGamesLoading] = useState<boolean>(true);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const isGameStarted = useCallback((commenceTime?: string | null, refNowMs?: number) => {
    if (!commenceTime) return false;
    const ms = new Date(commenceTime).getTime();
    return !Number.isFinite(ms) || ms <= (refNowMs ?? Date.now());
  }, []);

  useEffect(() => {
    const ACTIVE_SPORT_TO_KEY: Record<ActivePropSport, string> = {
      NBA: 'basketball_nba',
      NFL: 'americanfootball_nfl',
      EPL: 'soccer_epl',
    };
    const STORAGE_KEY = 'statloq_player_props_games_v1';
    const TTL_MS = 15 * 60 * 1000;

    let cancelled = false;

    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { loadedAt?: number; tiles?: GameTile[] };
        if (
          Array.isArray(parsed?.tiles) &&
          typeof parsed?.loadedAt === 'number' &&
          Date.now() - parsed.loadedAt < TTL_MS
        ) {
          const currentNow = Date.now();
          const seen = new Set<string>();
          const deduped = parsed.tiles
            .filter(g => !isGameStarted(g.commenceTime, currentNow))
            .filter(g => {
              const key = `${g.sport}_${normalizeTeamName(g.awayTeam).toLowerCase().replace(/[^a-z0-9]/g, '')}_${normalizeTeamName(g.homeTeam).toLowerCase().replace(/[^a-z0-9]/g, '')}_${(g.commenceTime || '').slice(0, 10)}`;
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            });
          setGameTiles(deduped);
          setGamesLoading(false);
          return;
        }
      }
    } catch {
      // Ignore storage errors
    }

    setGamesLoading(true);
    fetch('/api/dashboard')
      .then(async res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(data => {
        if (cancelled) return;
        const currentNow = Date.now();
        const maxMs = currentNow + 48 * 60 * 60 * 1000;
        const seen = new Set<string>();
        const out: GameTile[] = [];
        const rawGames = Array.isArray(data?.games) ? data.games : [];

        for (const g of rawGames) {
          const sport = String(g?.sport || '').toUpperCase() as ActivePropSport;
          if (!(sport in ACTIVE_SPORT_TO_KEY)) continue;
          if (g?.statusState === 'in' || g?.statusState === 'post' || Boolean(g?.completed)) continue;
          const homeTeam = g?.homeTeam?.name || '';
          const awayTeam = g?.awayTeam?.name || '';
          const commenceTime = g?.startTime || '';
          if (!homeTeam || !awayTeam || !commenceTime) continue;

          const startMs = new Date(commenceTime).getTime();
          if (!Number.isFinite(startMs) || startMs <= currentNow || startMs > maxMs) continue;

          const dayKey = commenceTime.slice(0, 10);
          const dedupeKey = `${sport}_${normalizeTeamName(awayTeam).toLowerCase().replace(/[^a-z0-9]/g, '')}_${normalizeTeamName(homeTeam).toLowerCase().replace(/[^a-z0-9]/g, '')}_${dayKey}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);

          out.push({
            id: g.oddsApiId || g.id,
            sport,
            sportKey: ACTIVE_SPORT_TO_KEY[sport],
            homeTeam,
            awayTeam,
            commenceTime,
          });
        }

        setGameTiles(out);
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ loadedAt: currentNow, tiles: out }));
        } catch {
          // Ignore storage quota errors
        }
      })
      .catch(() => {
        if (!cancelled) setGameTiles([]);
      })
      .finally(() => {
        if (!cancelled) setGamesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isGameStarted]);

  const upcomingGameTiles = useMemo(
    () => gameTiles.filter(g => !isGameStarted(g.commenceTime, nowMs)),
    [gameTiles, isGameStarted, nowMs]
  );

  // If the currently open game tips off while viewing it, close its props immediately
  useEffect(() => {
    if (!selectedGame) return;
    if (isGameStarted(selectedGame.commenceTime, nowMs)) {
      toast({
        title: 'Game has started',
        description: `${selectedGame.awayTeam} @ ${selectedGame.homeTeam} props are now closed.`,
      });
      setSelectedGame(null);
      setLoadedProps([]);
      setExpandedRowKey(null);
    }
  }, [selectedGame, nowMs, isGameStarted, toast]);

  const filteredTiles = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    return upcomingGameTiles.filter(g => {
      if (selectedSport !== 'ALL' && g.sport !== selectedSport) return false;
      if (q) {
        return g.homeTeam.toLowerCase().includes(q) || g.awayTeam.toLowerCase().includes(q);
      }
      return true;
    });
  }, [upcomingGameTiles, selectedSport, teamSearch]);

  const groupedLeagues = useMemo(() => {
    const groups: Array<{ sport: ActivePropSport; games: GameTile[] }> = [];
    const order = selectedSport === 'ALL' ? LEAGUE_ORDER : [selectedSport];
    for (const league of order) {
      const games = filteredTiles.filter(g => g.sport === league);
      if (games.length > 0) {
        groups.push({ sport: league, games });
      }
    }
    return groups;
  }, [filteredTiles, selectedSport]);

  const allGroupedForSwitcher = useMemo(() => {
    const groups: Array<{ sport: ActivePropSport; games: GameTile[] }> = [];
    for (const league of LEAGUE_ORDER) {
      const games = upcomingGameTiles.filter(g => g.sport === league);
      if (games.length > 0) {
        groups.push({ sport: league, games });
      }
    }
    return groups;
  }, [upcomingGameTiles]);

  const loadRostersForGame = useCallback(
    async (game: GameTile) => {
      const ck = `${game.sport}:${normalizeLogoKey(game.awayTeam)}:${normalizeLogoKey(game.homeTeam)}`;
      if (ROSTER_CACHE.has(ck)) {
        setRosterMap(ROSTER_CACHE.get(ck)!);
        return;
      }
      try {
        // Fetch via server-side /api/parlay-trends (zero browser CORS issues, 6h server cache)
        const res = await fetch('/api/parlay-trends', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            games: [{ id: game.id, sport: game.sport, homeTeam: game.homeTeam, awayTeam: game.awayTeam }],
            players: [],
          }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.rosters && typeof data.rosters === 'object' && Object.keys(data.rosters).length > 0) {
          ROSTER_CACHE.set(ck, data.rosters);
          setRosterMap(data.rosters);
        }
      } catch {
        // Non-blocking fallback
      }
    },
    []
  );

  const findMetaForPlayer = useCallback(
    (playerName: string): PlayerMeta | undefined => {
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
    },
    [rosterMap]
  );

  const loadPropsForGame = useCallback(
    async (game: GameTile, forceRefresh = false) => {
      if (isGameStarted(game.commenceTime, Date.now())) {
        toast({
          title: 'Game has started',
          description: `${game.awayTeam} @ ${game.homeTeam} props are now closed.`,
        });
        setSelectedGame(null);
        setLoadedProps([]);
        setExpandedRowKey(null);
        return;
      }

      setSelectedGame(game);
      setPropsLoading(true);
      setPropsError(null);
      setLoadedProps([]);
      setExpandedRowKey(null);
      setPlayerSearch('');
      setActiveMarketFilter('ALL');
      setCollapsedMarkets({});
      setRosterMap({});

      loadRostersForGame(game);

      try {
        // 1. Show main lines from the shared slate cache immediately as a fast preview,
        //    then ALWAYS fetch /api/fetch-game-props to load the per-game snapshot
        //    (`snapshots/props_<gameId>`) containing FULL alternate/milestone ladders.
        let hadPreview = false;
        let previewCount = 0;
        if (!forceRefresh) {
          const allCached = await loadCachedSlateProps();
          const hNorm = normalizeLogoKey(game.homeTeam);
          const aNorm = normalizeLogoKey(game.awayTeam);
          const homeLast = game.homeTeam.toLowerCase().split(' ').pop() || '';
          const awayLast = game.awayTeam.toLowerCase().split(' ').pop() || '';

          const currentNow = Date.now();
          const matched = allCached.filter((p: any) => {
            if (p.commenceTime && isGameStarted(p.commenceTime, currentNow)) return false;
            if (p.sport && p.sport.toUpperCase() !== game.sport) return false;
            if (p.gameId && p.gameId === game.id) return true;
            if (p.matchup && hNorm && aNorm) {
              const mNorm = normalizeLogoKey(p.matchup);
              if (mNorm.includes(hNorm) && mNorm.includes(aNorm)) return true;
              const mLower = String(p.matchup).toLowerCase();
              return Boolean(
                homeLast.length > 2 &&
                  awayLast.length > 2 &&
                  mLower.includes(homeLast) &&
                  mLower.includes(awayLast)
              );
            }
            return false;
          });

          if (matched.length > 0) {
            hadPreview = true;
            previewCount = matched.length;
            setLoadedProps(matched);
            setPropsSource('cache');
            setPropsLoading(false);
          }
        }

        // 2. Fetch per-game snapshot (full main + curated alt ladders, 1 read, 0 Odds API cost)
        const params = new URLSearchParams({
          eventId: game.id,
          sport: game.sport,
          homeTeam: game.homeTeam,
          awayTeam: game.awayTeam,
          force: forceRefresh ? 'true' : 'false',
        });
        const res = await fetch(`/api/fetch-game-props?${params.toString()}`);
        const data = await res.json();

        if (!res.ok) {
          if (!hadPreview) {
            throw new Error(data.error || data.message || 'Failed to load player props');
          }
          return;
        }

        if (data?.started) {
          toast({
            title: 'Game has started',
            description: `${game.awayTeam} @ ${game.homeTeam} props are now closed.`,
          });
          setSelectedGame(null);
          setLoadedProps([]);
          setExpandedRowKey(null);
          return;
        }

        const currentNow = Date.now();
        const props: LoadedProp[] = (Array.isArray(data.props) ? data.props : []).filter(
          (p: any) => !p?.commenceTime || !isGameStarted(p.commenceTime, currentNow)
        );
        if (props.length > 0 && (!hadPreview || data.source === 'game_snapshot' || props.length >= previewCount)) {
          setLoadedProps(props);
          setPropsSource(
            data.source === 'game_snapshot' || data.source === 'cache' ? 'cache' : 'live'
          );
        } else if (!hadPreview) {
          setLoadedProps(props);
          setPropsSource(
            data.source === 'game_snapshot' || data.source === 'cache' ? 'cache' : 'live'
          );
        }
        if (forceRefresh) {
          cachedSlatePropsRef.current = null;
        }

        if (forceRefresh && props.length > 0) {
          toast({ title: 'Props Refreshed', description: `Loaded ${props.length} lines.` });
        }
      } catch (err: any) {
        setPropsError(err.message || 'Could not load player props.');
      } finally {
        setPropsLoading(false);
      }
    },
    [isGameStarted, loadCachedSlateProps, loadRostersForGame, toast]
  );

  /**
   * Build FanDuel-style market sections where EVERY player is 1 row per stat category,
   * containing a horizontal ladder of tiles:
   * - One-sided (Anytime TD / Goal): single milestone tile sorted by highest implied probability.
   * - Two-sided (O/U): main O/U pair FIRST, followed by any alt milestone lines in ascending order.
   */
  const marketSections = useMemo(() => {
    if (!selectedGame || loadedProps.length === 0) return [];

    const byMarket = new Map<string, LoadedProp[]>();
    for (const p of loadedProps) {
      const mKey = normalizeMarketKey(p.marketKey || p.market);
      if (!byMarket.has(mKey)) byMarket.set(mKey, []);
      byMarket.get(mKey)!.push(p);
    }

    const oneSidedText = getOneSidedLabel(selectedGame.sport);
    const priority = getMarketPriority(selectedGame.sport);

    const sections: Array<{
      marketKey: string;
      baseMarketKey: string;
      baseLabel: string;
      isAltSection: boolean;
      meta: ReturnType<typeof getMarketMeta>;
      isOneSided: boolean;
      rows: GroupedPlayerRow[];
    }> = [];

    const sortRows = (rows: GroupedPlayerRow[], isOneSided: boolean) => {
      rows.sort((a, b) => {
        if (isOneSided) {
          if (b.primaryImpliedProb !== a.primaryImpliedProb) return b.primaryImpliedProb - a.primaryImpliedProb;
          return a.playerName.localeCompare(b.playerName);
        }
        if (b.primaryLine !== a.primaryLine) return b.primaryLine - a.primaryLine;
        if (b.primaryImpliedProb !== a.primaryImpliedProb) return b.primaryImpliedProb - a.primaryImpliedProb;
        return a.playerName.localeCompare(b.playerName);
      });
    };

    for (const [baseMarketKey, marketProps] of byMarket.entries()) {
      const meta = getMarketMeta(baseMarketKey);
      const isOneSided = isOneSidedMarket(baseMarketKey);

      const byPlayer = new Map<string, { playerName: string; playerId: string; lines: LoadedProp[] }>();
      for (const p of marketProps) {
        const pKey = normalizePlayerName(p.playerName);
        if (!byPlayer.has(pKey)) {
          byPlayer.set(pKey, { playerName: p.playerName, playerId: p.playerId, lines: [] });
        }
        byPlayer.get(pKey)!.lines.push(p);
      }

      if (isOneSided) {
        // Keep one-sided touchdown/goalscorer markets unified in one section across all sports
        const rows: GroupedPlayerRow[] = [];
        for (const entry of byPlayer.values()) {
          const combinedTdLines = [...entry.lines];
          const tiles: LadderTile[] = [];
          let primaryLine = 0;
          let primaryImpliedProb = 0;

          if (baseMarketKey === 'anytime_td') {
            const steps = selectCleanAltMilestones(combinedTdLines, 'anytime_td');
            if (steps.length === 0) continue;
            primaryLine = steps[0].item.line;
            primaryImpliedProb = americanToImpliedProb(steps[0].item.overOdds);

            steps.forEach(({ item, label, milestoneValue }) => {
              tiles.push({
                id: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${item.line}_${milestoneValue}`,
                label,
                odds: item.overOdds,
                line: item.line,
                side: 'over',
                pickString: milestoneValue === 1 ? 'Anytime (Yes)' : `${milestoneValue}+ TDs`,
                marketId: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${item.line}`,
                isAlt: milestoneValue > 1,
              });
            });
          } else {
            const main = combinedTdLines.sort((a, b) => a.line - b.line)[0];
            if (!main) continue;
            primaryLine = main.line;
            primaryImpliedProb = americanToImpliedProb(main.overOdds);
            tiles.push({
              id: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${main.line}_yes`,
              label: oneSidedText,
              odds: main.overOdds,
              line: main.line,
              side: 'over',
              pickString: 'Anytime (Yes)',
              marketId: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${main.line}`,
              isAlt: false,
            });
          }

          if (tiles.length === 0) continue;
          rows.push({
            playerId: entry.playerId,
            playerName: entry.playerName,
            primaryLine,
            primaryImpliedProb,
            tiles,
          });
        }
        sortRows(rows, true);
        if (rows.length > 0) {
          sections.push({
            marketKey: baseMarketKey,
            baseMarketKey,
            baseLabel: meta.label,
            isAltSection: false,
            meta,
            isOneSided: true,
            rows,
          });
        }
      } else {
        // Two-sided markets (NBA, NFL, EPL, etc.): split strictly into
        // Main O/U section (`points`) and Alternate section (`points_alt`, labeled "Alt Points")
        const mainRows: GroupedPlayerRow[] = [];
        const altRows: GroupedPlayerRow[] = [];

        for (const entry of byPlayer.values()) {
          const mainCandidates = entry.lines.filter(l => !l.isAlt);
          const altCandidates = entry.lines.filter(l => l.isAlt);

          const main =
            mainCandidates.find(m => m.underOdds !== null && m.underOdds !== undefined) ||
            mainCandidates[0];
          if (main) {
            const tiles: LadderTile[] = [
              {
                id: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${main.line}_over`,
                label: `O ${main.line}`,
                odds: main.overOdds,
                line: main.line,
                side: 'over',
                pickString: `Over ${main.line}`,
                marketId: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${main.line}`,
                isAlt: false,
              },
            ];
            if (main.underOdds !== null && main.underOdds !== undefined) {
              tiles.push({
                id: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${main.line}_under`,
                label: `U ${main.line}`,
                odds: main.underOdds,
                line: main.line,
                side: 'under',
                pickString: `Under ${main.line}`,
                marketId: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${main.line}`,
                isAlt: false,
              });
            }
            mainRows.push({
              playerId: entry.playerId,
              playerName: entry.playerName,
              primaryLine: main.line,
              primaryImpliedProb: americanToImpliedProb(main.overOdds),
              tiles,
            });
          }

          if (altCandidates.length > 0) {
            const cleanedAlts = selectCleanAltMilestones(
              altCandidates,
              baseMarketKey,
              selectedGame.sport
            );
            if (cleanedAlts.length > 0) {
              const altTiles: LadderTile[] = cleanedAlts.map(({ item, label }) => ({
                id: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${item.line}_alt`,
                label,
                odds: item.overOdds,
                line: item.line,
                side: 'over',
                pickString: label.includes('+') ? label : `Over ${item.line}`,
                marketId: `${selectedGame.id}_${entry.playerId}_${baseMarketKey}_${item.line}`,
                isAlt: true,
              }));
              altRows.push({
                playerId: entry.playerId,
                playerName: entry.playerName,
                primaryLine: cleanedAlts[0].item.line,
                primaryImpliedProb: americanToImpliedProb(cleanedAlts[0].item.overOdds),
                tiles: altTiles,
              });
            }
          }
        }

        if (mainRows.length > 0) {
          sortRows(mainRows, false);
          sections.push({
            marketKey: baseMarketKey,
            baseMarketKey,
            baseLabel: meta.label,
            isAltSection: false,
            meta,
            isOneSided: false,
            rows: mainRows,
          });
        }
        if (altRows.length > 0) {
          sortRows(altRows, false);
          sections.push({
            marketKey: `${baseMarketKey}_alt`,
            baseMarketKey,
            baseLabel: meta.label,
            isAltSection: true,
            meta: { ...meta, label: `Alt ${meta.label}` },
            isOneSided: false,
            rows: altRows,
          });
        }
      }
    }

    sections.sort((a, b) => {
      // Main market sections always come before Alt sections
      if (a.isAltSection !== b.isAltSection) return a.isAltSection ? 1 : -1;
      const ia = priority.indexOf(a.baseMarketKey);
      const ib = priority.indexOf(b.baseMarketKey);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return a.meta.label.localeCompare(b.meta.label);
    });

    return sections;
  }, [loadedProps, selectedGame]);

  const visibleSections = useMemo(() => {
    const q = playerSearch.trim().toLowerCase();
    return marketSections
      .filter(s => activeMarketFilter === 'ALL' || s.marketKey === activeMarketFilter)
      .map(s => ({
        ...s,
        rows: q ? s.rows.filter(r => r.playerName.toLowerCase().includes(q)) : s.rows,
      }))
      .filter(s => s.rows.length > 0);
  }, [marketSections, activeMarketFilter, playerSearch]);

  const isTileSelected = (tile: LadderTile): boolean => {
    const found = picks.find(p => p.marketId === tile.marketId);
    if (!found) return false;
    if (tile.side === 'under') return found.pick.includes('Under');
    return !found.pick.includes('Under');
  };

  const handleTileClick = (row: GroupedPlayerRow, marketLabel: string, tile: LadderTile) => {
    if (!selectedGame) return;
    if (isGameStarted(selectedGame.commenceTime, Date.now())) {
      toast({
        title: 'Game has started',
        description: `${selectedGame.awayTeam} @ ${selectedGame.homeTeam} props are now closed.`,
      });
      setSelectedGame(null);
      setLoadedProps([]);
      setExpandedRowKey(null);
      return;
    }
    addPick({
      game: {
        id: selectedGame.id,
        oddsApiId: selectedGame.id,
        sport: selectedGame.sport,
        startTime: selectedGame.commenceTime,
        homeTeam: { id: '', name: selectedGame.homeTeam, logo: getTeamLogo(selectedGame.homeTeam, selectedGame.sport, findTeamLogo(selectedGame.homeTeam, logoIndex)), players: [] },
        awayTeam: { id: '', name: selectedGame.awayTeam, logo: getTeamLogo(selectedGame.awayTeam, selectedGame.sport, findTeamLogo(selectedGame.awayTeam, logoIndex)), players: [] },
      },
      pick: `${row.playerName} ${marketLabel} - ${tile.pickString}`,
      odds: tile.odds,
      betType: 'player_prop',
      marketId: tile.marketId,
      playerId: row.playerId,
      market: marketLabel,
      line: tile.line,
    });
  };

  const toggleSection = (marketKey: string) => {
    setCollapsedMarkets(prev => ({ ...prev, [marketKey]: !prev[marketKey] }));
  };

  // ───────────────────────────────────────────────────────────────────────────
  // GAME DETAIL VIEW — single compact header row + FanDuel horizontal ladder
  // ───────────────────────────────────────────────────────────────────────────
  if (selectedGame) {
    return (
      <div className="container mx-auto p-4 md:p-6 max-w-6xl space-y-5">
        {/* Single Compact Header Row */}
        <header className="flex items-center justify-between gap-2 sm:gap-3 pb-4 border-b border-slate-800/80">
          <button
            type="button"
            onClick={() => {
              setSelectedGame(null);
              setLoadedProps([]);
              setExpandedRowKey(null);
            }}
            className="text-sm font-medium text-slate-400 hover:text-white inline-flex items-center gap-1.5 transition-colors shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">All Games</span>
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-lg hover:bg-slate-900/90 border border-transparent hover:border-slate-800 transition-colors min-w-0 max-w-full"
              >
                <TeamLogoImg src={getTeamLogo(selectedGame.awayTeam, selectedGame.sport, findTeamLogo(selectedGame.awayTeam, logoIndex))} name={selectedGame.awayTeam} size="sm" />
                <span className="text-xs sm:text-base font-semibold text-white truncate">
                  {selectedGame.awayTeam}
                  <span className="text-slate-500 font-normal mx-1.5">@</span>
                  {selectedGame.homeTeam}
                </span>
                <TeamLogoImg src={getTeamLogo(selectedGame.homeTeam, selectedGame.sport, findTeamLogo(selectedGame.homeTeam, logoIndex))} name={selectedGame.homeTeam} size="sm" />
                <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="center"
              className="w-80 max-h-[65vh] overflow-y-auto bg-[#0f131f] border-slate-800 text-slate-200"
            >
              {allGroupedForSwitcher.map((group, gi) => (
                <DropdownMenuGroup key={group.sport}>
                  {gi > 0 && <DropdownMenuSeparator className="bg-slate-800/80" />}
                  <DropdownMenuLabel className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider px-3 py-1.5">
                    {group.sport} ({group.games.length})
                  </DropdownMenuLabel>
                  {group.games.map(g => {
                    const isCurrent = g.id === selectedGame.id;
                    return (
                      <DropdownMenuItem
                        key={g.id}
                        onClick={() => loadPropsForGame(g, false)}
                        className="flex items-center justify-between gap-2 px-3 py-2 cursor-pointer focus:bg-slate-800/70"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <TeamLogoImg src={getTeamLogo(g.awayTeam, g.sport, findTeamLogo(g.awayTeam, logoIndex))} name={g.awayTeam} size="xs" />
                          <span className={`text-xs truncate ${isCurrent ? 'text-white font-semibold' : 'text-slate-300'}`}>
                            {g.awayTeam} @ {g.homeTeam}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[10px] text-slate-500 tabular-nums">
                            {formatCompactDateTime(g.commenceTime)}
                          </span>
                          {isCurrent && <Check className="w-3.5 h-3.5 text-indigo-400" />}
                        </div>
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuGroup>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/parlay-builder"
              className="hidden md:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-800 bg-[#0f121b] hover:bg-slate-900 hover:border-indigo-500/60 text-xs font-medium text-slate-300 hover:text-white transition-colors shrink-0"
            >
              <Layers className="w-3.5 h-3.5 text-indigo-400" />
              <span>Parlay Builder</span>
            </Link>
            <Button
              variant="outline"
              size="sm"
              disabled={propsLoading}
              onClick={() => loadPropsForGame(selectedGame, true)}
              className="border-slate-800 bg-transparent hover:bg-slate-900 text-slate-300 hover:text-white text-xs font-medium h-8 px-2.5 sm:px-3 shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 sm:mr-1.5 ${propsLoading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh Lines</span>
            </Button>
          </div>
        </header>

        {/* Body */}
        {propsLoading ? (
          <div className="py-20 flex flex-col items-center justify-center gap-3 text-slate-400">
            <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
            <p className="text-xs">Loading player props...</p>
          </div>
        ) : propsError ? (
          <div className="bg-red-500/10 border border-red-500/20 p-4 rounded-xl flex items-center gap-3 text-red-400">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <p className="text-sm">{propsError}</p>
          </div>
        ) : marketSections.length === 0 ? (
          <div className="py-16 text-center space-y-1.5">
            <p className="text-sm font-medium text-slate-300">No player props posted yet for this game.</p>
            <p className="text-xs text-slate-500">Sportsbooks typically post lines closer to start time.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Clean Market Filter Tabs + Search Player */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
              <div className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden min-w-0">
                <button
                  type="button"
                  onClick={() => setActiveMarketFilter('ALL')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap border transition-colors shrink-0 ${
                    activeMarketFilter === 'ALL'
                      ? 'bg-indigo-600 text-white border-indigo-500'
                      : 'bg-transparent text-slate-400 border-slate-800 hover:text-slate-200 hover:border-slate-700'
                  }`}
                >
                  All
                </button>
                {marketSections.map((s, idx) => {
                  const active = activeMarketFilter === s.marketKey;
                  const showAltDivider = s.isAltSection && idx > 0 && !marketSections[idx - 1].isAltSection;
                  const shortLabel = s.meta.label
                    .replace('3-Pointers', '3PT')
                    .replace('Passing Yards', 'Pass Yds')
                    .replace('Rushing Yards', 'Rush Yds')
                    .replace('Receiving Yards', 'Rec Yds')
                    .replace('Shots on Target', 'SOT')
                    .replace('Anytime Goal Scorer', 'Goal Scorer');
                  return (
                    <div key={s.marketKey} className="inline-flex items-center gap-1 shrink-0">
                      {showAltDivider && (
                        <div className="h-4 w-px bg-white/15 mx-0.5 shrink-0" aria-hidden="true" />
                      )}
                      <button
                        type="button"
                        onClick={() => setActiveMarketFilter(s.marketKey)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap border transition-colors inline-flex items-center gap-1 shrink-0 ${
                          active
                            ? 'bg-indigo-600 text-white border-indigo-500'
                            : s.isAltSection
                              ? 'bg-white/[0.02] text-slate-400 border-slate-800/80 hover:text-slate-200 hover:border-slate-700'
                              : 'bg-transparent text-slate-400 border-slate-800 hover:text-slate-200 hover:border-slate-700'
                        }`}
                      >
                        <span>{shortLabel}</span>
                        <span className={`text-[10px] font-mono tabular-nums ${active ? 'text-indigo-200' : 'text-slate-600'}`}>
                          {s.rows.length}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="relative w-full lg:w-44 shrink-0">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <Input
                  value={playerSearch}
                  onChange={e => setPlayerSearch(e.target.value)}
                  placeholder="Search player..."
                  className="pl-8 pr-7 h-7 bg-[#0f121b] border-slate-800 text-[11px] rounded-md placeholder:text-slate-500"
                />
                {playerSearch && (
                  <button
                    type="button"
                    onClick={() => setPlayerSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Collapsible FanDuel-Style Category Sections */}
            <div className="space-y-4">
              {visibleSections.map(section => {
                const isCollapsed = Boolean(collapsedMarkets[section.marketKey]);

                return (
                  <div
                    key={section.marketKey}
                    className="rounded-xl border border-slate-800/90 bg-[#0f121b] overflow-hidden"
                  >
                    {/* Section Header */}
                    <button
                      type="button"
                      onClick={() => toggleSection(section.marketKey)}
                      className="w-full px-4 sm:px-5 py-3 flex items-center justify-between gap-2 bg-[#121622] hover:bg-[#161b2a] border-b border-slate-800/80 transition-colors"
                    >
                      <div className="flex items-baseline gap-2">
                        <h3 className="text-sm font-semibold text-white tracking-tight">
                          {section.meta.label}
                        </h3>
                        <span className="text-xs text-slate-500 tabular-nums">
                          ({section.rows.length})
                        </span>
                      </div>
                      <ChevronDown
                        className={`w-4 h-4 text-slate-400 transition-transform duration-150 ${
                          isCollapsed ? '-rotate-90' : ''
                        }`}
                      />
                    </button>

                    {/* Player Ladder Rows */}
                    {!isCollapsed && (
                      <div className="divide-y divide-slate-800/70">
                        {section.rows.map(row => {
                          const meta = findMetaForPlayer(row.playerName);
                          const rowKey = `${section.marketKey}_${row.playerId}`;
                          const isExpanded = expandedRowKey === rowKey;
                          const subParts = [meta?.position, meta?.teamAbbr].filter(Boolean);
                          const metaSub = subParts.join(' • ');

                          return (
                            <div key={rowKey}>
                              <div className="flex flex-col sm:flex-row sm:items-center gap-3 px-4 sm:px-5 py-3 hover:bg-slate-900/30 transition-colors">
                                {/* Left: Jersey SVG + Overlapping Mini Logo + Player Name + Trend Toggle */}
                                <button
                                  type="button"
                                  onClick={() => setExpandedRowKey(isExpanded ? null : rowKey)}
                                  className="flex items-center gap-3 min-w-0 sm:w-56 md:w-64 shrink-0 text-left group"
                                >
                                  <JerseyBadge meta={meta} />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-sm font-semibold text-slate-100 group-hover:text-white truncate leading-tight">
                                        {row.playerName}
                                      </span>
                                      <BarChart3
                                        className={`w-3.5 h-3.5 shrink-0 transition-colors ${
                                          isExpanded
                                            ? 'text-indigo-400'
                                            : 'text-slate-600 group-hover:text-indigo-400'
                                        }`}
                                      />
                                    </div>
                                    {metaSub && (
                                      <div className="text-[11px] text-slate-500 mt-0.5 leading-tight truncate">
                                        {metaSub}
                                      </div>
                                    )}
                                  </div>
                                </button>

                                {/* Right: Odds Tiles */}
                                <HorizontalOddsStrip>
                                  {row.tiles.map(tile => {
                                    const selected = isTileSelected(tile);
                                    return (
                                      <button
                                        key={tile.id}
                                        type="button"
                                        onClick={() => handleTileClick(row, section.baseLabel, tile)}
                                        className={`shrink-0 w-[92px] h-[62px] rounded-lg border flex flex-col items-center justify-center px-2 py-1.5 transition-all ${
                                          selected
                                            ? 'bg-indigo-600/20 border-indigo-500 text-white'
                                            : 'bg-[#141824] border-slate-700/60 hover:border-indigo-500/80 hover:bg-indigo-500/10'
                                        }`}
                                      >
                                        <span className="text-[12px] font-semibold text-white leading-tight tabular-nums whitespace-nowrap">
                                          {tile.label}
                                        </span>
                                        <span
                                          className={`text-[12px] font-semibold font-mono tabular-nums mt-1 leading-tight ${
                                            selected ? 'text-indigo-200' : 'text-indigo-400'
                                          }`}
                                        >
                                          {formatOdds(tile.odds)}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </HorizontalOddsStrip>
                              </div>

                              {/* Recessed L5/L10 Trend Graph directly below the row */}
                              {isExpanded && (
                                <PlayerTrendPanel
                                  athleteId={meta?.athleteId}
                                  playerName={row.playerName}
                                  matchup={`${selectedGame.awayTeam} @ ${selectedGame.homeTeam}`}
                                  sport={selectedGame.sport}
                                  marketKey={section.baseMarketKey}
                                  line={row.primaryLine}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {propsSource === 'cache' && (
              <p className="text-[11px] text-slate-600 text-right">
                Serving cached lines • click Refresh to pull latest
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // GAME PICKER VIEW — clean header + grouped 4-column league grids
  // ───────────────────────────────────────────────────────────────────────────
  return (
    <div className="container mx-auto p-4 md:p-8 max-w-7xl space-y-6">
      <header className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-3xl font-bold tracking-tight text-white">
            Player Props
          </h1>
          <Link
            href="/parlay-builder"
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-800 bg-[#0f121b] hover:bg-slate-900 hover:border-indigo-500/60 text-xs font-medium text-slate-300 hover:text-white transition-colors shrink-0"
          >
            <Layers className="w-3.5 h-3.5 text-indigo-400" />
            <span>Parlay Builder</span>
          </Link>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
          <Tabs
            value={selectedSport}
            onValueChange={v => {
              setSelectedSport(v as 'ALL' | ActivePropSport);
            }}
          >
            <TabsList className="bg-slate-900/80 p-1 border border-slate-800 rounded-lg h-auto">
              {(['ALL', 'NBA', 'NFL', 'EPL'] as const).map(tab => (
                <TabsTrigger
                  key={tab}
                  value={tab}
                  className="text-xs font-semibold px-3.5 py-1.5 rounded-md text-slate-400 data-[state=active]:bg-indigo-600 data-[state=active]:text-white transition-colors"
                >
                  {tab === 'ALL' ? 'All' : tab}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={teamSearch}
              onChange={e => setTeamSearch(e.target.value)}
              placeholder="Search team..."
              className="pl-9 pr-8 h-9 bg-slate-900/60 border-slate-800 text-sm rounded-lg placeholder:text-slate-500 focus-visible:ring-indigo-500/50"
            />
            {teamSearch && (
              <button
                type="button"
                onClick={() => setTeamSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </header>

      {gamesLoading ? (
        <div className="flex items-center justify-center py-16 gap-2 text-slate-400 text-sm">
          <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
          <span>Loading upcoming games...</span>
        </div>
      ) : groupedLeagues.length === 0 ? (
        <div className="bg-slate-900/30 border border-slate-800 rounded-xl p-12 text-center text-slate-400 text-sm">
          No upcoming {selectedSport === 'ALL' ? 'EPL, NFL, or NBA' : selectedSport} games within the next 2 days.
        </div>
      ) : (
        <div className="space-y-8">
          {groupedLeagues.map(({ sport, games }) => (
            <section key={sport} className="space-y-3">
              <div className="flex items-baseline gap-2">
                <h2 className="text-sm font-semibold text-slate-200 tracking-wide">
                  {sport}
                </h2>
                <span className="text-xs text-slate-500 tabular-nums">
                  ({games.length})
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {games.map(tile => {
                  const awayLogo = getTeamLogo(tile.awayTeam, tile.sport, findTeamLogo(tile.awayTeam, logoIndex));
                  const homeLogo = getTeamLogo(tile.homeTeam, tile.sport, findTeamLogo(tile.homeTeam, logoIndex));
                  const { time, dayLabel } = formatStartTime(tile.commenceTime);

                  return (
                    <button
                      key={tile.id}
                      type="button"
                      onClick={() => loadPropsForGame(tile, false)}
                      className="group w-full text-left rounded-xl border border-slate-800/90 bg-slate-900/40 hover:bg-slate-900/80 hover:border-slate-600 px-4 py-3.5 transition-all flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-2.5 flex-1">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <TeamLogoImg src={awayLogo} name={tile.awayTeam} />
                          <span className="text-sm font-medium text-slate-100 truncate group-hover:text-white transition-colors">
                            {tile.awayTeam}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5 min-w-0">
                          <TeamLogoImg src={homeLogo} name={tile.homeTeam} />
                          <span className="text-sm font-medium text-slate-200 truncate group-hover:text-white transition-colors">
                            {tile.homeTeam}
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0 pl-2 border-l border-slate-800/70 min-w-[68px]">
                        {dayLabel && (
                          <div className="text-[11px] font-medium text-slate-500 leading-tight mb-0.5">
                            {dayLabel}
                          </div>
                        )}
                        <div className="text-xs font-medium text-slate-400 tabular-nums whitespace-nowrap">
                          {time}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
