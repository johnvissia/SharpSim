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
  BarChart3,
  Plus,
  ArrowLeft,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useBetSlip } from '@/context/BetSlipContext';
import { useOddsFormat } from '@/context/OddsFormatContext';
import { useAppMode } from '@/context/AppModeContext';
import { useToast } from '@/hooks/use-toast';
import { fetchAllTeamLogos } from '@/lib/espn';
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
  getTeamAbbrev,
} from '@/lib/prop-shared';
import { JerseyBadge, PlayerTrendPanel, TeamLogoImg } from '@/components/props/PropRowPrimitives';
import {
  type HitRateFilter,
  type MarketFilter,
  type PropTypeFilter,
  type ParlayCandidate,
  type ParlayMatchResult,
  type ParlayFallbackAction,
  TARGET_MULTIPLIER_PRESETS,
  LEG_COUNT_OPTIONS,
  HIT_RATE_OPTIONS,
  MARKET_FILTER_OPTIONS,
  PROP_TYPE_OPTIONS,
  buildCandidatePool,
  getQualifyingCandidates,
  matchTrendParlay,
  swapSingleLeg,
} from '@/lib/parlay-builder';
import { EV_THRESHOLD_GOOD, formatEvTooltip } from '@/lib/propValue';

const PARLAY_SNAPSHOT_KEY = 'statloq_parlay_builder_snapshot_v3';
const PARLAY_SNAPSHOT_TTL_MS = 60 * 60 * 1000; // 60 minutes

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
  return (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getHitRatePillText(leg: ParlayCandidate, filter: HitRateFilter): string {
  if (filter === '8/10+') {
    return `Hit ${leg.l10Hits} of last ${leg.l10Total}`;
  }
  return `Hit ${leg.l5Hits} of last ${leg.l5Total}`;
}

export default function ParlayBuilderPage() {
  const { toast } = useToast();
  const { addPicks } = useBetSlip();
  const { formatOdds } = useOddsFormat();
  const { isRealMoneyMode } = useAppMode();

  // Controls state
  const [targetMultiplier, setTargetMultiplier] = useState<number>(2);
  const [customInput, setCustomInput] = useState<string>('');
  const [legCount, setLegCount] = useState<number>(3);
  const [hitRateFilter, setHitRateFilter] = useState<HitRateFilter>('5/5');
  const [selectedGames, setSelectedGames] = useState<string[]>([]);
  const [selectedMarket, setSelectedMarket] = useState<MarketFilter>('all');
  const [propTypeFilter, setPropTypeFilter] = useState<PropTypeFilter>('all');
  const [allowSameGame, setAllowSameGame] = useState<boolean>(false);
  const [showQualifyingPool, setShowQualifyingPool] = useState<boolean>(false);
  const [gamesOpen, setGamesOpen] = useState(false);

  // Data loading state
  const [logoIndex, setLogoIndex] = useState<Map<string, string>>(new Map());
  const [rosterMap, setRosterMap] = useState<Record<string, PlayerMeta>>({});
  const [gamelogVersion, setGamelogVersion] = useState(0);
  const [trendsLoading, setTrendsLoading] = useState(false);
  const [trendsProgress, setTrendsProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [extraPropsByGame, setExtraPropsByGame] = useState<Map<string, LoadedProp[]>>(() => new Map());
  const [fetchingGameProps, setFetchingGameProps] = useState(false);

  // Generated slip state
  const [currentLegs, setCurrentLegs] = useState<ParlayCandidate[]>([]);
  const [lockedIds, setLockedIds] = useState<Set<string>>(() => new Set());
  const [expandedLegId, setExpandedLegId] = useState<string | null>(null);
  const [matchResult, setMatchResult] = useState<ParlayMatchResult | null>(null);
  const swapHistoryRef = useRef<Map<number, Set<string>>>(new Map());
  const autoGeneratedRef = useRef(false);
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

  // Load upcoming games (from cached /api/dashboard — NO live Firestore listener) + props (from cached /api/player-props)
  const loadInitialData = useCallback(
    async (forceRefresh = false) => {
      if (!forceRefresh) {
        const cached = readParlaySnapshot();
        if (cached) {
          // Hydrate everything directly from localStorage (0 API calls, 0 Firestore reads)
          for (const [k, recentGames] of Object.entries(cached.logs)) {
            if (Array.isArray(recentGames) && recentGames.length > 0) {
              GAMELOG_CACHE.set(k, recentGames);
            }
          }
          logsSnapshotRef.current = { ...cached.logs };
          rostersSnapshotRef.current = { ...cached.rosters };
          attemptedTrendKeysRef.current = new Set(cached.attemptedKeys);
          const currentNow = Date.now();
          setGameTiles(cached.games.filter(g => !isGameStarted(g.commenceTime, currentNow)));
          setRawCachedProps(cached.props.filter(p => !p.commenceTime || !isGameStarted(p.commenceTime, currentNow)));
          setRosterMap(cached.rosters);
          setSnapshotLoadedAt(cached.loadedAt);
          setGamelogVersion(v => v + 1);
          setGamesLoading(false);
          setCachedPropsLoading(false);
          setPropsLoadError(null);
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
          const dedupeKey = `${sport}_${normalizePlayerName(awayTeam)}_${normalizePlayerName(homeTeam)}_${dayKey}`;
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

        // Background-enrich active games with per-game alt/milestone snapshots
        // (`snapshots/props_<gameId>`, 1 cached read each, 0 Odds API credits!)
        const gameIdsWithProps = new Set(parsedProps.map(p => p.gameId).filter(Boolean));
        const activeToEnrich = parsedGames.filter(g => gameIdsWithProps.has(g.id)).slice(0, 12);
        if (activeToEnrich.length > 0) {
          Promise.allSettled(
            activeToEnrich.map(async g => {
              const params = new URLSearchParams({
                eventId: g.id,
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
          ).then(results => {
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
          });
        }
      } catch (err: any) {
        setPropsLoadError(err?.message || 'Could not load player props.');
        setRawCachedProps([]);
      } finally {
        setGamesLoading(false);
        setCachedPropsLoading(false);
        setRefreshingAll(false);
      }
    },
    [isGameStarted, persistSnapshot]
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
      const matchupNorm = normalizeTeamMatch(p.matchup || '');
      if (!matchupNorm) return null;
      for (const g of activeGameTiles) {
        if (pSport && g.sport !== pSport) continue;
        const hNorm = normalizeTeamMatch(g.homeTeam);
        const aNorm = normalizeTeamMatch(g.awayTeam);
        if (hNorm && aNorm && matchupNorm.includes(hNorm) && matchupNorm.includes(aNorm)) {
          return g.id;
        }
        const homeLast = g.homeTeam.toLowerCase().split(' ').pop() || '';
        const awayLast = g.awayTeam.toLowerCase().split(' ').pop() || '';
        const mLower = (p.matchup || '').toLowerCase();
        if (homeLast.length > 2 && awayLast.length > 2 && mLower.includes(homeLast) && mLower.includes(awayLast)) {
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
        if (
          seen.has(playerKey) ||
          GAMELOG_CACHE.has(playerKey) ||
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
  }, [rawPropsByGame, gamesById, gamelogVersion]);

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

  const qualifyingCandidates = useMemo(
    () =>
      getQualifyingCandidates(
        candidatePool,
        hitRateFilter,
        selectedGames,
        selectedMarket,
        propTypeFilter
      ),
    [candidatePool, hitRateFilter, selectedGames, selectedMarket, propTypeFilter]
  );

  // Core generator
  const runGenerate = useCallback(
    (overrides?: {
      targetMultiplier?: number;
      legCount?: number;
      hitRateFilter?: HitRateFilter;
      selectedGames?: string[];
      selectedMarket?: MarketFilter;
      propTypeFilter?: PropTypeFilter;
      allowSameGame?: boolean;
      keepLocks?: boolean;
      preferRandomness?: boolean;
    }) => {
      const nextTarget = overrides?.targetMultiplier ?? targetMultiplier;
      const nextLegs = overrides?.legCount ?? legCount;
      const nextHit = overrides?.hitRateFilter ?? hitRateFilter;
      const nextGames = overrides?.selectedGames ?? selectedGames;
      const nextMarket = overrides?.selectedMarket ?? selectedMarket;
      const nextPropType = overrides?.propTypeFilter ?? propTypeFilter;
      const nextAllowSameGame = overrides?.allowSameGame ?? allowSameGame;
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
        selectedGames: nextGames,
        selectedMarket: nextMarket,
        propTypeFilter: nextPropType,
        lockedLegs,
        excludeIds,
        preferRandomness,
        allowSameGame: nextAllowSameGame,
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
      hitRateFilter,
      legCount,
      lockedIds,
      propTypeFilter,
      selectedGames,
      selectedMarket,
      targetMultiplier,
    ]
  );

  // Auto-generate once candidate pool populates
  useEffect(() => {
    if (autoGeneratedRef.current) return;
    if (candidatePool.length < 3) return;
    autoGeneratedRef.current = true;
    runGenerate({ keepLocks: false });
  }, [candidatePool.length, runGenerate]);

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
    if (candidatePool.length > 0) {
      runGenerate({ legCount: n, keepLocks: true, preferRandomness: false });
    }
  };

  const handleSelectHitRate = (val: HitRateFilter) => {
    setHitRateFilter(val);
    if (candidatePool.length > 0) {
      runGenerate({ hitRateFilter: val, keepLocks: false, preferRandomness: false });
    }
  };

  const handleSelectMarket = (val: MarketFilter) => {
    setSelectedMarket(val);
    if (candidatePool.length > 0) {
      runGenerate({ selectedMarket: val, keepLocks: false, preferRandomness: false });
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
    if (candidatePool.length > 0) {
      runGenerate({ selectedGames: nextGames, keepLocks: false, preferRandomness: false });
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
      selectedMarket,
      propTypeFilter,
      recentlySeenIds: history,
      allowSameGame,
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
        selectedMarket,
        propTypeFilter,
        recentlySeenIds: history,
        allowSameGame,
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
    if (action.type === 'relax_hit_rate' && action.nextHitRate) {
      setHitRateFilter(action.nextHitRate);
      runGenerate({ hitRateFilter: action.nextHitRate, keepLocks: true });
    } else if (action.type === 'adjust_legs' && action.nextLegCount) {
      setLegCount(action.nextLegCount);
      runGenerate({ legCount: action.nextLegCount, keepLocks: true });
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

    addPicks(
      upcomingLegs.map(leg => ({
        game: {
          id: leg.gameId,
          oddsApiId: leg.gameId,
          sport: leg.sport,
          startTime: leg.commenceTime,
          homeTeam: {
            id: '',
            name: leg.homeTeam,
            logo: findTeamLogo(leg.homeTeam, logoIndex) || '',
            players: [],
          },
          awayTeam: {
            id: '',
            name: leg.awayTeam,
            logo: findTeamLogo(leg.awayTeam, logoIndex) || '',
            players: [],
          },
        },
        pick: `${leg.playerName} ${leg.marketLabel} - ${leg.pickString}`,
        odds: leg.odds,
        betType: 'player_prop',
        marketId: leg.marketId,
        playerId: leg.playerId,
        market: leg.marketLabel,
        line: leg.line,
      }))
    );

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
      if (g) return `${getTeamAbbrev(g.awayTeam)} @ ${getTeamAbbrev(g.homeTeam)}`;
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
  const payoutExample = isRealMoneyMode
    ? `$10 → $${(10 * combinedDecimal).toFixed(2)}`
    : `10 coins → ${(10 * combinedDecimal).toFixed(1)}`;

  const unlockedCount = currentLegs.filter(l => !lockedIds.has(l.id)).length;
  const isInitialLoading = gamesLoading || cachedPropsLoading;

  return (
    <TooltipProvider delayDuration={180}>
    <div className="container mx-auto p-4 md:p-6 max-w-6xl space-y-5">
      {/* Compact Header */}
      <header className="flex items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/player-props"
            className="text-sm font-medium text-slate-400 hover:text-white inline-flex items-center gap-1.5 transition-colors shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Player Props</span>
          </Link>
          <div className="h-4 w-px bg-slate-800 hidden sm:block" />
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white truncate">
            Trend Parlay Builder
          </h1>
        </div>

        <div className="flex items-center gap-2.5 text-[11px] text-slate-500 tabular-nums shrink-0">
          {trendsLoading ? (
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <Loader2 className="w-3 h-3 animate-spin" />
              Trends {trendsProgress.done}/{trendsProgress.total}
            </span>
          ) : (
            <span className="hidden sm:inline">
              {candidatePool.length} props · {gamesWithPropsCount} games
              {snapshotLoadedAt ? ` · ${formatCacheAge(snapshotLoadedAt)}` : ''}
            </span>
          )}
          <button
            type="button"
            onClick={() => loadInitialData(true)}
            disabled={refreshingAll || trendsLoading || isInitialLoading}
            title="Refresh props & trends cache"
            className="h-7 px-2 rounded-md border border-slate-800/90 bg-[#0b0e17] text-slate-400 hover:text-white hover:border-slate-700 inline-flex items-center gap-1 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${refreshingAll ? 'animate-spin' : ''}`} />
            <span className="text-[11px]">Refresh</span>
          </button>
        </div>
      </header>

      {/* Compact Top Control Bar */}
      <section className="rounded-xl border border-slate-800/90 bg-[#0f121b] p-3.5 sm:p-4 space-y-3">
        {/* Primary Row: Target Multiplier | Legs | Hit Rate | Generate */}
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3 sm:gap-4">
            {/* Target Payout */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Target Payout
              </div>
              <div className="flex items-center gap-1.5">
                <div
                  className="inline-flex items-center bg-[#0b0e17] border border-slate-800/90 rounded-lg p-0.5"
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
                        className={`px-2.5 py-1.5 rounded-md text-xs font-semibold tabular-nums transition-colors ${
                          active
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {preset}x
                      </button>
                    );
                  })}
                </div>
                <div className="relative w-20">
                  <input
                    type="number"
                    min="1.1"
                    max="500"
                    step="0.1"
                    value={customInput}
                    placeholder="Custom"
                    onChange={e => handleCustomMultiplierChange(e.target.value)}
                    aria-label="Custom target multiplier"
                    className={`w-full h-[34px] rounded-lg border text-xs font-semibold tabular-nums placeholder:font-sans placeholder:font-medium placeholder:text-slate-500 focus:outline-none transition-colors ${
                      isCustomMultiplierActive
                        ? 'pl-2.5 pr-5 font-mono bg-indigo-600/10 border-indigo-500 text-white'
                        : 'px-2.5 bg-[#0b0e17] border-slate-800/90 text-slate-200 hover:border-slate-700 focus:border-indigo-500'
                    }`}
                  />
                  {isCustomMultiplierActive && (
                    <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-mono text-indigo-300">
                      x
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Legs */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Legs
              </div>
              <div
                className="inline-flex items-center bg-[#0b0e17] border border-slate-800/90 rounded-lg p-0.5"
                role="group"
                aria-label="Number of legs"
              >
                {LEG_COUNT_OPTIONS.map(n => {
                  const active = legCount === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => handleSelectLegCount(n)}
                      className={`w-8 py-1.5 rounded-md text-xs font-semibold tabular-nums transition-colors ${
                        active
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Recent Hit Rate */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Recent Hit Rate
              </div>
              <div
                className="inline-flex items-center bg-[#0b0e17] border border-slate-800/90 rounded-lg p-0.5"
                role="group"
                aria-label="Recent hit rate"
              >
                {HIT_RATE_OPTIONS.map(opt => {
                  const active = hitRateFilter === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleSelectHitRate(opt.value)}
                      className={`px-2.5 py-1.5 rounded-md text-xs font-semibold tabular-nums whitespace-nowrap transition-colors ${
                        active
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Generate Button */}
          <Button
            type="button"
            onClick={() => runGenerate({ keepLocks: true, preferRandomness: false })}
            disabled={isInitialLoading || candidatePool.length === 0}
            className="h-[34px] px-5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg shrink-0"
          >
            Generate
          </Button>
        </div>

        {/* Secondary Filters Row */}
        <div className="pt-3 border-t border-slate-800/70 flex flex-col xl:flex-row xl:items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3 sm:gap-4">
            {/* Game Filter */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Game
              </div>
              <Popover open={gamesOpen} onOpenChange={setGamesOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className={`h-[34px] px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-2 transition-colors ${
                      selectedGames.length > 0
                        ? 'bg-indigo-600/15 border-indigo-500/70 text-white'
                        : 'bg-[#0b0e17] border-slate-800/90 text-slate-300 hover:border-slate-700 hover:text-white'
                    }`}
                  >
                    <span>{gamesButtonLabel}</span>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className="w-80 p-0 bg-[#0f121b] border-slate-800 text-slate-200 shadow-2xl"
                >
                  <div className="px-3 py-2 border-b border-slate-800/80 flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Filter Games
                    </span>
                    <div className="flex items-center gap-2">
                      {selectedGames.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedGames([]);
                            if (candidatePool.length > 0) {
                              runGenerate({ selectedGames: [], keepLocks: false, preferRandomness: false });
                            }
                          }}
                          className="text-[11px] text-indigo-400 hover:text-indigo-300 font-medium"
                        >
                          All Games
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/60">
                    {groupedGames.length === 0 ? (
                      <div className="p-4 text-xs text-slate-500 text-center">
                        No upcoming games found.
                      </div>
                    ) : (
                      groupedGames.map(group => (
                        <div key={group.sport} className="p-1.5">
                          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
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
                                  checked ? 'bg-indigo-600/15 text-white' : 'hover:bg-slate-800/60 text-slate-300'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center shrink-0 ${
                                      checked
                                        ? 'bg-indigo-600 border-indigo-500 text-white'
                                        : 'border-slate-700 bg-[#0b0e17]'
                                    }`}
                                  >
                                    {checked && <Check className="w-2.5 h-2.5" strokeWidth={3} />}
                                  </span>
                                  <TeamLogoImg src={findTeamLogo(g.awayTeam, logoIndex)} name={g.awayTeam} size="xs" />
                                  <span className="text-xs truncate">
                                    {getTeamAbbrev(g.awayTeam)} @ {getTeamAbbrev(g.homeTeam)}
                                  </span>
                                  <TeamLogoImg src={findTeamLogo(g.homeTeam, logoIndex)} name={g.homeTeam} size="xs" />
                                </div>
                                <span className="text-[10px] text-slate-600 shrink-0 tabular-nums">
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
            </div>

            {/* Stat Filter */}
            <div className="space-y-1.5 min-w-0 max-w-full">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Stat
              </div>
              <div className="flex items-center gap-1.5 h-[34px] overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {MARKET_FILTER_OPTIONS.map(opt => {
                  const active = selectedMarket === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleSelectMarket(opt.value)}
                      className={`h-[34px] px-2.5 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors shrink-0 ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-500'
                          : 'bg-[#0b0e17] text-slate-400 border-slate-800/90 hover:text-slate-200 hover:border-slate-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3 sm:gap-4 shrink-0">
            {/* Line Type Toggle: Both | O/U | Alt */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Line Type
              </div>
              <div
                className="inline-flex items-center h-[34px] rounded-lg border border-slate-800/90 bg-[#0b0e17] p-0.5 shrink-0"
                role="group"
                aria-label="Line type"
              >
                {PROP_TYPE_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleSelectPropType(opt.value)}
                    className={`h-full px-2.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                      propTypeFilter === opt.value
                        ? 'bg-indigo-600 text-white font-semibold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Same-Game Legs Switch */}
            <Tooltip>
              <TooltipTrigger asChild>
                <label className="inline-flex items-center gap-2 h-[34px] cursor-pointer select-none">
                  <Switch
                    checked={allowSameGame || selectedGames.length === 1}
                    disabled={selectedGames.length === 1}
                    onCheckedChange={checked => {
                      setAllowSameGame(checked);
                      if (candidatePool.length > 0) {
                        runGenerate({ allowSameGame: checked, keepLocks: true, preferRandomness: false });
                      }
                    }}
                    className="scale-[0.82] origin-center data-[state=checked]:bg-indigo-600 data-[state=unchecked]:bg-slate-700"
                    aria-label="Same-Game Legs"
                  />
                  <span className="text-xs font-medium text-slate-300 whitespace-nowrap">
                    Same-Game Legs
                  </span>
                </label>
              </TooltipTrigger>
              <TooltipContent
                side="top"
                className="bg-slate-900 border-slate-700 text-slate-200 text-[11px] px-2.5 py-1.5"
              >
                {selectedGames.length === 1
                  ? 'Automatically on when filtering to a single game.'
                  : 'Allow multiple picks from the same game.'}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </section>

      {/* Main Output Area */}
      <div className="max-w-3xl mx-auto space-y-3">
        {/* Missing Cached Props Warning for Selected Games (always visible even when another game has props) */}
        {!isInitialLoading && selectedGames.length > 0 && missingPropsGames.length > 0 && (
          <div className="rounded-xl border border-amber-500/30 bg-[#0f121b] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p className="text-xs text-slate-200 leading-relaxed">
                No cached props loaded for:{' '}
                <span className="font-semibold text-white">
                  {missingPropsGames.map(g => `${getTeamAbbrev(g.awayTeam)} @ ${getTeamAbbrev(g.homeTeam)}`).join(', ')}
                </span>
              </p>
            </div>
            <button
              type="button"
              disabled={fetchingGameProps}
              onClick={() => handleLoadMissingProps(missingPropsGames)}
              className="h-7 px-2.5 rounded-md border border-indigo-500/50 bg-indigo-600/15 hover:bg-indigo-600 text-indigo-200 hover:text-white text-[11px] font-semibold transition-colors whitespace-nowrap inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
            >
              {fetchingGameProps && <Loader2 className="w-3 h-3 animate-spin" />}
              Fetch Missing Props
            </button>
          </div>
        )}

        {/* Inline Smart Fallback Notice */}
        {matchResult && matchResult.fallbackReason && (
          <div className="rounded-xl border border-amber-500/30 bg-[#0f121b] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p className="text-xs text-slate-200 leading-relaxed">
                {matchResult.fallbackReason}
              </p>
            </div>
            {matchResult.fallbackActions.length > 0 && (
              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                {matchResult.fallbackActions.map((action, i) => (
                  <button
                    key={`${action.type}-${i}`}
                    type="button"
                    onClick={() => handleFallbackAction(action)}
                    className="h-7 px-2.5 rounded-md border border-indigo-500/50 bg-indigo-600/15 hover:bg-indigo-600 text-indigo-200 hover:text-white text-[11px] font-semibold tabular-nums transition-colors whitespace-nowrap"
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Loading / Empty / Slip List */}
        {isInitialLoading || (gamesWithPropsCount > 0 && candidatePool.length === 0 && trendsLoading) ? (
          <div className="rounded-xl border border-slate-800/90 bg-[#0f121b] py-16 flex flex-col items-center justify-center gap-3 text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
            <p className="text-xs">
              {trendsLoading
                ? `Evaluating L5/L10 hit rates (${trendsProgress.done}/${trendsProgress.total})...`
                : 'Loading upcoming props...'}
            </p>
          </div>
        ) : propsLoadError ? (
          <div className="rounded-xl border border-red-500/30 bg-[#0f121b] py-12 px-6 text-center space-y-2">
            <div className="inline-flex items-center gap-2 text-sm font-medium text-red-400">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{propsLoadError}</span>
            </div>
          </div>
        ) : gamesWithPropsCount === 0 ? (
          <div className="rounded-xl border border-slate-800/90 bg-[#0f121b] py-14 px-6 text-center space-y-3">
            <p className="text-sm font-medium text-slate-200">
              No cached player props found for upcoming games.
            </p>
            {missingPropsGames.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={fetchingGameProps}
                onClick={() => handleLoadMissingProps(missingPropsGames)}
                className="border-slate-700 bg-[#141824] hover:bg-indigo-600 hover:border-indigo-500 text-slate-200 hover:text-white text-xs h-8"
              >
                {fetchingGameProps && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
                Fetch Props for Upcoming Games
              </Button>
            )}
          </div>
        ) : currentLegs.length === 0 ? (
          <div className="rounded-xl border border-slate-800/90 bg-[#0f121b] py-14 px-6 text-center space-y-3">
            <p className="text-sm font-medium text-slate-300">
              No qualifying legs matched the current filters.
            </p>
            <div className="flex items-center justify-center gap-2 flex-wrap">
              {hitRateFilter !== '4/5+' && (
                <button
                  type="button"
                  onClick={() => {
                    setHitRateFilter('4/5+');
                    runGenerate({ hitRateFilter: '4/5+', keepLocks: false });
                  }}
                  className="h-8 px-3 rounded-lg border border-indigo-500/50 bg-indigo-600/15 hover:bg-indigo-600 text-indigo-200 hover:text-white text-xs font-semibold transition-colors"
                >
                  Relax to 4+ of 5
                </button>
              )}
              {selectedMarket !== 'all' && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMarket('all');
                    runGenerate({ selectedMarket: 'all', keepLocks: false });
                  }}
                  className="h-8 px-3 rounded-lg border border-slate-700 bg-[#141824] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors"
                >
                  Reset Markets
                </button>
              )}
              {missingPropsGames.length > 0 && selectedGames.length > 0 && (
                <button
                  type="button"
                  disabled={fetchingGameProps}
                  onClick={() => handleLoadMissingProps(missingPropsGames)}
                  className="h-8 px-3 rounded-lg border border-slate-700 bg-[#141824] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors inline-flex items-center gap-1.5"
                >
                  {fetchingGameProps && <Loader2 className="w-3 h-3 animate-spin" />}
                  Fetch Selected Game Props
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-800/90 bg-[#0f121b] overflow-hidden">
            {/* List Header */}
            <div className="px-4 sm:px-5 py-2.5 bg-[#121622] border-b border-slate-800/80 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs flex-wrap">
                <span className="font-semibold text-white tabular-nums">
                  {currentLegs.length}-Leg Trend Parlay
                </span>
                {matchResult && (
                  <span
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border tabular-nums ${
                      matchResult.withinTolerance
                        ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
                        : 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                    }`}
                  >
                    {matchResult.withinTolerance ? 'On Target' : 'Closest'}
                  </span>
                )}
                {matchResult?.evRelaxedNote && (
                  <span className="text-[11px] text-slate-400">
                    {matchResult.evRelaxedNote}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-slate-500 tabular-nums">
                Target {targetMultiplier.toFixed(2)}x
              </span>
            </div>

            {/* Leg Rows */}
            <div className="divide-y divide-slate-800/70">
              {currentLegs.map((leg, idx) => {
                const isLocked = lockedIds.has(leg.id);
                const isExpanded = expandedLegId === leg.id;
                const teamBadge = leg.meta?.teamAbbr || '';
                const hitLabel = getHitRatePillText(leg, hitRateFilter);

                return (
                  <div key={leg.id}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setExpandedLegId(isExpanded ? null : leg.id)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setExpandedLegId(isExpanded ? null : leg.id);
                        }
                      }}
                      className={`px-4 sm:px-5 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                        isLocked
                          ? 'bg-indigo-500/[0.04] border-l-2 border-l-indigo-500 pl-[14px] sm:pl-[18px]'
                          : isExpanded
                            ? 'bg-slate-900/40'
                            : 'hover:bg-slate-900/30'
                      }`}
                    >
                      {/* Left: Jersey Icon + Team Badge + Player & Prop + Matchup */}
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <JerseyBadge meta={leg.meta} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {teamBadge && (
                              <span className="text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-slate-800/90 border border-slate-700/70 text-slate-300 leading-none shrink-0">
                                {teamBadge}
                              </span>
                            )}
                            <span className="text-sm font-semibold text-slate-100 truncate">
                              {leg.playerName}
                            </span>
                            <span className="text-slate-600 text-xs">•</span>
                            <span className="text-sm font-medium text-indigo-300 truncate">
                              {leg.displayProp}
                            </span>
                            {leg.isAlt && (
                              <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25 leading-none shrink-0">
                                ALT
                              </span>
                            )}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span
                                  className="inline-flex items-center gap-0.5 shrink-0 text-slate-500 hover:text-indigo-400 transition-colors"
                                  aria-label="View last 10 game log"
                                >
                                  <BarChart3
                                    className={`w-3.5 h-3.5 transition-colors ${
                                      isExpanded ? 'text-indigo-400' : 'text-slate-500'
                                    }`}
                                  />
                                  <ChevronDown
                                    className={`w-3 h-3 transition-transform duration-150 ${
                                      isExpanded ? 'rotate-180 text-indigo-400' : 'text-slate-600'
                                    }`}
                                  />
                                </span>
                              </TooltipTrigger>
                              <TooltipContent
                                side="top"
                                className="bg-slate-900 border-slate-700 text-slate-200 text-[11px] px-2 py-1"
                              >
                                View last 10
                              </TooltipContent>
                            </Tooltip>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                            {leg.matchup}
                            <span className="mx-1.5 text-slate-700">·</span>
                            {leg.sport}
                          </div>
                        </div>
                      </div>

                      {/* Right: EV Pill | Hit-Rate Pill | Odds | Lock | Swap */}
                      <div
                        className="flex items-center gap-2 shrink-0"
                        onClick={e => e.stopPropagation()}
                      >
                        {leg.evPercent >= EV_THRESHOLD_GOOD && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold tabular-nums bg-emerald-500/10 text-emerald-400 whitespace-nowrap cursor-help">
                                +{leg.evPercent.toFixed(1)}% EV
                              </span>
                            </TooltipTrigger>
                            <TooltipContent
                              side="top"
                              className="max-w-xs bg-slate-900 border-slate-700 text-slate-200 text-[11px] px-2.5 py-1.5 leading-snug"
                            >
                              {formatEvTooltip(leg)}
                            </TooltipContent>
                          </Tooltip>
                        )}

                        <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium tabular-nums bg-white/[0.04] text-slate-300 border border-white/10 whitespace-nowrap">
                          {hitLabel}
                        </span>

                        <span className="min-w-[52px] text-right text-xs font-mono font-semibold tabular-nums text-indigo-400">
                          {formatOdds(leg.odds)}
                        </span>

                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              onClick={() => toggleLock(leg.id)}
                              aria-label={isLocked ? `Unlock ${leg.playerName}` : `Lock ${leg.playerName}`}
                              aria-pressed={isLocked}
                              className={`w-7 h-7 rounded-md border flex items-center justify-center transition-colors ${
                                isLocked
                                  ? 'bg-indigo-600 border-indigo-400 text-white shadow-sm shadow-indigo-500/20'
                                  : 'bg-[#141824] border-slate-700/70 text-slate-400 hover:text-white hover:border-slate-500'
                              }`}
                            >
                              {isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                            </button>
                          </TooltipTrigger>
                          <TooltipContent
                            side="top"
                            className="bg-slate-900 border-slate-700 text-slate-200 text-[11px] px-2 py-1"
                          >
                            {isLocked ? 'Unlock leg' : 'Lock leg'}
                          </TooltipContent>
                        </Tooltip>

                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              onClick={() => handleSwapLeg(idx)}
                              aria-label={`Swap ${leg.playerName}`}
                              className="w-7 h-7 rounded-md border border-slate-700/70 bg-[#141824] text-slate-400 hover:text-white hover:border-indigo-500/80 hover:bg-indigo-500/10 flex items-center justify-center transition-colors"
                            >
                              <ArrowLeftRight className="w-3.5 h-3.5" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent
                            side="top"
                            className="bg-slate-900 border-slate-700 text-slate-200 text-[11px] px-2 py-1"
                          >
                            Swap leg
                          </TooltipContent>
                        </Tooltip>
                      </div>
                    </div>

                    {/* Mobile hit-rate & EV strip when narrow */}
                    <div className="sm:hidden px-4 pb-2.5 -mt-1 flex items-center gap-2 flex-wrap">
                      {leg.evPercent >= EV_THRESHOLD_GOOD && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold tabular-nums bg-emerald-500/10 text-emerald-400 whitespace-nowrap">
                              +{leg.evPercent.toFixed(1)}% EV
                            </span>
                          </TooltipTrigger>
                          <TooltipContent
                            side="top"
                            className="max-w-xs bg-slate-900 border-slate-700 text-slate-200 text-[11px] px-2.5 py-1.5 leading-snug"
                          >
                            {formatEvTooltip(leg)}
                          </TooltipContent>
                        </Tooltip>
                      )}
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-medium tabular-nums bg-white/[0.04] text-slate-300 border border-white/10">
                        {hitLabel}
                      </span>
                    </div>

                    {/* Expandable Inline L5/L10 Bar Chart */}
                    {isExpanded && (
                      <div className="border-t border-slate-800/70">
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
                          defaultGameCount={hitRateFilter === '8/10+' ? 10 : 5}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Slip Footer */}
            <div className="px-4 sm:px-5 py-3.5 bg-[#121622] border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-baseline gap-2.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Combined
                </span>
                <span className="text-xl font-bold font-mono tabular-nums text-white">
                  {combinedDecimalDisplay}x
                </span>
                <span className="text-xs text-slate-400 tabular-nums">
                  {payoutExample}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={unlockedCount === 0}
                  onClick={() => runGenerate({ keepLocks: true, preferRandomness: true })}
                  className="h-9 px-3.5 border-slate-700/80 bg-[#0f121b] hover:bg-slate-800 text-slate-200 hover:text-white text-xs font-medium rounded-lg"
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                  Reroll Unlocked
                </Button>

                <Button
                  type="button"
                  size="sm"
                  onClick={handleAddAllToSlip}
                  className="h-9 px-4 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg"
                >
                  <Plus className="w-3.5 h-3.5 mr-1.5" />
                  Add All to Slip
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Expandable Qualifying Props Pool (shows ALL qualifying legs matching current filters) */}
        {!isInitialLoading && qualifyingCandidates.length > 0 && (
          <div className="rounded-xl border border-slate-800/90 bg-[#0f121b] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowQualifyingPool(v => !v)}
              className="w-full px-4 sm:px-5 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-900/40 transition-colors"
            >
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-slate-200">
                  All Qualifying Props
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-800/90 border border-slate-700/70 text-[11px] font-mono text-indigo-300 tabular-nums">
                  {qualifyingCandidates.length}
                </span>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-slate-500 transition-transform duration-150 ${
                  showQualifyingPool ? 'rotate-180 text-indigo-400' : ''
                }`}
              />
            </button>

            {showQualifyingPool && (
              <div className="border-t border-slate-800/80 max-h-96 overflow-y-auto divide-y divide-slate-800/60">
                {qualifyingCandidates.map(c => {
                  const onSlip = currentLegs.some(l => l.id === c.id);
                  const hitLabel = getHitRatePillText(c, hitRateFilter);
                  return (
                    <div
                      key={c.id}
                      className={`px-4 sm:px-5 py-2.5 flex items-center justify-between gap-3 ${
                        onSlip ? 'bg-indigo-500/[0.06]' : 'hover:bg-slate-900/30'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <JerseyBadge meta={c.meta} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {c.meta?.teamAbbr && (
                              <span className="text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-slate-800/90 border border-slate-700/70 text-slate-300 leading-none">
                                {c.meta.teamAbbr}
                              </span>
                            )}
                            <span className="text-xs font-semibold text-slate-100 truncate">
                              {c.playerName}
                            </span>
                            <span className="text-slate-600 text-[10px]">•</span>
                            <span className="text-xs font-medium text-indigo-300 truncate">
                              {c.displayProp}
                            </span>
                            {c.isAlt && (
                              <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25 leading-none shrink-0">
                                ALT
                              </span>
                            )}
                            {onSlip && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
                                On Slip
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate mt-0.5">
                            {c.matchup} · {c.sport}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {c.evPercent >= EV_THRESHOLD_GOOD && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold tabular-nums bg-emerald-500/10 text-emerald-400 whitespace-nowrap cursor-help">
                                +{c.evPercent.toFixed(1)}% EV
                              </span>
                            </TooltipTrigger>
                            <TooltipContent
                              side="top"
                              className="max-w-xs bg-slate-900 border-slate-700 text-slate-200 text-[11px] px-2.5 py-1.5 leading-snug"
                            >
                              {formatEvTooltip(c)}
                            </TooltipContent>
                          </Tooltip>
                        )}
                        <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-medium tabular-nums bg-white/[0.04] text-slate-300 border border-white/10 whitespace-nowrap">
                          {hitLabel}
                        </span>
                        <span className="min-w-[46px] text-right text-xs font-mono font-semibold tabular-nums text-indigo-400">
                          {formatOdds(c.odds)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
    </TooltipProvider>
  );
}
