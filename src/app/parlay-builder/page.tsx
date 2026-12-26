'use client';

import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
  Loader2,
  AlertCircle,
  Lock,
  Unlock,
  ArrowLeftRight,
  RefreshCw,
  ChevronDown,
  Check,
  Plus,
  Info,
  ArrowLeft,
  Search,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { useBetSlip } from '@/context/BetSlipContext';
import { useOddsFormat } from '@/context/OddsFormatContext';
import { useRetroLogos } from '@/context/RetroLogosContext';
import { useToast } from '@/hooks/use-toast';
import { useProAccess } from '@/hooks/use-pro-access';
import { ProUpgradeModal } from '@/components/dashboard/ProUpgradeModal';
import { fetchAllTeamLogos } from '@/lib/espn';
import { nbaTeamNameToAbbreviation } from '@/lib/nba-data';
import { nflTeamNameToAbbreviation } from '@/lib/nfl-data';
import { normalizeTeamName } from '@/lib/team-names';
import {
  type ActivePropSport,
  normalizePlayerName,
  normalizeMarketKey,
} from '@/lib/prop-utils';
import {
  type GameTile,
  type LoadedProp,
  type PlayerMeta,
  LEAGUE_ORDER,
  GAMELOG_CACHE,
  normalizeLogoKey,
  findTeamLogo,
  lookupPlayerMeta,
  getTeamCityName,
  didStatHit,
  getTrendStatValue,
} from '@/lib/prop-shared';
import { JerseyBadge, PlayerTrendPanel, TeamLogoImg } from '@/components/props/PropRowPrimitives';
import {
  type HitRateFilter,
  type CustomHitRate,
  type PropTypeFilter,
  type CandidateSortMode,
  type ParlayCandidate,
  type ParlayMatchResult,
  type ParlayFallbackAction,
  TARGET_MULTIPLIER_PRESETS,
  LEG_COUNT_OPTIONS,
  HIT_RATE_OPTIONS,
  CANDIDATE_SORT_OPTIONS,
  buildCandidatePool,
  getCustomHitStats,
  getQualifyingCandidates,
  matchTrendParlay,
  swapSingleLeg,
} from '@/lib/parlay-builder';
import { EV_THRESHOLD_GOOD, formatEvTooltip } from '@/lib/propValue';

const PARLAY_SNAPSHOT_KEY = 'statloq_parlay_builder_snapshot_v6';
const PARLAY_SNAPSHOT_TTL_MS = 5 * 60 * 1000; // 5 minutes (matches server snapshot TTL so fresh syncs appear automatically)

const BEGINNER_HIT_RATE_OPTIONS: Array<{ value: HitRateFilter; label: string }> = [
  { value: '5/5', label: '5 of last 5' },
  { value: '4/5+', label: 'At least 4 of last 5' },
  { value: '8/10+', label: 'At least 8 of last 10' },
];

const BEGINNER_BET_STYLE_OPTIONS: Array<{
  value: PropTypeFilter;
  label: string;
  description: string;
}> = [
  {
    value: 'all',
    label: 'All',
    description: 'Uses both standard over-under lines and adjusted milestone lines.',
  },
  {
    value: 'main',
    label: 'Over-Under',
    description: 'Standard sportsbook lines where a player goes over or under a number.',
  },
  {
    value: 'alt',
    label: 'Alternate lines',
    description: 'Custom milestone lines (like 20+ yards) for easier or harder targets.',
  },
];

function formatMarketNoun(marketKey: string): string {
  const mk = normalizeMarketKey(marketKey).replace(/_alternate$/, '');
  switch (mk) {
    case 'pass_yds': return 'passing yards';
    case 'rush_yds': return 'rushing yards';
    case 'reception_yds': return 'receiving yards';
    case 'receptions': return 'receptions';
    case 'pass_tds': return 'passing touchdowns';
    case 'anytime_td': return 'touchdowns';
    case 'goal_scorer_anytime': return 'goals';
    case 'shots_on_target': return 'shots on target';
    case 'shots': return 'shots';
    case 'points': return 'points';
    case 'rebounds': return 'rebounds';
    case 'assists': return 'assists';
    case 'threes': return '3-pointers';
    case 'points_rebounds_assists': return 'points, rebounds, and assists';
    default: return mk.replace(/_/g, ' ');
  }
}

function formatPickSentence(leg: ParlayCandidate): string {
  const mk = normalizeMarketKey(leg.marketKey).replace(/_alternate$/, '');
  if (mk === 'anytime_td') {
    const n = Math.ceil(leg.line);
    return n <= 1
      ? `${leg.playerName}: Score a touchdown anytime`
      : `${leg.playerName}: Score ${n} or more touchdowns`;
  }
  if (mk === 'goal_scorer_anytime') {
    return `${leg.playerName}: Score a goal anytime`;
  }
  const noun = formatMarketNoun(mk);
  if (leg.isAlt) {
    const n = Number.isInteger(leg.line) ? leg.line : Math.floor(leg.line) + 1;
    return `${leg.playerName}: ${n} or more ${noun}`;
  }
  const direction = leg.side === 'under' ? 'Under' : 'Over';
  return `${leg.playerName}: ${direction} ${leg.line} ${noun}`;
}

function formatPlainHitRate(leg: ParlayCandidate, hitRateFilter: HitRateFilter): string {
  if (hitRateFilter === '8/10+') {
    return `Did this in ${leg.l10Hits} of the last ${leg.l10Total} games`;
  }
  return `Did this in ${leg.l5Hits} of the last ${leg.l5Total} games`;
}

const ACTIVE_SPORT_TO_KEY: Record<ActivePropSport, string> = {
  NBA: 'basketball_nba',
  NFL: 'americanfootball_nfl',
  EPL: 'soccer_epl',
};

interface ParlayBuilderSnapshot {
  version: 1;
  loadedAt: number;
  games: GameTile[];
  props: LoadedProp[];
  rosters: Record<string, PlayerMeta>;
  logs: Record<string, any[]>;
  attemptedKeys: string[];
}

function readParlaySnapshot(): ParlayBuilderSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PARLAY_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ParlayBuilderSnapshot>;
    if (
      parsed?.version !== 1 ||
      typeof parsed.loadedAt !== 'number' ||
      Date.now() - parsed.loadedAt > PARLAY_SNAPSHOT_TTL_MS ||
      !Array.isArray(parsed.games) ||
      !Array.isArray(parsed.props)
    ) {
      return null;
    }
    return {
      version: 1,
      loadedAt: parsed.loadedAt,
      games: parsed.games,
      props: parsed.props,
      rosters: parsed.rosters && typeof parsed.rosters === 'object' ? parsed.rosters : {},
      logs: parsed.logs && typeof parsed.logs === 'object' ? parsed.logs : {},
      attemptedKeys: Array.isArray(parsed.attemptedKeys) ? parsed.attemptedKeys : [],
    };
  } catch {
    return null;
  }
}

function writeParlaySnapshot(snapshot: ParlayBuilderSnapshot): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PARLAY_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function formatCacheAge(loadedAt: number | null): string {
  if (!loadedAt) return '';
  const mins = Math.max(0, Math.floor((Date.now() - loadedAt) / 60_000));
  if (mins < 1) return 'Updated just now';
  if (mins === 1) return 'Updated 1m ago';
  return `Updated ${mins}m ago`;
}

function normalizeTeamMatch(name: string): string {
  return normalizeTeamName(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchupMatchesGame(matchup: string, homeTeam: string, awayTeam: string): boolean {
  if (!matchup) return false;
  const hNorm = normalizeTeamMatch(homeTeam);
  const aNorm = normalizeTeamMatch(awayTeam);
  if (hNorm && aNorm) {
    const parts = matchup.split(/\s+(?:@|vs\.?)\s+/i);
    if (parts.length === 2) {
      const p1 = normalizeTeamMatch(parts[0]);
      const p2 = normalizeTeamMatch(parts[1]);
      if ((p1 === aNorm && p2 === hNorm) || (p1 === hNorm && p2 === aNorm)) return true;
    }
    const mNorm = (matchup || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (mNorm.includes(hNorm) && mNorm.includes(aNorm)) return true;
  }
  const homeLast = homeTeam.toLowerCase().split(' ').pop() || '';
  const awayLast = awayTeam.toLowerCase().split(' ').pop() || '';
  const mLower = matchup.toLowerCase();
  return Boolean(
    homeLast.length > 2 && awayLast.length > 2 && mLower.includes(homeLast) && mLower.includes(awayLast)
  );
}

function dedupeGameTiles(tiles: GameTile[]): GameTile[] {
  const seen = new Set<string>();
  const out: GameTile[] = [];
  for (const g of tiles) {
    const dayKey = (g.commenceTime || '').slice(0, 10);
    const dedupeKey = `${g.sport}_${normalizeTeamMatch(g.awayTeam)}_${normalizeTeamMatch(g.homeTeam)}_${dayKey}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(g);
  }
  return out;
}

function formatCompactHitPill(
  leg: ParlayCandidate,
  filter: HitRateFilter,
  customHitRate: CustomHitRate
): string {
  if (filter === 'custom') {
    const { hits, total } = getCustomHitStats(leg, customHitRate.windowGames);
    return `${hits}/${total} L${total}`;
  }
  if (filter === '8/10+' || filter === '9/10+') {
    return `${leg.l10Hits}/${leg.l10Total} L${leg.l10Total}`;
  }
  return `${leg.l5Hits}/${leg.l5Total} L${leg.l5Total}`;
}

function formatCompactTeamLabel(teamName: string, sport: string): string {
  if (!teamName) return '';
  if (sport === 'NBA') {
    const abbr = nbaTeamNameToAbbreviation[teamName];
    if (abbr) return abbr;
  }
  if (sport === 'NFL') {
    const abbr = nflTeamNameToAbbreviation[teamName];
    if (abbr) return abbr;
  }
  return getTeamCityName(teamName);
}

function formatShortMatchup(leg: ParlayCandidate): string {
  return `${formatCompactTeamLabel(leg.awayTeam, leg.sport)} @ ${formatCompactTeamLabel(leg.homeTeam, leg.sport)}`;
}

function MiniStatBar({
  games,
  marketKey,
  line,
  side,
  isAlt,
  count = 5,
}: {
  games: any[];
  marketKey: string;
  line: number;
  side: 'over' | 'under';
  isAlt: boolean;
  count?: number;
}) {
  const slice = (games || []).slice(-count);
  if (slice.length === 0) return null;
  const values = slice.map(g => getTrendStatValue(g, marketKey));
  const maxVal = Math.max(...values, line, 1);

  return (
    <span className="inline-flex items-end gap-[2px] h-3.5 shrink-0" aria-hidden="true">
      {values.map((val, i) => {
        const hit = didStatHit(val, line, side, isAlt);
        const push = !isAlt && val === line;
        const pct = val <= 0 ? 18 : Math.max(26, Math.min(100, Math.round((val / maxVal) * 100)));
        return (
          <span
            key={i}
            style={{ height: `${pct}%` }}
            className={`w-[3px] rounded-[1px] ${
              hit ? 'bg-emerald-400' : push ? 'bg-slate-400' : 'bg-rose-400'
            }`}
          />
        );
      })}
    </span>
  );
}

function getHitRatePillText(leg: ParlayCandidate, filter: HitRateFilter): string {
  if (filter === '8/10+') {
    return `Hit ${leg.l10Hits} of last ${leg.l10Total}`;
  }
  return `Hit ${leg.l5Hits} of last ${leg.l5Total}`;
}

export default function ParlayBuilderPage() {
  const { toast } = useToast();
  const { picks: betSlipPicks, addPick, addPicks } = useBetSlip();
  const { formatOdds } = useOddsFormat();
  const { getTeamLogo } = useRetroLogos();
  const { isPro } = useProAccess();
  const [upgradeOpen, setUpgradeOpen] = useState(false);

  // Controls state
  const [targetMultiplier, setTargetMultiplier] = useState<number>(2);
  const [customInput, setCustomInput] = useState<string>('');
  const [legCount, setLegCount] = useState<number>(3);
  const [customLegInput, setCustomLegInput] = useState<string>('');
  const [hitRateFilter, setHitRateFilter] = useState<HitRateFilter>('5/5');
  const [customMinHits, setCustomMinHits] = useState<number>(7);
  const [customWindowGames, setCustomWindowGames] = useState<number>(10);
  const [selectedGames, setSelectedGames] = useState<string[]>([]);
  const [selectedTeam, setSelectedTeam] = useState<string>('all');
  const [propTypeFilter, setPropTypeFilter] = useState<PropTypeFilter>('all');
  const [allowSameGame, setAllowSameGame] = useState<boolean>(false);
  const [requireUniquePlayers, setRequireUniquePlayers] = useState<boolean>(true);
  const [moreOptionsOpen, setMoreOptionsOpen] = useState<boolean>(false);
  const [showQualifyingPool, setShowQualifyingPool] = useState<boolean>(false);
  const [poolSort, setPoolSort] = useState<CandidateSortMode>('ev');
  const [gamesOpen, setGamesOpen] = useState(false);

  // Interactive Replace Pick drawer state
  const [replaceLegIdx, setReplaceLegIdx] = useState<number | null>(null);
  const [replaceSearch, setReplaceSearch] = useState<string>('');
  const [replaceSort, setReplaceSort] = useState<CandidateSortMode>('hit_rate');

  const customHitRate = useMemo<CustomHitRate>(
    () => ({
      minHits: Math.max(0, Math.min(customWindowGames, customMinHits)),
      windowGames: Math.max(1, Math.min(15, customWindowGames)),
    }),
    [customMinHits, customWindowGames]
  );

  // Clear any legacy saved parlay builder snapshots / stat filters on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (!k) continue;
        if (
          k.startsWith('statloq_parlay_builder_snapshot_v') && k !== PARLAY_SNAPSHOT_KEY
        ) {
          keysToRemove.push(k);
        }
        if (/parlay.*(market|stat).*filter/i.test(k)) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) window.localStorage.removeItem(k);
    } catch {
      // Ignore storage access errors
    }
  }, []);

  // Data loading state
  const [logoIndex, setLogoIndex] = useState<Map<string, string>>(new Map());
  const [rosterMap, setRosterMap] = useState<Record<string, PlayerMeta>>({});
  const [gamelogVersion, setGamelogVersion] = useState(0);
  const [trendsLoading, setTrendsLoading] = useState(false);
  const [trendsProgress, setTrendsProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [extraPropsByGame, setExtraPropsByGame] = useState<Map<string, LoadedProp[]>>(() => new Map());
  const [altSnapshotsLoading, setAltSnapshotsLoading] = useState(false);
  const [fetchingGameProps, setFetchingGameProps] = useState(false);

  // Generated slip state
  const [currentLegs, setCurrentLegs] = useState<ParlayCandidate[]>([]);
  const [lockedIds, setLockedIds] = useState<Set<string>>(() => new Set());
  const [expandedLegId, setExpandedLegId] = useState<string | null>(null);
  const [matchResult, setMatchResult] = useState<ParlayMatchResult | null>(null);
  const swapHistoryRef = useRef<Map<number, Set<string>>>(new Map());
  const autoGeneratedRef = useRef(false);
  const userTouchedControlsRef = useRef(false);
  const attemptedTrendKeysRef = useRef<Set<string>>(new Set());

  // Load team logos once (cached in-memory inside espn.ts)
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

  // Loaded snapshot state (persisted in localStorage so reloads & filter changes make ZERO API calls)
  const [gameTiles, setGameTiles] = useState<GameTile[]>([]);
  const [gamesLoading, setGamesLoading] = useState<boolean>(true);
  const [rawCachedProps, setRawCachedProps] = useState<LoadedProp[] | null>(null);
  const [cachedPropsLoading, setCachedPropsLoading] = useState<boolean>(true);
  const [propsLoadError, setPropsLoadError] = useState<string | null>(null);
  const [snapshotLoadedAt, setSnapshotLoadedAt] = useState<number | null>(null);
  const [refreshingAll, setRefreshingAll] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const logsSnapshotRef = useRef<Record<string, any[]>>({});
  const rostersSnapshotRef = useRef<Record<string, PlayerMeta>>({});

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const isGameStarted = useCallback((commenceTime?: string | null, refNowMs?: number) => {
    if (!commenceTime) return false;
    const ms = new Date(commenceTime).getTime();
    return !Number.isFinite(ms) || ms <= (refNowMs ?? Date.now());
  }, []);

  const persistSnapshot = useCallback(
    (games: GameTile[], props: LoadedProp[], loadedAt: number) => {
      writeParlaySnapshot({
        version: 1,
        loadedAt,
        games,
        props,
        rosters: rostersSnapshotRef.current,
        logs: logsSnapshotRef.current,
        attemptedKeys: Array.from(attemptedTrendKeysRef.current),
      });
    },
    []
  );

  const enrichGamesWithAltSnapshots = useCallback((games: GameTile[], props: LoadedProp[]) => {
    // Match each dashboard game to its actual player_props gameId (by ID OR team-name fallback),
    // because some dashboard games may carry a legacy oddsApiId while props carry a PropLine ID.
    const targets: Array<{ tile: GameTile; propEventId: string }> = [];
    for (const g of games) {
      const matchedProp = props.find(p => {
        if (p.gameId && p.gameId === g.id) return true;
        if (p.sport && p.sport.toUpperCase() !== g.sport) return false;
        return Boolean(p.matchup && matchupMatchesGame(p.matchup, g.homeTeam, g.awayTeam));
      });
      if (matchedProp) {
        targets.push({ tile: g, propEventId: matchedProp.gameId || g.id });
      }
    }
    const activeToEnrich = targets.slice(0, 24);
    if (activeToEnrich.length === 0) {
      setAltSnapshotsLoading(false);
      return;
    }

    setAltSnapshotsLoading(true);
    Promise.allSettled(
      activeToEnrich.map(async ({ tile: g, propEventId }) => {
        const params = new URLSearchParams({
          eventId: propEventId,
          sport: g.sport,
          homeTeam: g.homeTeam,
          awayTeam: g.awayTeam,
          force: 'false',
        });
        const r = await fetch(`/api/fetch-game-props?${params.toString()}`);
        if (!r.ok) return null;
        const j = await r.json();
        if (j?.source === 'game_snapshot' && Array.isArray(j.props) && j.props.length > 0) {
          return {
            gameId: g.id,
            props: j.props.map((p: LoadedProp) => ({
              ...p,
              market: normalizeMarketKey(p.marketKey || p.market),
            })),
          };
        }
        return null;
      })
    )
      .then(results => {
        const enriched: Array<{ gameId: string; props: LoadedProp[] }> = [];
        for (const res of results) {
          if (res.status === 'fulfilled' && res.value) enriched.push(res.value);
        }
        if (enriched.length > 0) {
          setExtraPropsByGame(prev => {
            const next = new Map(prev);
            for (const item of enriched) {
              next.set(item.gameId, item.props);
            }
            return next;
          });
        }
      })
      .finally(() => {
        setAltSnapshotsLoading(false);
      });
  }, []);

  // Load upcoming games (from cached /api/dashboard — NO live Firestore listener) + props (from cached /api/player-props)
  const loadInitialData = useCallback(
    async (forceRefresh = false) => {
      if (!forceRefresh) {
        const cached = readParlaySnapshot();
        if (cached) {
          // Hydrate immediately from localStorage, then load full per-game alt ladders in background
          for (const [k, recentGames] of Object.entries(cached.logs)) {
            if (Array.isArray(recentGames) && recentGames.length > 0) {
              GAMELOG_CACHE.set(k, recentGames);
            }
          }
          logsSnapshotRef.current = { ...cached.logs };
          rostersSnapshotRef.current = { ...cached.rosters };
          attemptedTrendKeysRef.current = new Set(cached.attemptedKeys);
          const currentNow = Date.now();
          const activeCachedGames = dedupeGameTiles(
            cached.games.filter(g => !isGameStarted(g.commenceTime, currentNow))
          );
          const activeCachedProps = cached.props.filter(p => !p.commenceTime || !isGameStarted(p.commenceTime, currentNow));
          setGameTiles(activeCachedGames);
          setRawCachedProps(activeCachedProps);
          setRosterMap(cached.rosters);
          setSnapshotLoadedAt(cached.loadedAt);
          setGamelogVersion(v => v + 1);
          setGamesLoading(false);
          setCachedPropsLoading(false);
          setPropsLoadError(null);
          enrichGamesWithAltSnapshots(activeCachedGames, activeCachedProps);
          return;
        }
      }

      if (forceRefresh) {
        setRefreshingAll(true);
        attemptedTrendKeysRef.current.clear();
        logsSnapshotRef.current = {};
        rostersSnapshotRef.current = {};
        GAMELOG_CACHE.clear();
        setRosterMap({});
        setExtraPropsByGame(new Map());
        autoGeneratedRef.current = false;
        userTouchedControlsRef.current = false;
      } else {
        setGamesLoading(true);
        setCachedPropsLoading(true);
      }
      setPropsLoadError(null);

      try {
        const [dashRes, propsRes] = await Promise.all([
          fetch('/api/dashboard'),
          fetch('/api/player-props'),
        ]);

        const dashData = await dashRes.json().catch(() => null);
        const propsData = await propsRes.json().catch(() => null);

        if (!propsRes.ok || !propsData?.success) {
          throw new Error(propsData?.error || 'Could not load player props.');
        }

        const currentNow = Date.now();
        const maxMs = currentNow + 48 * 60 * 60 * 1000;
        const seen = new Set<string>();
        const parsedGames: GameTile[] = [];
        const rawGames = Array.isArray(dashData?.games) ? dashData.games : [];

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
          const dedupeKey = `${sport}_${normalizeTeamMatch(awayTeam)}_${normalizeTeamMatch(homeTeam)}_${dayKey}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);

          parsedGames.push({
            id: g.oddsApiId || g.id,
            sport,
            sportKey: ACTIVE_SPORT_TO_KEY[sport],
            homeTeam,
            awayTeam,
            commenceTime,
          });
        }

        const parsedProps: LoadedProp[] = (Array.isArray(propsData.props) ? propsData.props : []).filter(
          (p: LoadedProp) => !p?.commenceTime || !isGameStarted(p.commenceTime, currentNow)
        );
        const loadedAt = Date.now();

        setGameTiles(parsedGames);
        setRawCachedProps(parsedProps);
        setSnapshotLoadedAt(loadedAt);
        persistSnapshot(parsedGames, parsedProps, loadedAt);

        // Background-enrich ALL active games with per-game alt/milestone snapshots
        // (`snapshots/props_<gameId>`, 1 cached read each, 0 Odds API credits!)
        enrichGamesWithAltSnapshots(parsedGames, parsedProps);
      } catch (err: any) {
        setPropsLoadError(err?.message || 'Could not load player props.');
        setRawCachedProps([]);
      } finally {
        setGamesLoading(false);
        setCachedPropsLoading(false);
        setRefreshingAll(false);
      }
    },
    [enrichGamesWithAltSnapshots, isGameStarted, persistSnapshot]
  );

  useEffect(() => {
    loadInitialData(false);
  }, [loadInitialData]);

  const activeGameTiles = useMemo(
    () => gameTiles.filter(g => !isGameStarted(g.commenceTime, nowMs)),
    [gameTiles, isGameStarted, nowMs]
  );

  const gamesById = useMemo(() => {
    const map = new Map<string, GameTile>();
    for (const g of activeGameTiles) map.set(g.id, g);
    return map;
  }, [activeGameTiles]);

  // Match cached Firestore props + any freshly fetched props to our upcoming activeGameTiles
  const rawPropsByGame = useMemo(() => {
    const map = new Map<string, LoadedProp[]>();

    // First index upcoming games for fast team-name matching
    const matchGameId = (p: LoadedProp): string | null => {
      if (p.gameId && gamesById.has(p.gameId)) return p.gameId;
      const pSport = (p.sport || '').toUpperCase();
      if (!p.matchup) return null;
      for (const g of activeGameTiles) {
        if (pSport && g.sport !== pSport) continue;
        if (matchupMatchesGame(p.matchup, g.homeTeam, g.awayTeam)) {
          return g.id;
        }
      }
      return null;
    };

    if (rawCachedProps) {
      for (const p of rawCachedProps) {
        if (p.commenceTime && isGameStarted(p.commenceTime, nowMs)) continue;
        const gId = matchGameId(p);
        if (!gId) continue;
        const rawKey = p.marketKey || p.market || '';
        const normalized: LoadedProp = {
          ...p,
          market: normalizeMarketKey(rawKey),
          marketKey: rawKey,
        };
        if (!map.has(gId)) map.set(gId, []);
        map.get(gId)!.push(normalized);
      }
    }

    for (const [gId, list] of extraPropsByGame.entries()) {
      if (!gamesById.has(gId)) continue;
      const upcomingList = list.filter(p => !p.commenceTime || !isGameStarted(p.commenceTime, nowMs));
      // Upgrade with per-game alt ladder snapshots whenever they carry more lines than the global main cache
      const existingLen = map.get(gId)?.length || 0;
      if (upcomingList.length > 0 && upcomingList.length >= existingLen) {
        map.set(gId, upcomingList);
      }
    }

    return map;
  }, [rawCachedProps, extraPropsByGame, activeGameTiles, gamesById, isGameStarted, nowMs]);

  const gamesWithPropsCount = rawPropsByGame.size;

  const groupedGames = useMemo(() => {
    const groups: Array<{ sport: ActivePropSport; games: GameTile[] }> = [];
    for (const league of LEAGUE_ORDER) {
      const games = activeGameTiles.filter(g => g.sport === league);
      if (games.length > 0) groups.push({ sport: league, games });
    }
    return groups;
  }, [activeGameTiles]);

  // Determine unique players across games with props that need server-side roster + gamelog resolution
  const activeGamesWithProps = useMemo(
    () => activeGameTiles.filter(g => rawPropsByGame.has(g.id)),
    [activeGameTiles, rawPropsByGame]
  );

  const uniquePlayersNeedingLogs = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ sport: ActivePropSport; playerName: string; matchup: string }> = [];

    for (const [gameId, props] of rawPropsByGame.entries()) {
      const game = gamesById.get(gameId);
      if (!game) continue;
      const matchup = `${game.awayTeam} @ ${game.homeTeam}`;

      for (const p of props) {
        const pKey = normalizePlayerName(p.playerName);
        if (!pKey) continue;
        const playerKey = `${game.sport}:${pKey}`;
        const hasJerseyMeta = Boolean(rosterMap[playerKey]?.jersey || rosterMap[pKey]?.jersey);
        if (
          seen.has(playerKey) ||
          (GAMELOG_CACHE.has(playerKey) && hasJerseyMeta) ||
          attemptedTrendKeysRef.current.has(playerKey)
        ) {
          continue;
        }
        seen.add(playerKey);
        list.push({
          sport: game.sport,
          playerName: p.playerName,
          matchup,
        });
      }
    }

    return list;
  }, [rawPropsByGame, gamesById, gamelogVersion, rosterMap]);

  // Fetch ESPN rosters + gamelogs server-side in batches (zero browser CORS issues)
  const loadTrendsBatch = useCallback(
    async (
      games: GameTile[],
      players: Array<{ sport: ActivePropSport; playerName: string; matchup: string }>
    ) => {
      if (players.length === 0) return;
      setTrendsLoading(true);
      const CHUNK_SIZE = 100;
      setTrendsProgress({ done: 0, total: players.length });
      const gamesPayload = games.map(g => ({
        id: g.id,
        sport: g.sport,
        homeTeam: g.homeTeam,
        awayTeam: g.awayTeam,
      }));

      try {
        for (const p of players) {
          attemptedTrendKeysRef.current.add(`${p.sport}:${normalizePlayerName(p.playerName)}`);
        }
        for (let i = 0; i < players.length; i += CHUNK_SIZE) {
          const chunk = players.slice(i, i + CHUNK_SIZE);
          const res = await fetch('/api/parlay-trends', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ games: gamesPayload, players: chunk }),
          });
          if (res.ok) {
            const data = await res.json();
            if (data.rosters && typeof data.rosters === 'object') {
              rostersSnapshotRef.current = { ...rostersSnapshotRef.current, ...data.rosters };
              setRosterMap(prev => ({ ...prev, ...data.rosters }));
            }
            if (data.logs && typeof data.logs === 'object') {
              for (const [k, recentGames] of Object.entries(data.logs)) {
                if (Array.isArray(recentGames) && recentGames.length > 0) {
                  GAMELOG_CACHE.set(k, recentGames);
                  logsSnapshotRef.current[k] = recentGames;
                }
              }
            }
          }
          setTrendsProgress({ done: Math.min(i + chunk.length, players.length), total: players.length });
          setGamelogVersion(v => v + 1);
        }
        // Persist completed snapshot using the FULL activeGameTiles list (never just activeGamesWithProps!)
        const loadedAt = snapshotLoadedAt || Date.now();
        persistSnapshot(activeGameTiles.length > 0 ? activeGameTiles : games, rawCachedProps || [], loadedAt);
      } catch {
        // Gracefully keep any cached logs loaded so far
      } finally {
        setTrendsLoading(false);
      }
    },
    [activeGameTiles, persistSnapshot, rawCachedProps, snapshotLoadedAt]
  );

  // Immediately drop any game/leg that starts while the Parlay Builder stays open
  useEffect(() => {
    setSelectedGames(prev => {
      if (prev.length === 0) return prev;
      const next = prev.filter(id => {
        const g = gameTiles.find(tile => tile.id === id);
        return g ? !isGameStarted(g.commenceTime, nowMs) : false;
      });
      return next.length === prev.length ? prev : next;
    });

    const removedIds = new Set<string>();
    setCurrentLegs(prev => {
      if (prev.length === 0) return prev;
      const next = prev.filter(leg => {
        const started = isGameStarted(leg.commenceTime, nowMs);
        if (started) removedIds.add(leg.id);
        return !started;
      });
      if (next.length === prev.length) return prev;

      if (removedIds.size > 0) {
        setLockedIds(prevLocks => {
          const nextLocks = new Set(prevLocks);
          for (const id of removedIds) nextLocks.delete(id);
          return nextLocks;
        });
        setExpandedLegId(prevExpanded => (prevExpanded && removedIds.has(prevExpanded) ? null : prevExpanded));
        setMatchResult(prevResult => {
          if (!prevResult) return prevResult;
          if (next.length === 0) return null;
          const combinedDec = next.reduce((acc, l) => acc * l.decimalOdds, 1);
          const relativeError = targetMultiplier > 0 ? Math.abs(combinedDec - targetMultiplier) / targetMultiplier : 0;
          return {
            ...prevResult,
            legs: next,
            combinedDecimal: combinedDec,
            combinedAmerican:
              combinedDec >= 2
                ? Math.round((combinedDec - 1) * 100)
                : Math.round(-100 / (combinedDec - 1)),
            relativeError,
            withinTolerance: next.length === legCount && relativeError <= 0.15,
          };
        });
      }
      return next;
    });
  }, [nowMs, gameTiles, isGameStarted, legCount, targetMultiplier]);

  // Trigger server-side roster + trends load as soon as cached props match upcoming games
  const fetchingBatchRef = useRef(false);
  useEffect(() => {
    if (fetchingBatchRef.current) return;
    if (activeGamesWithProps.length === 0 || uniquePlayersNeedingLogs.length === 0) return;

    fetchingBatchRef.current = true;
    loadTrendsBatch(activeGamesWithProps, uniquePlayersNeedingLogs).finally(() => {
      fetchingBatchRef.current = false;
    });
  }, [activeGamesWithProps, uniquePlayersNeedingLogs, loadTrendsBatch]);

  // Build normalized candidate pool with L5/L10 hit rates attached
  const candidatePool = useMemo(() => {
    // Strip sport-prefixed keys before fallback lookup so exact/sport-scoped team badges never collide
    const plainRoster: Record<string, PlayerMeta> = {};
    for (const [k, v] of Object.entries(rosterMap)) {
      if (!k.includes(':')) plainRoster[k] = v;
    }

    const normRoster: Record<string, PlayerMeta> = {};
    for (const [gameId, props] of rawPropsByGame.entries()) {
      const game = gamesById.get(gameId);
      const sport = game?.sport;
      for (const p of props) {
        const key = normalizePlayerName(p.playerName);
        const scopedKey = sport ? `${sport}:${key}` : key;
        if (!normRoster[scopedKey]) {
          const exactScoped = sport ? rosterMap[scopedKey] : undefined;
          const found = exactScoped || lookupPlayerMeta(p.playerName, plainRoster);
          if (found) {
            normRoster[scopedKey] = found;
            if (!normRoster[key]) normRoster[key] = found;
          }
        }
      }
    }

    return buildCandidatePool({
      rawPropsByGame,
      gamesById,
      rosterMap: normRoster,
      gamelogMap: GAMELOG_CACHE,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawPropsByGame, gamesById, rosterMap, gamelogVersion]);

  const singleGameTeams = useMemo(() => {
    if (selectedGames.length !== 1) return [];
    const targetGameId = selectedGames[0];
    const g = gamesById.get(targetGameId);
    const byAbbr = new Map<string, { abbr: string; logo?: string | null; name?: string; isAway?: boolean; isHome?: boolean }>();
    const awayNorm = g ? normalizeLogoKey(g.awayTeam) : '';
    const homeNorm = g ? normalizeLogoKey(g.homeTeam) : '';
    const awayLogo = g ? getTeamLogo(g.awayTeam, g.sport, findTeamLogo(g.awayTeam, logoIndex)) : null;
    const homeLogo = g ? getTeamLogo(g.homeTeam, g.sport, findTeamLogo(g.homeTeam, logoIndex)) : null;

    for (const c of candidatePool) {
      if (c.gameId !== targetGameId) continue;
      const abbr = (c.meta?.teamAbbr || '').trim().toUpperCase();
      if (!abbr || byAbbr.has(abbr)) continue;
      const nameNorm = normalizeLogoKey(c.meta?.teamName || '');
      const logo = c.meta?.teamLogo || null;
      const isAway =
        (nameNorm && awayNorm && (nameNorm.includes(awayNorm) || awayNorm.includes(nameNorm))) ||
        Boolean(logo && awayLogo && logo === awayLogo);
      const isHome =
        (nameNorm && homeNorm && (nameNorm.includes(homeNorm) || homeNorm.includes(nameNorm))) ||
        Boolean(logo && homeLogo && logo === homeLogo);
      byAbbr.set(abbr, { abbr, logo: logo || (isAway ? awayLogo : isHome ? homeLogo : null), name: c.meta?.teamName, isAway, isHome });
    }

    return Array.from(byAbbr.values()).sort((a, b) => {
      if (a.isAway && !b.isAway) return -1;
      if (!a.isAway && b.isAway) return 1;
      if (a.isHome && !b.isHome) return 1;
      if (!a.isHome && b.isHome) return -1;
      return a.abbr.localeCompare(b.abbr);
    });
  }, [selectedGames, gamesById, candidatePool, logoIndex]);

  const effectiveSelectedTeam = selectedGames.length === 1 ? selectedTeam : 'all';

  const effectivePoolSort: CandidateSortMode = !isPro && poolSort === 'ev' ? 'hit_rate' : poolSort;

  const qualifyingCandidates = useMemo(
    () =>
      getQualifyingCandidates(
        candidatePool,
        hitRateFilter,
        selectedGames,
        'all',
        propTypeFilter,
        effectivePoolSort,
        effectiveSelectedTeam,
        customHitRate
      ),
    [candidatePool, hitRateFilter, selectedGames, propTypeFilter, effectivePoolSort, effectiveSelectedTeam, customHitRate]
  );

  const effectiveReplaceSort: CandidateSortMode = !isPro && replaceSort === 'ev' ? 'hit_rate' : replaceSort;

  const replaceCandidates = useMemo(() => {
    if (replaceLegIdx === null) return [];
    const base = getQualifyingCandidates(
      candidatePool,
      hitRateFilter,
      selectedGames,
      'all',
      propTypeFilter,
      effectiveReplaceSort,
      effectiveSelectedTeam,
      customHitRate
    );
    const q = replaceSearch.trim().toLowerCase();
    if (!q) return base;
    return base.filter(c => {
      const hay = `${c.playerName} ${c.meta?.teamAbbr || ''} ${c.meta?.teamName || ''} ${c.matchup} ${c.sport} ${c.displayProp} ${c.marketLabel}`.toLowerCase();
      return hay.includes(q);
    });
  }, [replaceLegIdx, candidatePool, hitRateFilter, selectedGames, propTypeFilter, effectiveReplaceSort, effectiveSelectedTeam, customHitRate, replaceSearch]);

  const handleSelectReplacement = (replacement: ParlayCandidate) => {
    if (replaceLegIdx === null) return;
    const legToSwap = currentLegs[replaceLegIdx];
    const nextLegs = [...currentLegs];
    nextLegs[replaceLegIdx] = replacement;
    const combinedDecimal = nextLegs.reduce((acc, l) => acc * l.decimalOdds, 1);
    const relativeError =
      targetMultiplier > 0 ? Math.abs(combinedDecimal - targetMultiplier) / targetMultiplier : 0;

    setCurrentLegs(nextLegs);
    if (legToSwap && expandedLegId === legToSwap.id) setExpandedLegId(replacement.id);
    if (legToSwap) {
      setLockedIds(prev => {
        const next = new Set(prev);
        next.delete(legToSwap.id);
        return next;
      });
    }
    setMatchResult(prev =>
      prev
        ? {
            ...prev,
            legs: nextLegs,
            combinedDecimal,
            combinedAmerican:
              combinedDecimal >= 2
                ? Math.round((combinedDecimal - 1) * 100)
                : Math.round(-100 / (combinedDecimal - 1)),
            relativeError,
            withinTolerance: nextLegs.length === legCount && relativeError <= 0.15,
          }
        : prev
    );
    setReplaceLegIdx(null);
    setReplaceSearch('');
  };

  // Core generator
  const runGenerate = useCallback(
    (overrides?: {
      targetMultiplier?: number;
      legCount?: number;
      hitRateFilter?: HitRateFilter;
      customHitRate?: CustomHitRate;
      selectedGames?: string[];
      selectedTeam?: string;
      propTypeFilter?: PropTypeFilter;
      allowSameGame?: boolean;
      requireUniquePlayers?: boolean;
      keepLocks?: boolean;
      preferRandomness?: boolean;
      isAuto?: boolean;
    }) => {
      if (!overrides?.isAuto) {
        userTouchedControlsRef.current = true;
      }
      const nextTarget = overrides?.targetMultiplier ?? targetMultiplier;
      const nextLegs = overrides?.legCount ?? legCount;
      const nextHit = overrides?.hitRateFilter ?? hitRateFilter;
      const nextCustomHit = overrides?.customHitRate ?? customHitRate;
      const nextGames = overrides?.selectedGames ?? selectedGames;
      const nextTeam =
        nextGames.length === 1
          ? (overrides?.selectedTeam ?? selectedTeam)
          : 'all';
      const nextPropType = overrides?.propTypeFilter ?? propTypeFilter;
      const nextAllowSameGame = overrides?.allowSameGame ?? allowSameGame;
      const nextRequireUnique = overrides?.requireUniquePlayers ?? requireUniquePlayers;
      const keepLocks = overrides?.keepLocks ?? true;
      const preferRandomness = overrides?.preferRandomness ?? false;

      const lockedLegs = keepLocks ? currentLegs.filter(l => lockedIds.has(l.id)) : [];
      const excludeIds = preferRandomness
        ? new Set(currentLegs.filter(l => !lockedIds.has(l.id)).map(l => l.id))
        : undefined;

      const res = matchTrendParlay({
        candidates: candidatePool,
        targetMultiplier: nextTarget,
        legCount: nextLegs,
        hitRateFilter: nextHit,
        customHitRate: nextCustomHit,
        selectedGames: nextGames,
        selectedTeam: nextTeam,
        selectedMarket: 'all',
        propTypeFilter: nextPropType,
        lockedLegs,
        excludeIds,
        preferRandomness,
        allowSameGame: nextAllowSameGame,
        requireUniquePlayers: nextRequireUnique,
      });

      swapHistoryRef.current.clear();
      setMatchResult(res);
      setCurrentLegs(res.legs);
      setExpandedLegId(prev => (prev && res.legs.some(l => l.id === prev) ? prev : null));
    },
    [
      allowSameGame,
      candidatePool,
      currentLegs,
      customHitRate,
      hitRateFilter,
      legCount,
      lockedIds,
      propTypeFilter,
      requireUniquePlayers,
      selectedGames,
      selectedTeam,
      targetMultiplier,
    ]
  );

  // Auto-generate once the full candidate pool (including per-game alt ladders & trend logs) finishes loading
  useEffect(() => {
    if (autoGeneratedRef.current || userTouchedControlsRef.current) return;
    if (gamesLoading || cachedPropsLoading || altSnapshotsLoading || trendsLoading) return;
    if (candidatePool.length < 3) return;
    autoGeneratedRef.current = true;
    runGenerate({ keepLocks: false, isAuto: true });
  }, [
    altSnapshotsLoading,
    cachedPropsLoading,
    candidatePool.length,
    gamesLoading,
    runGenerate,
    trendsLoading,
  ]);

  // Optional manual fetch for games missing from Firestore cache
  const handleLoadMissingProps = async (gamesToFetch: GameTile[]) => {
    const currentNow = Date.now();
    const upcomingGames = gamesToFetch.filter(g => !isGameStarted(g.commenceTime, currentNow));
    if (upcomingGames.length === 0) return;
    setFetchingGameProps(true);
    try {
      const nextMap = new Map(extraPropsByGame);
      await Promise.allSettled(
        upcomingGames.slice(0, 6).map(async g => {
          const params = new URLSearchParams({
            eventId: g.id,
            sport: g.sport,
            homeTeam: g.homeTeam,
            awayTeam: g.awayTeam,
            force: 'false',
          });
          const res = await fetch(`/api/fetch-game-props?${params.toString()}`);
          if (!res.ok) return;
          const data = await res.json();
          if (data?.started) return;
          if (Array.isArray(data.props) && data.props.length > 0) {
            nextMap.set(
              g.id,
              data.props
                .filter((p: LoadedProp) => !p?.commenceTime || !isGameStarted(p.commenceTime, currentNow))
                .map((p: LoadedProp) => ({
                  ...p,
                  market: normalizeMarketKey(p.marketKey || p.market),
                }))
            );
          }
        })
      );
      setExtraPropsByGame(nextMap);
      toast({ title: 'Props Loaded', description: `Checked ${Math.min(upcomingGames.length, 6)} matchups.` });
    } catch {
      toast({ variant: 'destructive', title: 'Error', description: 'Could not load game props.' });
    } finally {
      setFetchingGameProps(false);
    }
  };

  const handleSelectPresetMultiplier = (val: number) => {
    setTargetMultiplier(val);
    setCustomInput('');
    if (candidatePool.length > 0) {
      runGenerate({ targetMultiplier: val, keepLocks: true, preferRandomness: false });
    }
  };

  const handleCustomMultiplierChange = (raw: string) => {
    setCustomInput(raw);
    const parsed = parseFloat(raw);
    if (Number.isFinite(parsed) && parsed >= 1.1 && parsed <= 500) {
      setTargetMultiplier(parsed);
      if (candidatePool.length > 0) {
        runGenerate({ targetMultiplier: parsed, keepLocks: true, preferRandomness: false });
      }
    }
  };

  const isCustomMultiplierActive = customInput.trim() !== '';

  const handleSelectLegCount = (n: number) => {
    setLegCount(n);
    setCustomLegInput('');
    if (candidatePool.length > 0) {
      runGenerate({ legCount: n, keepLocks: true, preferRandomness: false });
    }
  };

  const handleCustomLegCountChange = (raw: string) => {
    setCustomLegInput(raw);
    const parsed = parseInt(raw, 10);
    if (Number.isInteger(parsed) && parsed >= 2 && parsed <= 25) {
      setLegCount(parsed);
      if (candidatePool.length > 0) {
        runGenerate({ legCount: parsed, keepLocks: true, preferRandomness: false });
      }
    }
  };

  const isCustomLegCountActive = customLegInput.trim() !== '';

  const handleSelectHitRate = (val: HitRateFilter) => {
    setHitRateFilter(val);
    if (candidatePool.length > 0) {
      runGenerate({ hitRateFilter: val, keepLocks: false, preferRandomness: false });
    }
  };

  const handleSelectPropType = (val: PropTypeFilter) => {
    setPropTypeFilter(val);
    if (candidatePool.length > 0) {
      runGenerate({ propTypeFilter: val, keepLocks: false, preferRandomness: false });
    }
  };

  const toggleGameSelection = (gameId: string) => {
    const nextGames = selectedGames.includes(gameId)
      ? selectedGames.filter(id => id !== gameId)
      : [...selectedGames, gameId];
    setSelectedGames(nextGames);
    setSelectedTeam('all');
    if (candidatePool.length > 0) {
      runGenerate({ selectedGames: nextGames, selectedTeam: 'all', keepLocks: false, preferRandomness: false });
    }
  };

  const handleSelectTeam = (abbr: string) => {
    setSelectedTeam(abbr);
    if (candidatePool.length > 0) {
      runGenerate({ selectedTeam: abbr, keepLocks: false, preferRandomness: false });
    }
  };

  const toggleLock = (legId: string) => {
    setLockedIds(prev => {
      const next = new Set(prev);
      if (next.has(legId)) next.delete(legId);
      else next.add(legId);
      return next;
    });
  };

  const handleSwapLeg = (idx: number) => {
    const legToSwap = currentLegs[idx];
    if (!legToSwap) return;

    const history = swapHistoryRef.current.get(idx) || new Set<string>();
    history.add(legToSwap.id);
    swapHistoryRef.current.set(idx, history);

    let replacement = swapSingleLeg({
      candidates: candidatePool,
      currentLegs,
      legIndex: idx,
      targetMultiplier,
      hitRateFilter,
      selectedGames,
      selectedTeam: effectiveSelectedTeam,
      selectedMarket: 'all',
      propTypeFilter,
      recentlySeenIds: history,
      allowSameGame,
      requireUniquePlayers,
    });

    // Cycle back if every option was seen
    if (!replacement) {
      history.clear();
      history.add(legToSwap.id);
      replacement = swapSingleLeg({
        candidates: candidatePool,
        currentLegs,
        legIndex: idx,
        targetMultiplier,
        hitRateFilter,
        selectedGames,
        selectedTeam: effectiveSelectedTeam,
        selectedMarket: 'all',
        propTypeFilter,
        recentlySeenIds: history,
        allowSameGame,
        requireUniquePlayers,
      });
    }

    if (!replacement) {
      toast({
        variant: 'destructive',
        title: 'No Swap Available',
        description: 'No other qualifying leg matches the current filters and game correlation rule.',
      });
      return;
    }

    const nextLegs = [...currentLegs];
    nextLegs[idx] = replacement;
    const combinedDecimal = nextLegs.reduce((acc, l) => acc * l.decimalOdds, 1);
    const relativeError = targetMultiplier > 0 ? Math.abs(combinedDecimal - targetMultiplier) / targetMultiplier : 0;

    setCurrentLegs(nextLegs);
    if (expandedLegId === legToSwap.id) setExpandedLegId(replacement.id);
    setLockedIds(prev => {
      const next = new Set(prev);
      next.delete(legToSwap.id);
      return next;
    });
    setMatchResult(prev =>
      prev
        ? {
            ...prev,
            legs: nextLegs,
            combinedDecimal,
            combinedAmerican:
              combinedDecimal >= 2
                ? Math.round((combinedDecimal - 1) * 100)
                : Math.round(-100 / (combinedDecimal - 1)),
            relativeError,
            withinTolerance: nextLegs.length === legCount && relativeError <= 0.15,
          }
        : prev
    );
  };

  const handleFallbackAction = (action: ParlayFallbackAction) => {
    if (action.type === 'allow_same_player') {
      setRequireUniquePlayers(false);
      runGenerate({ requireUniquePlayers: false, keepLocks: true });
    } else if (action.type === 'relax_hit_rate' && action.nextHitRate) {
      setHitRateFilter(action.nextHitRate);
      runGenerate({ hitRateFilter: action.nextHitRate, keepLocks: true });
    } else if (action.type === 'adjust_legs' && action.nextLegCount) {
      setLegCount(action.nextLegCount);
      runGenerate({ legCount: action.nextLegCount, keepLocks: true });
    }
  };

  const betSlipPickIds = useMemo(
    () => new Set(betSlipPicks.map(p => p.id)),
    [betSlipPicks]
  );

  const getLegSlipPickId = (leg: ParlayCandidate) => {
    const pickText = `${leg.playerName} ${leg.marketLabel} - ${leg.pickString}`;
    return `${leg.marketId}-${pickText.replace(/\s/g, '')}`;
  };

  const toBetSlipPick = (leg: ParlayCandidate) => ({
    game: {
      id: leg.gameId,
      oddsApiId: leg.gameId,
      sport: leg.sport,
      startTime: leg.commenceTime,
      homeTeam: {
        id: '',
        name: leg.homeTeam,
        logo: getTeamLogo(leg.homeTeam, leg.sport, findTeamLogo(leg.homeTeam, logoIndex)),
        players: [],
      },
      awayTeam: {
        id: '',
        name: leg.awayTeam,
        logo: getTeamLogo(leg.awayTeam, leg.sport, findTeamLogo(leg.awayTeam, logoIndex)),
        players: [],
      },
    },
    pick: `${leg.playerName} ${leg.marketLabel} - ${leg.pickString}`,
    odds: leg.odds,
    betType: 'player_prop' as const,
    marketId: leg.marketId,
    playerId: leg.playerId,
    market: leg.marketLabel,
    line: leg.line,
  });

  const handleToggleSingleLegInSlip = (leg: ParlayCandidate) => {
    if (isGameStarted(leg.commenceTime, Date.now())) {
      toast({
        variant: 'destructive',
        title: 'Game has started',
        description: 'Player props close once a game begins.',
      });
      return;
    }

    const alreadyInSlip = betSlipPickIds.has(getLegSlipPickId(leg));
    addPick(toBetSlipPick(leg));

    if (!alreadyInSlip) {
      toast({
        title: 'Added to Bet Slip',
        description: `${leg.playerName} · ${leg.displayProp} (${formatOdds(leg.odds)})`,
      });
    }
  };

  const handleAddAllToSlip = () => {
    if (currentLegs.length === 0) return;
    const currentNow = Date.now();
    const upcomingLegs = currentLegs.filter(leg => !isGameStarted(leg.commenceTime, currentNow));
    if (upcomingLegs.length === 0) {
      setCurrentLegs([]);
      setMatchResult(null);
      toast({
        variant: 'destructive',
        title: 'Games have started',
        description: 'Player props close once a game begins.',
      });
      return;
    }
    if (upcomingLegs.length < currentLegs.length) {
      setCurrentLegs(upcomingLegs);
      toast({
        title: 'Started leg removed',
        description: `Only ${upcomingLegs.length} upcoming leg${upcomingLegs.length === 1 ? '' : 's'} were added to your slip.`,
      });
    }

    addPicks(upcomingLegs.map(toBetSlipPick));

    const addedMult = upcomingLegs.reduce((acc, l) => acc * l.decimalOdds, 1).toFixed(2);
    toast({
      title: 'Added to Bet Slip',
      description: `${upcomingLegs.length} leg${upcomingLegs.length === 1 ? '' : 's'} pushed to your sim slip (${addedMult}x).`,
    });
  };

  const gamesButtonLabel = useMemo(() => {
    if (selectedGames.length === 0) return 'All Games';
    if (selectedGames.length === 1) {
      const g = gamesById.get(selectedGames[0]);
      if (g) return `${getTeamCityName(g.awayTeam)} at ${getTeamCityName(g.homeTeam)}`;
    }
    return `${selectedGames.length} Games`;
  }, [selectedGames, gamesById]);

  const missingPropsGames = useMemo(() => {
    const targets =
      selectedGames.length > 0
        ? activeGameTiles.filter(g => selectedGames.includes(g.id))
        : activeGameTiles;
    return targets.filter(g => !rawPropsByGame.has(g.id));
  }, [activeGameTiles, selectedGames, rawPropsByGame]);

  const combinedDecimal = useMemo(
    () => (currentLegs.length > 0 ? currentLegs.reduce((acc, l) => acc * l.decimalOdds, 1) : 1),
    [currentLegs]
  );
  const combinedDecimalDisplay = combinedDecimal.toFixed(2);

  const unlockedCount = currentLegs.filter(l => !lockedIds.has(l.id)).length;
  const isInitialLoading = gamesLoading || cachedPropsLoading;
  const activeBetStyleOption =
    BEGINNER_BET_STYLE_OPTIONS.find(o => o.value === propTypeFilter) || BEGINNER_BET_STYLE_OPTIONS[0];
  const moreOptionsCount =
    (propTypeFilter !== 'all' ? 1 : 0) +
    (allowSameGame ? 1 : 0) +
    (!requireUniquePlayers ? 1 : 0);

  const currentLegIds = new Set(currentLegs.map(l => l.id));
  const replacingLeg = replaceLegIdx !== null ? currentLegs[replaceLegIdx] : null;

  return (
    <div className="container mx-auto px-4 py-5 md:px-6 md:py-7 max-w-6xl space-y-6">
      {/* Minimalist Header */}
      <header className="flex items-center justify-between gap-4 pb-4 border-b border-white/5">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/player-props"
            className="text-xs font-medium text-slate-500 hover:text-[#F8FAFC] inline-flex items-center gap-1 transition-colors shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Props</span>
          </Link>
          <span className="h-3.5 w-px bg-white/10 hidden sm:block" />
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-[#F8FAFC] truncate">
            Parlay Builder
          </h1>
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-400 tabular-nums shrink-0">
          {trendsLoading ? (
            <span className="inline-flex items-center gap-1.5 text-slate-300">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />
              <span>Trends {trendsProgress.done}/{trendsProgress.total}</span>
            </span>
          ) : (
            <span className="hidden sm:inline">
              {candidatePool.length.toLocaleString()} props · {gamesWithPropsCount} games
            </span>
          )}
        </div>
      </header>

      {/* Modern 2-Column Desktop Layout: Left Filter Panel | Right Parlay + Pool */}
      <div className="grid grid-cols-1 lg:grid-cols-[304px_minmax(0,1fr)] gap-6 items-start">
        {/* LEFT RAIL: Clean Elevated Controls */}
        <aside className="lg:sticky lg:top-16 rounded-xl bg-white/[0.025] p-5 space-y-5">
          {/* Target Payout */}
          <div className="space-y-2.5">
            <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400 block">
              Target Payout
            </span>
            <div className="flex items-center gap-1.5">
              <div
                className="grid grid-cols-4 flex-1 bg-white/[0.03] p-1 rounded-lg gap-0.5"
                role="group"
                aria-label="Target payout presets"
              >
                {TARGET_MULTIPLIER_PRESETS.map(preset => {
                  const active = !isCustomMultiplierActive && Math.abs(targetMultiplier - preset) < 0.001;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleSelectPresetMultiplier(preset)}
                      className={`py-1.5 rounded-md text-xs font-medium tabular-nums transition-colors ${
                        active
                          ? 'bg-white/[0.12] text-[#F8FAFC] font-semibold shadow-sm'
                          : 'text-slate-400 hover:text-[#F8FAFC] hover:bg-white/[0.04]'
                      }`}
                    >
                      {preset}x
                    </button>
                  );
                })}
              </div>
              <div className="relative w-[76px] shrink-0">
                <input
                  type="number"
                  min="1.1"
                  max="500"
                  step="0.1"
                  value={customInput}
                  placeholder="Custom"
                  onChange={e => handleCustomMultiplierChange(e.target.value)}
                  aria-label="Custom payout multiplier"
                  className={`w-full h-[36px] rounded-lg text-xs font-medium tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 focus:outline-none transition-colors ${
                    isCustomMultiplierActive
                      ? 'pl-2.5 pr-4 font-mono bg-white/[0.12] text-[#F8FAFC] ring-1 ring-white/20'
                      : 'px-2 text-center bg-white/[0.03] text-slate-300 hover:bg-white/[0.05] focus:bg-white/[0.06] focus:ring-1 focus:ring-white/20'
                  }`}
                />
                {isCustomMultiplierActive && (
                  <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-mono text-slate-300">
                    x
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Number of Picks */}
          <div className="space-y-2.5 pt-4 border-t border-white/5">
            <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400 block">
              Picks
            </span>
            <div className="flex items-center gap-1.5">
              <div
                className="grid grid-cols-5 flex-1 bg-white/[0.03] p-1 rounded-lg gap-0.5"
                role="group"
                aria-label="Number of picks"
              >
                {LEG_COUNT_OPTIONS.map(n => {
                  const active = !isCustomLegCountActive && legCount === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => handleSelectLegCount(n)}
                      className={`py-1.5 rounded-md text-xs font-medium tabular-nums transition-colors ${
                        active
                          ? 'bg-white/[0.12] text-[#F8FAFC] font-semibold shadow-sm'
                          : 'text-slate-400 hover:text-[#F8FAFC] hover:bg-white/[0.04]'
                      }`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
              <div className="relative w-[76px] shrink-0">
                <input
                  type="number"
                  min="2"
                  max="25"
                  step="1"
                  value={customLegInput}
                  placeholder="Custom"
                  onChange={e => handleCustomLegCountChange(e.target.value)}
                  aria-label="Custom number of picks"
                  className={`w-full h-[36px] rounded-lg px-2 text-xs font-medium tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 focus:outline-none transition-colors ${
                    isCustomLegCountActive
                      ? 'font-mono text-center bg-white/[0.12] text-[#F8FAFC] ring-1 ring-white/20'
                      : 'text-center bg-white/[0.03] text-slate-300 hover:bg-white/[0.05] focus:bg-white/[0.06] focus:ring-1 focus:ring-white/20'
                  }`}
                />
              </div>
            </div>
          </div>

          {/* Player Hit Rate */}
          <div className="space-y-2.5 pt-4 border-t border-white/5">
            <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400 block">
              Player Hit Rate
            </span>
            <div
              className="grid grid-cols-5 bg-white/[0.03] p-1 rounded-lg gap-0.5"
              role="group"
              aria-label="Player hit rate"
            >
              {HIT_RATE_OPTIONS.map(opt => {
                const active = hitRateFilter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setHitRateFilter(opt.value);
                      if (candidatePool.length > 0) {
                        runGenerate({
                          hitRateFilter: opt.value,
                          customHitRate,
                          keepLocks: false,
                          preferRandomness: false,
                        });
                      }
                    }}
                    className={`py-1.5 rounded-md text-[11px] font-medium tabular-nums whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-white/[0.12] text-[#F8FAFC] font-semibold shadow-sm'
                        : 'text-slate-400 hover:text-[#F8FAFC] hover:bg-white/[0.04]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {hitRateFilter === 'custom' && (
              <div className="flex items-center flex-wrap gap-1.5 rounded-lg bg-white/[0.03] px-3 py-2 text-xs text-slate-400">
                <span>At least</span>
                <input
                  type="number"
                  min={1}
                  max={customWindowGames}
                  value={customMinHits}
                  onChange={e => {
                    const nextHits = Math.max(1, Math.min(customWindowGames, Number(e.target.value) || 1));
                    setCustomMinHits(nextHits);
                    if (candidatePool.length > 0) {
                      runGenerate({
                        hitRateFilter: 'custom',
                        customHitRate: { minHits: nextHits, windowGames: customWindowGames },
                        keepLocks: false,
                      });
                    }
                  }}
                  aria-label="Minimum hits"
                  className="w-11 h-7 rounded-md bg-white/[0.06] px-1.5 text-center font-mono text-xs font-medium text-[#F8FAFC] focus:outline-none focus:ring-1 focus:ring-white/25"
                />
                <span>of last</span>
                <input
                  type="number"
                  min={1}
                  max={15}
                  value={customWindowGames}
                  onChange={e => {
                    const nextWin = Math.max(1, Math.min(15, Number(e.target.value) || 5));
                    const clampedHits = Math.min(customMinHits, nextWin);
                    setCustomWindowGames(nextWin);
                    setCustomMinHits(clampedHits);
                    if (candidatePool.length > 0) {
                      runGenerate({
                        hitRateFilter: 'custom',
                        customHitRate: { minHits: clampedHits, windowGames: nextWin },
                        keepLocks: false,
                      });
                    }
                  }}
                  aria-label="Window games"
                  className="w-11 h-7 rounded-md bg-white/[0.06] px-1.5 text-center font-mono text-xs font-medium text-[#F8FAFC] focus:outline-none focus:ring-1 focus:ring-white/25"
                />
                <span>games</span>
              </div>
            )}
          </div>

          {/* Game Filter (always visible) */}
          <div className="space-y-2.5 pt-4 border-t border-white/5">
            <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400 block">
              Game
            </span>
            <Popover open={gamesOpen} onOpenChange={setGamesOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className={`w-full h-[36px] px-3 rounded-lg border border-white/5 text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                    selectedGames.length > 0
                      ? 'bg-white/[0.08] text-[#F8FAFC]'
                      : 'bg-white/[0.03] text-slate-300 hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="truncate">{gamesButtonLabel}</span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-80 max-w-[calc(100vw-2rem)] p-0 bg-[#111520] border-white/10 text-slate-200 shadow-2xl"
              >
                <div className="px-3 py-2 border-b border-white/5 flex items-center justify-between">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                    Filter Games
                  </span>
                  {selectedGames.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedGames([]);
                        setSelectedTeam('all');
                        if (candidatePool.length > 0) {
                          runGenerate({ selectedGames: [], selectedTeam: 'all', keepLocks: false });
                        }
                      }}
                      className="text-xs text-slate-300 hover:text-[#F8FAFC] font-medium"
                    >
                      All Games
                    </button>
                  )}
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-white/5">
                  {groupedGames.length === 0 ? (
                    <div className="p-4 text-xs text-slate-500 text-center">No upcoming games found.</div>
                  ) : (
                    groupedGames.map(group => (
                      <div key={group.sport} className="p-1.5">
                        <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-slate-500">
                          {group.sport}
                        </div>
                        {group.games.map(g => {
                          const checked = selectedGames.includes(g.id);
                          const hasProps = rawPropsByGame.has(g.id);
                          return (
                            <button
                              key={g.id}
                              type="button"
                              onClick={() => toggleGameSelection(g.id)}
                              className={`w-full px-2 py-1.5 rounded-md flex items-center justify-between gap-2 text-left transition-colors ${
                                checked ? 'bg-white/[0.08] text-[#F8FAFC]' : 'hover:bg-white/[0.04] text-slate-300'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`w-3.5 h-3.5 rounded-[4px] flex items-center justify-center shrink-0 transition-colors ${
                                    checked
                                      ? 'bg-[#F8FAFC] text-slate-950'
                                      : 'bg-white/[0.06] ring-1 ring-white/15'
                                  }`}
                                >
                                  {checked && <Check className="w-2.5 h-2.5" strokeWidth={3} />}
                                </span>
                                <TeamLogoImg src={getTeamLogo(g.awayTeam, g.sport, findTeamLogo(g.awayTeam, logoIndex))} name={g.awayTeam} size="xs" />
                                <span className="text-xs truncate">
                                  {getTeamCityName(g.awayTeam)} @ {getTeamCityName(g.homeTeam)}
                                </span>
                                <TeamLogoImg src={getTeamLogo(g.homeTeam, g.sport, findTeamLogo(g.homeTeam, logoIndex))} name={g.homeTeam} size="xs" />
                              </div>
                              <span className="text-[11px] text-slate-500 shrink-0 tabular-nums">
                                {hasProps ? `${rawPropsByGame.get(g.id)!.length}` : '—'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>
              </PopoverContent>
            </Popover>

            {selectedGames.length === 1 && singleGameTeams.length > 0 && (
              <div
                className="grid grid-cols-3 rounded-lg bg-white/[0.03] p-1 gap-0.5"
                role="group"
                aria-label="Filter by team"
              >
                <button
                  type="button"
                  onClick={() => handleSelectTeam('all')}
                  className={`py-1.5 rounded-md text-xs font-medium transition-colors ${
                    selectedTeam === 'all'
                      ? 'bg-white/[0.12] text-[#F8FAFC] font-semibold'
                      : 'text-slate-400 hover:text-[#F8FAFC]'
                  }`}
                >
                  Both
                </button>
                {singleGameTeams.map(t => (
                  <button
                    key={t.abbr}
                    type="button"
                    onClick={() => handleSelectTeam(t.abbr)}
                    className={`py-1.5 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1 transition-colors ${
                      selectedTeam === t.abbr
                        ? 'bg-white/[0.12] text-[#F8FAFC] font-semibold'
                        : 'text-slate-400 hover:text-[#F8FAFC]'
                    }`}
                  >
                    {t.logo && <TeamLogoImg src={t.logo} name={t.name || t.abbr} size="xs" />}
                    <span>{t.abbr}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Primary CTA */}
          <button
            type="button"
            onClick={() => runGenerate({ keepLocks: true, preferRandomness: false })}
            disabled={isInitialLoading || candidatePool.length === 0}
            className="w-full h-9 rounded-lg bg-[#F8FAFC] hover:bg-white text-slate-950 text-sm font-semibold tracking-tight transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Build Parlay
          </button>

          {/* Collapsible More Options */}
          <div className="border-t border-white/5 pt-4 mt-4">
            <button
              type="button"
              onClick={() => setMoreOptionsOpen(v => !v)}
              aria-expanded={moreOptionsOpen}
              className="w-full flex items-center justify-between gap-2 text-xs font-medium text-slate-400 hover:text-slate-200 transition-colors"
            >
              <span className="inline-flex items-center gap-1.5">
                <span>More options</span>
                {moreOptionsCount > 0 && (
                  <span className="text-[11px] font-medium text-slate-300 tabular-nums">
                    ({moreOptionsCount})
                  </span>
                )}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-500 transition-transform duration-150 ${
                  moreOptionsOpen ? 'rotate-180 text-slate-300' : ''
                }`}
              />
            </button>

            {moreOptionsOpen && (
              <div className="mt-4 space-y-4">
                {/* Bet Style */}
                <div className="space-y-1.5">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500 block">
                    Bet style
                  </span>
                  <div
                    className="grid grid-cols-3 rounded-lg bg-white/[0.03] p-1 gap-0.5"
                    role="group"
                    aria-label="Bet style"
                  >
                    {BEGINNER_BET_STYLE_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => handleSelectPropType(opt.value)}
                        className={`py-1.5 px-1 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors ${
                          propTypeFilter === opt.value
                            ? 'bg-white/[0.12] text-[#F8FAFC] font-semibold'
                            : 'text-slate-400 hover:text-[#F8FAFC]'
                        }`}
                      >
                        {opt.value === 'alt' ? 'Alternates' : opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Sleek Compact Switches */}
                <div className="space-y-2.5 pt-1">
                  <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                    <span className="text-xs text-slate-300 leading-tight">
                      Same-game picks
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={allowSameGame || selectedGames.length === 1}
                      disabled={selectedGames.length === 1}
                      onClick={() => {
                        const checked = !allowSameGame;
                        setAllowSameGame(checked);
                        if (candidatePool.length > 0) {
                          runGenerate({ allowSameGame: checked, keepLocks: true });
                        }
                      }}
                      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-white/30 disabled:opacity-40 disabled:cursor-not-allowed ${
                        allowSameGame || selectedGames.length === 1
                          ? 'bg-emerald-500/80'
                          : 'bg-white/10'
                      }`}
                    >
                      <span
                        className={`pointer-events-none block h-3 w-3 rounded-full bg-[#F8FAFC] shadow-sm transition-transform duration-150 ${
                          allowSameGame || selectedGames.length === 1
                            ? 'translate-x-3.5'
                            : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </label>

                  <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                    <span className="text-xs text-slate-300 leading-tight">
                      One pick per player
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={requireUniquePlayers}
                      onClick={() => {
                        const checked = !requireUniquePlayers;
                        setRequireUniquePlayers(checked);
                        if (candidatePool.length > 0) {
                          runGenerate({ requireUniquePlayers: checked, keepLocks: true });
                        }
                      }}
                      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-white/30 ${
                        requireUniquePlayers
                          ? 'bg-emerald-500/80'
                          : 'bg-white/10'
                      }`}
                    >
                      <span
                        className={`pointer-events-none block h-3 w-3 rounded-full bg-[#F8FAFC] shadow-sm transition-transform duration-150 ${
                          requireUniquePlayers
                            ? 'translate-x-3.5'
                            : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </label>
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* RIGHT COLUMN: Generated Parlay Card + Browse All Matching Picks */}
        <main className="space-y-4 min-w-0">
          {/* Missing Cached Props Notice */}
          {!isInitialLoading && selectedGames.length > 0 && missingPropsGames.length > 0 && (
            <div className="rounded-xl bg-amber-500/[0.06] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                <p className="text-xs text-slate-300">
                  No picks loaded for:{' '}
                  <span className="font-medium text-[#F8FAFC]">
                    {missingPropsGames.map(g => `${getTeamCityName(g.awayTeam)} @ ${getTeamCityName(g.homeTeam)}`).join(', ')}
                  </span>
                </p>
              </div>
              <button
                type="button"
                disabled={fetchingGameProps}
                onClick={() => handleLoadMissingProps(missingPropsGames)}
                className="h-8 px-3 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[#F8FAFC] text-xs font-medium transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
              >
                {fetchingGameProps && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Load Game Picks
              </button>
            </div>
          )}

          {/* Smart Fallback Banner */}
          {matchResult && matchResult.fallbackReason && (
            <div className="rounded-xl bg-amber-500/[0.06] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <p className="text-xs text-slate-300 leading-relaxed">{matchResult.fallbackReason}</p>
              </div>
              {matchResult.fallbackActions.length > 0 && (
                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  {matchResult.fallbackActions.map((action, i) => (
                    <button
                      key={`${action.type}-${i}`}
                      type="button"
                      onClick={() => handleFallbackAction(action)}
                      className="h-7 px-2.5 rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-[#F8FAFC] text-[11px] font-medium tabular-nums transition-colors whitespace-nowrap"
                    >
                      {action.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Main Parlay Card */}
          {isInitialLoading || (!matchResult && (altSnapshotsLoading || trendsLoading)) || (gamesWithPropsCount > 0 && candidatePool.length === 0 && trendsLoading) ? (
            <div className="rounded-xl bg-white/[0.025] py-16 flex flex-col items-center justify-center gap-3 text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-slate-300" />
              <p className="text-xs">
                {trendsLoading
                  ? `Checking recent games (${trendsProgress.done}/${trendsProgress.total})...`
                  : altSnapshotsLoading
                    ? 'Loading alternate lines...'
                    : 'Loading upcoming games and picks...'}
              </p>
            </div>
          ) : propsLoadError ? (
            <div className="rounded-xl bg-white/[0.025] py-12 px-6 text-center">
              <div className="inline-flex items-center gap-2 text-sm font-medium text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{propsLoadError}</span>
              </div>
            </div>
          ) : gamesWithPropsCount === 0 ? (
            <div className="rounded-xl bg-white/[0.025] py-14 px-6 text-center space-y-3">
              <p className="text-sm font-medium text-slate-300">No player picks are loaded yet.</p>
              {missingPropsGames.length > 0 && (
                <button
                  type="button"
                  disabled={fetchingGameProps}
                  onClick={() => handleLoadMissingProps(missingPropsGames)}
                  className="h-9 px-4 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[#F8FAFC] text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {fetchingGameProps && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Load Upcoming Game Picks
                </button>
              )}
            </div>
          ) : currentLegs.length === 0 ? (
            <div className="rounded-xl bg-white/[0.025] py-14 px-6 text-center space-y-3">
              <p className="text-sm font-medium text-slate-300">
                No picks matched these filters. Try lowering the hit rate.
              </p>
              {hitRateFilter !== '4/5+' && (
                <button
                  type="button"
                  onClick={() => {
                    setHitRateFilter('4/5+');
                    runGenerate({ hitRateFilter: '4/5+', keepLocks: false });
                  }}
                  className="h-8 px-3.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[#F8FAFC] text-xs font-medium transition-colors"
                >
                  Switch to 4/5
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-xl bg-white/[0.025] overflow-hidden">
              {/* Minimalist Result Header */}
              <div className="px-5 py-4 border-b border-white/5 flex flex-wrap items-baseline justify-between gap-3">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-2xl font-semibold tracking-tight text-[#F8FAFC] tabular-nums leading-none">
                    {combinedDecimalDisplay}x
                  </span>
                  <span className="text-xs font-medium text-slate-400 tabular-nums">
                    {currentLegs.length} {currentLegs.length === 1 ? 'Pick' : 'Picks'}
                  </span>
                  {matchResult && (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          matchResult.withinTolerance ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                      />
                      <span
                        className={
                          matchResult.withinTolerance ? 'text-emerald-400' : 'text-amber-400'
                        }
                      >
                        {matchResult.withinTolerance ? 'On Target' : 'Closest'}
                      </span>
                    </span>
                  )}
                </div>
                <span className="text-xs text-slate-500 tabular-nums">
                  Goal {targetMultiplier.toFixed(2)}x
                </span>
              </div>

              {/* Clean Minimalist Pick Rows */}
              <div className="divide-y divide-white/5">
                {currentLegs.map((leg, idx) => {
                  const isLocked = lockedIds.has(leg.id);
                  const isExpanded = expandedLegId === leg.id;
                  const teamBadge = leg.meta?.teamAbbr || '';
                  const compactHit = formatCompactHitPill(leg, hitRateFilter, customHitRate);
                  const oddsLabel = formatOdds(leg.odds);
                  const evCompact = `${leg.evPercent >= 0 ? '+' : ''}${leg.evPercent.toFixed(1)}% EV`;
                  const evTextClass =
                    leg.evPercent >= EV_THRESHOLD_GOOD
                      ? 'text-emerald-400'
                      : leg.evPercent >= -2
                        ? 'text-slate-400'
                        : 'text-rose-400';

                  const trendBarCount =
                    hitRateFilter === '8/10+' ||
                    hitRateFilter === '9/10+' ||
                    (hitRateFilter === 'custom' && customHitRate.windowGames > 5)
                      ? 10
                      : 5;

                  return (
                    <div
                      key={leg.id}
                      className={`transition-colors ${
                        isLocked
                          ? 'bg-white/[0.03] border-l-2 border-l-[#F8FAFC]'
                          : isExpanded
                            ? 'bg-white/[0.02]'
                            : ''
                      }`}
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedLegId(isExpanded ? null : leg.id)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setExpandedLegId(isExpanded ? null : leg.id);
                          }
                        }}
                        className="group px-5 py-3.5 flex items-center justify-between gap-4 cursor-pointer hover:bg-white/[0.02] transition-colors focus:outline-none focus-visible:bg-white/[0.04]"
                      >
                        {/* Left: Jersey + Name · TEAM + Prop · Alt · Matchup */}
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <JerseyBadge meta={leg.meta} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-sm font-semibold text-[#F8FAFC] truncate">
                                {leg.playerName}
                              </span>
                              {teamBadge && (
                                <span className="text-xs font-medium text-slate-500 shrink-0">
                                  · {teamBadge}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-0.5 min-w-0 truncate">
                              <span className="text-slate-300 truncate">{leg.displayProp}</span>
                              {leg.isAlt && (
                                <>
                                  <span className="text-slate-600 shrink-0">·</span>
                                  <span className="text-slate-500 shrink-0">Alt</span>
                                </>
                              )}
                              <span className="text-slate-600 shrink-0">·</span>
                              <span className="text-slate-500 truncate">{formatShortMatchup(leg)}</span>
                            </div>
                          </div>
                        </div>

                        {/* Right: Single horizontal line — Hit Rate + Odds + (Pro EV) + Ghost Icons */}
                        <div className="flex items-center gap-3 sm:gap-4 shrink-0">
                          <span className="text-xs font-medium text-emerald-400 tabular-nums whitespace-nowrap">
                            {compactHit}
                          </span>

                          <span className="text-sm font-semibold text-[#F8FAFC] tabular-nums whitespace-nowrap min-w-[40px] text-right">
                            {oddsLabel}
                          </span>

                          {isPro && (
                            <Popover>
                              <PopoverTrigger asChild>
                                <button
                                  type="button"
                                  onClick={e => e.stopPropagation()}
                                  className={`hidden sm:inline-flex items-center gap-1 text-xs font-medium tabular-nums whitespace-nowrap transition-opacity hover:opacity-80 ${evTextClass}`}
                                >
                                  <span>{evCompact}</span>
                                  <Info className="w-3 h-3 opacity-60" />
                                </button>
                              </PopoverTrigger>
                              <PopoverContent
                                align="end"
                                onClick={e => e.stopPropagation()}
                                className="w-72 max-w-[calc(100vw-2rem)] bg-[#111520] border-white/10 text-slate-100 shadow-2xl p-3.5 space-y-1.5"
                              >
                                <div className="text-xs font-semibold text-[#F8FAFC]">Estimated Value</div>
                                <p className="text-xs text-slate-300 leading-relaxed">
                                  {formatEvTooltip(leg)}
                                </p>
                                <p className="text-[11px] text-slate-500">
                                  Positive (%) means this trend hits more often than the odds imply.
                                </p>
                              </PopoverContent>
                            </Popover>
                          )}

                          <div className="flex items-center gap-0.5 pl-1 border-l border-white/5">
                            {(() => {
                              const inSlip = betSlipPickIds.has(getLegSlipPickId(leg));
                              return (
                                <button
                                  type="button"
                                  onClick={e => {
                                    e.stopPropagation();
                                    handleToggleSingleLegInSlip(leg);
                                  }}
                                  aria-pressed={inSlip}
                                  aria-label={inSlip ? 'Remove pick from bet slip' : 'Add pick to bet slip'}
                                  title={inSlip ? 'In bet slip (click to remove)' : 'Add to bet slip'}
                                  className={`h-7 w-7 rounded-md inline-flex items-center justify-center transition-colors ${
                                    inSlip
                                      ? 'text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/15'
                                      : 'text-slate-500 hover:text-[#F8FAFC] hover:bg-white/[0.06]'
                                  }`}
                                >
                                  {inSlip ? (
                                    <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                                  ) : (
                                    <Plus className="w-3.5 h-3.5" strokeWidth={2.25} />
                                  )}
                                </button>
                              );
                            })()}

                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                setReplaceLegIdx(idx);
                                setReplaceSearch('');
                                setReplaceSort(isPro ? 'ev' : 'hit_rate');
                              }}
                              aria-label="Replace pick"
                              title="Replace pick"
                              className="h-7 w-7 rounded-md text-slate-500 hover:text-[#F8FAFC] hover:bg-white/[0.06] inline-flex items-center justify-center transition-colors"
                            >
                              <ArrowLeftRight className="w-3.5 h-3.5" />
                            </button>

                            <span
                              aria-hidden="true"
                              className={`h-7 w-5 inline-flex items-center justify-center text-slate-600 transition-all ${
                                isExpanded
                                  ? 'text-slate-300 opacity-100'
                                  : 'opacity-0 group-hover:opacity-100 group-hover:text-slate-400'
                              }`}
                            >
                              <ChevronDown
                                className={`w-3.5 h-3.5 transition-transform duration-150 ${
                                  isExpanded ? 'rotate-180' : ''
                                }`}
                              />
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Expandable Trend Chart */}
                      {isExpanded && (
                        <div className="border-t border-white/5 bg-white/[0.015]">
                          <PlayerTrendPanel
                            athleteId={leg.meta?.athleteId}
                            playerName={leg.playerName}
                            matchup={leg.matchup}
                            sport={leg.sport}
                            marketKey={leg.marketKey}
                            line={leg.line}
                            side={leg.side}
                            isAlt={leg.isAlt}
                            initialGames={leg.games}
                            defaultGameCount={trendBarCount}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Clean Card Footer — Reroll + Add All to Slip aligned right */}
              <div className="px-5 py-3.5 border-t border-white/5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={unlockedCount === 0}
                  onClick={() => runGenerate({ keepLocks: true, preferRandomness: true })}
                  className="h-9 px-3.5 rounded-lg text-xs font-medium text-slate-400 hover:text-[#F8FAFC] hover:bg-white/[0.06] inline-flex items-center gap-1.5 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Reroll</span>
                </button>

                <button
                  type="button"
                  onClick={handleAddAllToSlip}
                  className="h-9 px-4 rounded-lg bg-[#F8FAFC] hover:bg-white text-slate-950 text-xs font-semibold tracking-tight inline-flex items-center gap-1.5 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={2.5} />
                  <span>Add All to Slip</span>
                </button>
              </div>
            </div>
          )}

          {/* Standalone Browse All Matching Picks */}
          {!isInitialLoading && qualifyingCandidates.length > 0 && (
            <div className="rounded-xl bg-white/[0.025] overflow-hidden">
              <button
                type="button"
                onClick={() => setShowQualifyingPool(v => !v)}
                aria-expanded={showQualifyingPool}
                className="w-full px-5 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-white/[0.02] transition-colors"
              >
                <div className="flex items-center gap-2 text-xs sm:text-sm">
                  <span className="font-medium text-slate-200">Browse all matching picks</span>
                  <span className="text-xs font-medium text-slate-500 tabular-nums">
                    {qualifyingCandidates.length}
                  </span>
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-slate-500 transition-transform duration-150 ${
                    showQualifyingPool ? 'rotate-180 text-slate-300' : ''
                  }`}
                />
              </button>

              {showQualifyingPool && (
                <div className="border-t border-white/5">
                  <div className="px-5 py-2.5 border-b border-white/5 flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                      Sort
                    </span>
                    <div
                      className="inline-flex items-center rounded-lg bg-white/[0.03] p-1 gap-0.5"
                      role="group"
                      aria-label="Sort matching picks"
                    >
                      {CANDIDATE_SORT_OPTIONS.map(opt => {
                        const isLockedEv = opt.value === 'ev' && !isPro;
                        const isActive = effectivePoolSort === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => {
                              if (isLockedEv) setUpgradeOpen(true);
                              else setPoolSort(opt.value);
                            }}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition-colors ${
                              isActive
                                ? 'bg-white/[0.12] text-[#F8FAFC] font-semibold'
                                : isLockedEv
                                  ? 'text-slate-500 hover:text-slate-300'
                                  : 'text-slate-400 hover:text-[#F8FAFC]'
                            }`}
                          >
                            {isLockedEv && <Lock className="w-3 h-3 shrink-0" />}
                            <span>{opt.value === 'ev' ? 'Best Value' : opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="max-h-96 overflow-y-auto divide-y divide-white/5">
                    {qualifyingCandidates.map(c => {
                      const onSlip = currentLegIds.has(c.id);
                      const compactHit = formatCompactHitPill(c, hitRateFilter, customHitRate);
                      const evCompact = `${c.evPercent >= 0 ? '+' : ''}${c.evPercent.toFixed(1)}% EV`;
                      const evTextClass =
                        c.evPercent >= EV_THRESHOLD_GOOD
                          ? 'text-emerald-400'
                          : c.evPercent >= -2
                            ? 'text-slate-400'
                            : 'text-rose-400';
                      return (
                        <div
                          key={c.id}
                          className={`px-5 py-2.5 flex items-center justify-between gap-3 transition-colors ${
                            onSlip ? 'bg-white/[0.03]' : 'hover:bg-white/[0.02]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <JerseyBadge meta={c.meta} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0 truncate">
                                <span className="text-xs font-semibold text-[#F8FAFC] truncate">{c.playerName}</span>
                                {c.meta?.teamAbbr && (
                                  <span className="text-[11px] font-medium text-slate-500 shrink-0">
                                    · {c.meta.teamAbbr}
                                  </span>
                                )}
                                {onSlip && (
                                  <span className="text-[10px] font-medium text-slate-400 shrink-0">
                                    · In Parlay
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                                <span className="text-slate-300">{c.displayProp}</span>
                                {c.isAlt && <span className="text-slate-500"> · Alt</span>}
                                <span className="text-slate-500"> · {formatShortMatchup(c)}</span>
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <span className="text-xs font-medium text-emerald-400 tabular-nums whitespace-nowrap">
                              {compactHit}
                            </span>
                            <span className="text-xs font-semibold text-[#F8FAFC] tabular-nums whitespace-nowrap min-w-[36px] text-right">
                              {formatOdds(c.odds)}
                            </span>
                            {isPro && (
                              <Popover>
                                <PopoverTrigger asChild>
                                  <button
                                    type="button"
                                    className={`text-xs font-medium tabular-nums whitespace-nowrap hover:opacity-80 ${evTextClass}`}
                                  >
                                    {evCompact}
                                  </button>
                                </PopoverTrigger>
                                <PopoverContent
                                  align="end"
                                  className="w-72 bg-[#111520] border-white/10 text-slate-100 p-3 space-y-1"
                                >
                                  <div className="text-xs font-semibold text-[#F8FAFC]">Estimated Value</div>
                                  <p className="text-xs text-slate-300">{formatEvTooltip(c)}</p>
                                </PopoverContent>
                              </Popover>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Interactive Slide-Over Replace Pick Drawer */}
      <Sheet open={replaceLegIdx !== null} onOpenChange={open => { if (!open) setReplaceLegIdx(null); }}>
        <SheetContent
          side="right"
          className="w-full sm:max-w-lg p-0 flex flex-col bg-[#0c1018] border-l border-white/10 text-slate-100"
        >
          <SheetHeader className="px-5 py-4 border-b border-white/5 text-left space-y-1">
            <SheetTitle className="text-base font-semibold text-[#F8FAFC]">
              Replace Pick {replaceLegIdx !== null ? `· Leg ${replaceLegIdx + 1}` : ''}
            </SheetTitle>
            <SheetDescription className="text-xs text-slate-400">
              {replacingLeg
                ? `${replacingLeg.playerName} · ${replacingLeg.displayProp} (${formatOdds(replacingLeg.odds)})`
                : 'Choose a pick from all matching options.'}
            </SheetDescription>
          </SheetHeader>

          {/* Search + Sort Bar */}
          <div className="p-4 border-b border-white/5 space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={replaceSearch}
                onChange={e => setReplaceSearch(e.target.value)}
                placeholder="Search player, team, or stat..."
                className="w-full h-9 pl-9 pr-8 rounded-lg bg-white/[0.04] text-xs text-[#F8FAFC] placeholder:text-slate-500 focus:outline-none focus:bg-white/[0.06] focus:ring-1 focus:ring-white/20"
              />
              {replaceSearch && (
                <button
                  type="button"
                  onClick={() => setReplaceSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-[#F8FAFC]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="inline-flex items-center rounded-lg bg-white/[0.03] p-1 gap-0.5">
                {[
                  { value: 'hit_rate' as CandidateSortMode, label: 'Highest Hit Rate' },
                  { value: 'ev' as CandidateSortMode, label: 'Best Value' },
                  { value: 'odds_desc' as CandidateSortMode, label: 'Odds' },
                ].map(opt => {
                  const isLockedEv = opt.value === 'ev' && !isPro;
                  const active = effectiveReplaceSort === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        if (isLockedEv) setUpgradeOpen(true);
                        else setReplaceSort(opt.value);
                      }}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                        active
                          ? 'bg-white/[0.12] text-[#F8FAFC] font-semibold'
                          : isLockedEv
                            ? 'text-slate-500 hover:text-slate-300'
                            : 'text-slate-400 hover:text-[#F8FAFC]'
                      }`}
                    >
                      {isLockedEv && <Lock className="w-3 h-3" />}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
              <span className="text-[11px] text-slate-500 tabular-nums">
                {replaceCandidates.length} picks
              </span>
            </div>
          </div>

          {/* Scrollable Matching Picks */}
          <div className="flex-1 overflow-y-auto divide-y divide-white/5">
            {replaceCandidates.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No matching picks found for &ldquo;{replaceSearch}&rdquo;.
              </div>
            ) : (
              replaceCandidates.map(c => {
                const isInParlay = currentLegIds.has(c.id);
                const compactHit = formatCompactHitPill(c, hitRateFilter, customHitRate);
                const evCompact = `${c.evPercent >= 0 ? '+' : ''}${c.evPercent.toFixed(1)}% EV`;
                const evTextClass =
                  c.evPercent >= EV_THRESHOLD_GOOD
                    ? 'text-emerald-400'
                    : c.evPercent >= -2
                      ? 'text-slate-400'
                      : 'text-rose-400';

                return (
                  <div
                    key={c.id}
                    className={`px-4 py-3 flex items-center justify-between gap-3 transition-colors ${
                      isInParlay ? 'bg-white/[0.02] opacity-60' : 'hover:bg-white/[0.025]'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <JerseyBadge meta={c.meta} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0 truncate">
                            <span className="text-xs font-semibold text-[#F8FAFC] truncate">{c.playerName}</span>
                            {c.meta?.teamAbbr && (
                              <span className="text-[11px] font-medium text-slate-500 shrink-0">
                                · {c.meta.teamAbbr}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400 truncate mt-0.5">
                            <span className="text-slate-300">{c.displayProp}</span>
                            {c.isAlt && <span className="text-slate-500"> · Alt</span>}
                            <span className="text-slate-500"> · {formatShortMatchup(c)}</span>
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 pl-10">
                        <span className="text-[11px] font-medium text-emerald-400 tabular-nums">
                          {compactHit}
                        </span>
                        <span className="text-[11px] font-semibold text-[#F8FAFC] tabular-nums">
                          {formatOdds(c.odds)}
                        </span>
                        {isPro && (
                          <span className={`text-[11px] font-medium tabular-nums ${evTextClass}`}>
                            {evCompact}
                          </span>
                        )}
                      </div>
                    </div>

                    {isInParlay ? (
                      <span className="text-[11px] font-medium text-slate-500 shrink-0">
                        In Parlay
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleSelectReplacement(c)}
                        className="h-8 px-3 rounded-lg bg-[#F8FAFC] hover:bg-white text-slate-950 text-xs font-semibold transition-colors shrink-0"
                      >
                        Select
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </SheetContent>
      </Sheet>

      <ProUpgradeModal isOpen={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
    </div>
  );
}
