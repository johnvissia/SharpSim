'use client';

import { useState, useEffect, useMemo } from 'react';
import { GameCard } from '@/components/dashboard/game-card';
import { useToast } from '@/hooks/use-toast';
import { useFirestore, useUser } from '@/firebase';
import { useProAccess } from '@/hooks/use-pro-access';
import { useRetroLogos } from '@/context/RetroLogosContext';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  where,
  setDoc,
} from 'firebase/firestore';
import type { Game, UserBet, UserProfile } from '@/lib/types';
import { Skeleton } from '@/components/ui/skeleton';
import { Loader, Activity, Star, RefreshCw } from 'lucide-react';
import { GameDetailModal } from '@/components/dashboard/GameDetailModal';
import { useRouter } from 'next/navigation';

const CLIENT_CACHE_TTL_MS = 5 * 60_000; // 5 minutes (server snapshot read is cached & 1 read)
const DASHBOARD_SLATE_STORAGE_KEY = 'statloq_dashboard_slate_v2';
const LOCKED_LINES_STORAGE_KEY = 'statloq_locked_game_lines_v2';
const LEGACY_STORAGE_KEYS = ['statloq_dashboard_slate_v1', 'statloq_locked_game_lines_v1'];
const USER_META_STORAGE_KEY = 'statloq_user_meta_v1';
const LOCKED_LINE_MAX_AGE_MS = 72 * 60 * 60 * 1000; // keep locked lines 72h

interface ClientDashboardCache {
  games: Game[];
  fetchedAt: number;
  serverCachedAt?: string;
}

function clearLegacyDashboardStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    for (const key of LEGACY_STORAGE_KEYS) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

function hasCompleteMoneyline(odds?: Game['odds']): boolean {
  return Boolean(odds && (odds.moneyline?.home !== 0 || odds.moneyline?.away !== 0));
}

interface StoredLockedLine {
  odds?: Game['odds'];
  allOdds?: Game['allOdds'];
  oddsApiId?: string;
  startTime: string;
  lockedAt: number;
}

interface ClientUserMetaCache {
  uid: string;
  favoriteTeams: string[];
  favoriteLeagues: string[];
  activeBetGameIds: string[];
  fetchedAt: number;
}

let clientDashboardCache: ClientDashboardCache | null = null;
let clientDashboardInFlight: Promise<Game[]> | null = null;
let clientUserMetaCache: ClientUserMetaCache | null = null;

function readLockedLinesStore(): Record<string, StoredLockedLine> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LOCKED_LINES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StoredLockedLine>;
    if (!parsed || typeof parsed !== 'object') return {};
    const now = Date.now();
    const clean: Record<string, StoredLockedLine> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const startMs = new Date(v?.startTime || 0).getTime();
      if (
        v &&
        hasCompleteMoneyline(v.odds) &&
        (!Number.isFinite(startMs) || now - startMs <= LOCKED_LINE_MAX_AGE_MS)
      ) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function getGameLineKey(g: Game): string {
  const home = (g.homeTeam?.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const away = (g.awayTeam?.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const day = (g.startTime || '').slice(0, 10);
  return `${g.sport}:${away}:${home}:${day}`;
}

/**
 * Lock discovered lines in localStorage so once a game's line is known,
 * reloads keep that exact line instead of re-fetching or overwriting it.
 */
function mergeAndLockGameLines(incoming: Game[]): Game[] {
  const store = readLockedLinesStore();
  let dirty = false;
  const now = Date.now();

  const merged = incoming.map(game => {
    const key = getGameLineKey(game);
    const locked = store[key] || (game.id ? store[`id:${game.id}`] : undefined);
    const incomingComplete = hasCompleteMoneyline(game.odds);
    const incomingBooks = game.allOdds?.length || 0;
    const lockedBooks = locked?.allOdds?.length || 0;

    // Prefer incoming server odds whenever it upgrades completeness, sportsbook count, or oddsApiId
    const incomingIsBetter =
      incomingComplete &&
      (!locked ||
        !hasCompleteMoneyline(locked.odds) ||
        incomingBooks > lockedBooks ||
        (Boolean(game.oddsApiId) && !locked.oddsApiId));

    if (locked && hasCompleteMoneyline(locked.odds) && !incomingIsBetter) {
      return {
        ...game,
        odds: locked.odds || game.odds,
        allOdds: locked.allOdds && locked.allOdds.length > 0 ? locked.allOdds : game.allOdds,
        oddsApiId: locked.oddsApiId || game.oddsApiId,
      };
    }

    // Only lock complete lines (with non-zero moneyline) so broken fallback stubs never stick
    if (incomingComplete) {
      const entry: StoredLockedLine = {
        odds: game.odds,
        allOdds: game.allOdds,
        oddsApiId: game.oddsApiId,
        startTime: game.startTime,
        lockedAt: now,
      };
      store[key] = entry;
      if (game.id) store[`id:${game.id}`] = entry;
      dirty = true;
    }
    return game;
  });

  if (dirty && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCKED_LINES_STORAGE_KEY, JSON.stringify(store));
    } catch {
      // Ignore storage quota errors
    }
  }
  return merged;
}

function readPersistedDashboardCache(): ClientDashboardCache | null {
  clearLegacyDashboardStorage();
  if (clientDashboardCache) return clientDashboardCache;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(DASHBOARD_SLATE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ClientDashboardCache>;
    if (!Array.isArray(parsed?.games) || typeof parsed?.fetchedAt !== 'number') return null;
    const games = mergeAndLockGameLines(parsed.games);
    clientDashboardCache = { games, fetchedAt: parsed.fetchedAt, serverCachedAt: parsed.serverCachedAt };
    return clientDashboardCache;
  } catch {
    return null;
  }
}

function persistDashboardCache(cache: ClientDashboardCache): void {
  clientDashboardCache = cache;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DASHBOARD_SLATE_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
}

function readPersistedUserMeta(uid: string): ClientUserMetaCache | null {
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(USER_META_STORAGE_KEY);
      if (!raw) {
        clientUserMetaCache = null;
        return null;
      }
      const parsed = JSON.parse(raw) as ClientUserMetaCache;
      if (parsed?.uid === uid && typeof parsed.fetchedAt === 'number') {
        clientUserMetaCache = parsed;
        return parsed;
      }
    } catch {
      // Ignore
    }
  }
  if (clientUserMetaCache && clientUserMetaCache.uid === uid) return clientUserMetaCache;
  return null;
}

function persistUserMeta(meta: ClientUserMetaCache): void {
  clientUserMetaCache = meta;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(USER_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Ignore
  }
}

async function fetchDashboardGamesCached(idToken?: string | null): Promise<ClientDashboardCache> {
  if (!idToken && clientDashboardInFlight) return clientDashboardInFlight.then(games => ({
    games,
    fetchedAt: clientDashboardCache?.fetchedAt || Date.now(),
    serverCachedAt: clientDashboardCache?.serverCachedAt,
  }));

  const headers: Record<string, string> = idToken ? { Authorization: `Bearer ${idToken}` } : {};
  const req = fetch('/api/dashboard', { cache: 'no-store', headers })
    .then(async res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const rawGames: Game[] = Array.isArray(data?.games) ? data.games : [];
      const games = mergeAndLockGameLines(rawGames);
      const cache: ClientDashboardCache = {
        games,
        fetchedAt: Date.now(),
        serverCachedAt: typeof data?.cachedAt === 'string' ? data.cachedAt : undefined,
      };
      // Only persist the public (non-Pro) payload in shared browser localStorage
      if (!idToken) {
        persistDashboardCache(cache);
      } else {
        clientDashboardCache = cache;
      }
      return games;
    })
    .finally(() => {
      if (!idToken) clientDashboardInFlight = null;
    });
  if (!idToken) clientDashboardInFlight = req;
  const games = await req;
  return {
    games,
    fetchedAt: clientDashboardCache?.fetchedAt || Date.now(),
    serverCachedAt: clientDashboardCache?.serverCachedAt,
  };
}

function formatRelativeAge(iso?: string): string {
  if (!iso) return '';
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const diffMin = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function extractActiveBetGameIds(bets: UserBet[]): string[] {
  const gameIds = new Set<string>();
  bets.forEach(bet => {
    if (bet.betType === 'parlay' && Array.isArray(bet.legs)) {
      bet.legs.forEach(leg => {
        if (leg.gameId) gameIds.add(leg.gameId);
      });
    } else if (bet.gameId) {
      if (bet.gameId.includes(',')) {
        bet.gameId.split(',').forEach(id => {
          if (id) gameIds.add(id);
        });
      } else {
        gameIds.add(bet.gameId);
      }
    }
  });
  return Array.from(gameIds);
}

export default function DashboardPage() {
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedConference, setSelectedConference] = useState('All');
  const [selectedSoccerLeague, setSelectedSoccerLeague] = useState('All');
  const [selectedGame, setSelectedGame] = useState<Game | null>(null);
  const [selectedDateOffset, setSelectedDateOffset] = useState(0);

  // Seed directly from module-level client memory cache for instant repeat navigation
  const [mergedGames, setMergedGames] = useState<Game[]>(() => clientDashboardCache?.games || []);
  const [isLoadingGames, setIsLoadingGames] = useState<boolean>(() => !clientDashboardCache);
  const [isRefreshingGames, setIsRefreshingGames] = useState<boolean>(false);
  const [serverCachedAt, setServerCachedAt] = useState<string | undefined>(
    () => clientDashboardCache?.serverCachedAt
  );

  const [favoriteTeams, setFavoriteTeams] = useState<string[]>(() => clientUserMetaCache?.favoriteTeams || []);
  const [profileFavoriteLeagues, setProfileFavoriteLeagues] = useState<string[] | null>(
    () => (Array.isArray(clientUserMetaCache?.favoriteLeagues) ? clientUserMetaCache!.favoriteLeagues : null)
  );
  const [activeBetGameIdsArray, setActiveBetGameIdsArray] = useState<string[]>(
    () => clientUserMetaCache?.activeBetGameIds || []
  );
  const [localFavoriteLeagues, setLocalFavoriteLeagues] = useState<string[]>([]);

  const firestore = useFirestore();
  const { user, isUserLoading } = useUser();
  const { isPro } = useProAccess();
  const { getTeamLogo } = useRetroLogos();
  const router = useRouter();
  const { toast } = useToast();

  const dateOptions = useMemo(() => {
    const options = [];
    for (let i = -1; i <= 1; i++) {
      const d = new Date();
      d.setDate(d.getDate() + i);
      const shortDate = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const label = i === 0 ? 'Today' : shortDate;
      options.push({
        offset: i,
        label,
        dayName: d.toLocaleDateString('en-US', { weekday: 'short' }),
        dateNum: d.getDate(),
        fullDate: d.toLocaleDateString('en-CA'),
      });
    }
    return options;
  }, []);

  useEffect(() => {
    if (!isUserLoading && !user) {
      router.push('/login');
    }
  }, [user, isUserLoading, router]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('statloq_favorite_leagues');
      if (saved) {
        setLocalFavoriteLeagues(JSON.parse(saved));
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Load shared dashboard slate from localStorage first (instant render + locked lines).
  // Uses a 60s refresh window when a game should be live (0 Firestore reads on server!),
  // and 15m otherwise.
  useEffect(() => {
    let cancelled = false;
    const now = Date.now();
    const persisted = readPersistedDashboardCache();
    const hasActiveGame = Boolean(
      persisted?.games?.some(g => {
        if (g.completed || g.statusState === 'post') return false;
        const startMs = new Date(g.startTime || '').getTime();
        return Number.isFinite(startMs) && startMs <= now + 5 * 60_000 && now - startMs <= 4.5 * 60 * 60_000;
      })
    );
    const effectiveTtl = hasActiveGame ? 60_000 : CLIENT_CACHE_TTL_MS;
    const isFresh = persisted && now - persisted.fetchedAt < effectiveTtl;

    if (persisted) {
      setMergedGames(persisted.games);
      setServerCachedAt(persisted.serverCachedAt);
      setIsLoadingGames(false);
    }

    if (isFresh) return;

    if (!persisted) {
      setIsLoadingGames(true);
    }

    // When verified Pro, fetch with ID token so server returns `modelPrediction`
    (isPro && user ? user.getIdToken().catch(() => null) : Promise.resolve(null))
      .then(token => fetchDashboardGamesCached(token))
      .then(cache => {
        if (!cancelled) {
          setMergedGames(cache.games);
          setServerCachedAt(cache.serverCachedAt);
        }
      })
      .catch(() => {
        // Keep any cached games displayed on transient failure
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingGames(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isPro, user]);

  // If user becomes verified Pro while viewing cached public slate, fetch Pro payload once
  useEffect(() => {
    if (!isPro || !user) return;
    let cancelled = false;
    user
      .getIdToken()
      .then(token => fetchDashboardGamesCached(token))
      .then(cache => {
        if (!cancelled) {
          setMergedGames(cache.games);
          setServerCachedAt(cache.serverCachedAt);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isPro, user]);

  const handleManualRefresh = () => {
    if (isRefreshingGames) return;
    setIsRefreshingGames(true);
    (isPro && user ? user.getIdToken().catch(() => null) : Promise.resolve(null))
      .then(token => fetchDashboardGamesCached(token))
      .then(cache => {
        setMergedGames(cache.games);
        setServerCachedAt(cache.serverCachedAt);
      })
      .catch(() => {
        toast({
          title: 'Refresh failed',
          description: 'Could not reload latest odds right now.',
          variant: 'destructive',
        });
      })
      .finally(() => setIsRefreshingGames(false));
  };

  // Load lightweight user-specific metadata separately (cached 15m in localStorage, strict .limit(10) on pending bets, no onSnapshot)
  useEffect(() => {
    if (!user || !firestore) return;

    const now = Date.now();
    const cachedMeta = readPersistedUserMeta(user.uid);
    if (cachedMeta) {
      setFavoriteTeams(cachedMeta.favoriteTeams);
      setProfileFavoriteLeagues(cachedMeta.favoriteLeagues);
      setActiveBetGameIdsArray(cachedMeta.activeBetGameIds);
      if (now - cachedMeta.fetchedAt < CLIENT_CACHE_TTL_MS) {
        return;
      }
    }

    let cancelled = false;

    const userDocPromise = getDoc(doc(firestore, 'users', user.uid))
      .then(snap => (snap.exists() ? (snap.data() as UserProfile) : null))
      .catch(() => null);

    const pendingBetsPromise = getDocs(
      query(
        collection(firestore, 'users', user.uid, 'bets'),
        where('status', '==', 'pending'),
        limit(10)
      )
    )
      .then(snap => snap.docs.map(d => ({ ...(d.data() as UserBet), id: d.id })))
      .catch(() => [] as UserBet[]);

    Promise.all([userDocPromise, pendingBetsPromise]).then(([profile, pendingBets]) => {
      if (cancelled) return;
      const favTeams = profile?.favoriteTeams || [];
      const favLeagues = Array.isArray(profile?.favoriteLeagues) ? profile.favoriteLeagues : [];
      const betGameIds = extractActiveBetGameIds(pendingBets);

      persistUserMeta({
        uid: user.uid,
        favoriteTeams: favTeams,
        favoriteLeagues: favLeagues,
        activeBetGameIds: betGameIds,
        fetchedAt: Date.now(),
      });

      setFavoriteTeams(favTeams);
      setProfileFavoriteLeagues(favLeagues);
      setLocalFavoriteLeagues(favLeagues);
      try {
        localStorage.setItem('statloq_favorite_leagues', JSON.stringify(favLeagues));
      } catch {
        // Ignore storage errors
      }
      setActiveBetGameIdsArray(betGameIds);
    });

    return () => {
      cancelled = true;
    };
  }, [user, firestore]);

  const activeBetGameIds = useMemo(() => new Set(activeBetGameIdsArray), [activeBetGameIdsArray]);

  const SOCCER_LEAGUES = useMemo(() => ['EPL', 'MLS', 'UCL'], []);

  const favoriteLeagues = useMemo(
    () => (profileFavoriteLeagues !== null ? profileFavoriteLeagues : localFavoriteLeagues),
    [profileFavoriteLeagues, localFavoriteLeagues]
  );

  const isLeagueFavorited = (league: string): boolean => {
    if (league === 'Soccer') {
      return favoriteLeagues.includes('Soccer') || SOCCER_LEAGUES.some(s => favoriteLeagues.includes(s));
    }
    return favoriteLeagues.includes(league) || (SOCCER_LEAGUES.includes(league) && favoriteLeagues.includes('Soccer'));
  };

  const handleToggleFavoriteLeague = async (league: string, e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const isCurrentlyFavorite = isLeagueFavorited(league);
    let updated: string[];
    if (league === 'Soccer') {
      updated = isCurrentlyFavorite
        ? favoriteLeagues.filter(l => l !== 'Soccer' && !SOCCER_LEAGUES.includes(l))
        : Array.from(new Set([...favoriteLeagues.filter(l => l !== 'Soccer'), ...SOCCER_LEAGUES]));
    } else if (isCurrentlyFavorite) {
      // If 'Soccer' was previously saved as a wildcard, expand it to the remaining soccer leagues
      const base =
        SOCCER_LEAGUES.includes(league) && favoriteLeagues.includes('Soccer')
          ? Array.from(new Set([...favoriteLeagues.filter(l => l !== 'Soccer'), ...SOCCER_LEAGUES]))
          : favoriteLeagues;
      updated = base.filter(l => l !== league);
    } else {
      updated = Array.from(new Set([...favoriteLeagues, league]));
    }

    setLocalFavoriteLeagues(updated);
    setProfileFavoriteLeagues(updated);
    if (user) {
      persistUserMeta({
        uid: user.uid,
        favoriteTeams,
        favoriteLeagues: updated,
        activeBetGameIds: activeBetGameIdsArray,
        fetchedAt: Date.now(),
      });
    }

    try {
      localStorage.setItem('statloq_favorite_leagues', JSON.stringify(updated));
    } catch {
      // Ignore storage errors
    }

    toast({
      title: isCurrentlyFavorite ? 'Removed from Favorites' : 'Added to Favorites',
      description: isCurrentlyFavorite
        ? `${league} removed from your favorite leagues.`
        : `${league} is now in your favorite leagues!`,
    });

    if (user && firestore) {
      try {
        const userRef = doc(firestore, 'users', user.uid);
        await setDoc(userRef, { favoriteLeagues: updated }, { merge: true });
      } catch (err) {
        console.warn('Failed to update favoriteLeagues in Firestore:', err);
      }
    }
  };

  const filteredAndSortedGames = useMemo(() => {
    const now = new Date();
    const staleCutoff = now.getTime() - 12 * 60 * 60 * 1000;
    const selectedDay = dateOptions.find(o => o.offset === selectedDateOffset);
    const todayStr = now.toLocaleDateString('en-CA');

    return mergedGames
      .filter(game => {
        if (selectedCategory === 'Favorites') {
          const isFavTeam =
            favoriteTeams.includes(game.homeTeam.name) || favoriteTeams.includes(game.awayTeam.name);
          const isFavLeague = isLeagueFavorited(game.sport);
          if (!isFavTeam && !isFavLeague) return false;
        } else if (selectedCategory !== 'All') {
          if (selectedCategory === 'Soccer') {
            if (!['EPL', 'MLS', 'UCL'].includes(game.sport)) return false;
            if (selectedSoccerLeague !== 'All' && game.sport !== selectedSoccerLeague) return false;
          } else if (game.sport !== selectedCategory) {
            return false;
          }
        }

        if (selectedCategory === 'NCAAM' && selectedConference !== 'All') {
          if (
            game.homeTeam.conference !== selectedConference &&
            game.awayTeam.conference !== selectedConference
          ) {
            return false;
          }
        }

        const gameDate = new Date(game.startTime);
        const gameDateStr = gameDate.toLocaleDateString('en-CA');
        if (selectedDay && gameDateStr !== selectedDay.fullDate) {
          return false;
        }

        if (game.statusState === 'in') return true;
        if (selectedDateOffset === 0 && gameDate.getTime() < staleCutoff) return false;

        return true;
      })
      .sort((a, b) => {
        const isFavA =
          isLeagueFavorited(a.sport) ||
          favoriteTeams.includes(a.homeTeam.name) ||
          favoriteTeams.includes(a.awayTeam.name);
        const isPriorityFavA = isFavA && new Date(a.startTime).toLocaleDateString('en-CA') === todayStr;

        const isFavB =
          isLeagueFavorited(b.sport) ||
          favoriteTeams.includes(b.homeTeam.name) ||
          favoriteTeams.includes(b.awayTeam.name);
        const isPriorityFavB = isFavB && new Date(b.startTime).toLocaleDateString('en-CA') === todayStr;

        if (isPriorityFavA !== isPriorityFavB) return isPriorityFavA ? -1 : 1;

        const aHasBet = !!a.oddsApiId && activeBetGameIds.has(a.oddsApiId);
        const bHasBet = !!b.oddsApiId && activeBetGameIds.has(b.oddsApiId);
        if (aHasBet !== bHasBet) return aHasBet ? -1 : 1;

        const statusOrder: Record<string, number> = { in: 1, pre: 2, post: 3 };
        const aStatus = a.statusState ?? 'pre';
        const bStatus = b.statusState ?? 'pre';
        const aOrder = statusOrder[aStatus] || 4;
        const bOrder = statusOrder[bStatus] || 4;
        if (aOrder !== bOrder) return aOrder - bOrder;

        if (aStatus === 'post') {
          return new Date(b.startTime).getTime() - new Date(a.startTime).getTime();
        }
        return new Date(a.startTime).getTime() - new Date(b.startTime).getTime();
      })
      .map(game => {
        const homeLogo = getTeamLogo(game.homeTeam.name, game.sport, game.homeTeam.logo);
        const awayLogo = getTeamLogo(game.awayTeam.name, game.sport, game.awayTeam.logo);
        if (homeLogo === game.homeTeam.logo && awayLogo === game.awayTeam.logo) return game;
        return {
          ...game,
          homeTeam: { ...game.homeTeam, logo: homeLogo },
          awayTeam: { ...game.awayTeam, logo: awayLogo },
        };
      });
  }, [
    mergedGames,
    selectedCategory,
    selectedConference,
    selectedSoccerLeague,
    activeBetGameIds,
    favoriteTeams,
    favoriteLeagues,
    selectedDateOffset,
    dateOptions,
    getTeamLogo,
  ]);

  const groupedGames = useMemo(() => {
    const groups: Record<string, Game[]> = {};
    filteredAndSortedGames.forEach(game => {
      if (!groups[game.sport]) groups[game.sport] = [];
      groups[game.sport].push(game);
    });
    return Object.entries(groups).sort(([a], [b]) => {
      const aFav = favoriteLeagues.includes(a);
      const bFav = favoriteLeagues.includes(b);
      if (aFav !== bFav) return aFav ? -1 : 1;
      return a.localeCompare(b);
    });
  }, [filteredAndSortedGames, favoriteLeagues]);

  useEffect(() => {
    if (selectedGame) {
      const refreshed = filteredAndSortedGames.find(g => g.id === selectedGame.id);
      if (refreshed && refreshed !== selectedGame) {
        setSelectedGame(refreshed);
      }
    }
  }, [filteredAndSortedGames, selectedGame]);

  if (isUserLoading || !user) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 text-center h-64">
        <Loader className="h-12 w-12 animate-spin text-brand-500" />
        <h2 className="text-xl font-semibold text-foreground">Redirecting to login...</h2>
        <p className="text-muted-foreground">Please log in to view the dashboard.</p>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-col gap-6 w-full">
        {/* Single Clean Toolbar: Sport Tabs (Left) + Inline Date Switcher (Right) */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
          <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar bg-slate-900/80 p-1 border border-slate-800 rounded-lg w-fit max-w-full">
            {['All', 'Favorites', 'NBA', 'NCAAM', 'MLB', 'NHL', 'NFL', 'Soccer'].map(sport => {
              const isFav = isLeagueFavorited(sport);
              const isSelected = selectedCategory === sport;
              const isSpecial = sport === 'All' || sport === 'Favorites';

              return (
                <div key={sport} className="group relative inline-flex items-center shrink-0">
                  <button
                    type="button"
                    onClick={() => setSelectedCategory(sport)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                      !isSpecial ? (isFav ? 'pr-6' : 'group-hover:pr-6') : ''
                    } ${
                      isSelected
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                    }`}
                  >
                    <span>{sport}</span>
                  </button>
                  {!isSpecial && (
                    <button
                      type="button"
                      title={isFav ? `Remove ${sport} from favorites` : `Favorite ${sport}`}
                      onClick={e => handleToggleFavoriteLeague(sport, e)}
                      className={`absolute right-1 top-1/2 -translate-y-1/2 p-0.5 transition-opacity ${
                        isFav ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      <Star
                        className={`w-3 h-3 transition-colors ${
                          isFav
                            ? isSelected
                              ? 'fill-indigo-200 text-indigo-200'
                              : 'fill-amber-400 text-amber-400'
                            : isSelected
                              ? 'text-indigo-200 hover:text-white'
                              : 'text-slate-500 hover:text-amber-400'
                        }`}
                      />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Compact Inline Segmented Date Switcher + Lines Freshness Indicator */}
          <div className="flex items-center gap-2 shrink-0">
            {serverCachedAt && (
              <span
                title={`Lines updated ${new Date(serverCachedAt).toLocaleString()}`}
                className="text-[11px] text-slate-500 whitespace-nowrap tabular-nums px-1"
              >
                Lines {formatRelativeAge(serverCachedAt)}
              </span>
            )}
            <div className="inline-flex items-center gap-0.5 bg-slate-900/80 p-1 border border-slate-800 rounded-lg w-fit shrink-0">
              {dateOptions.map(opt => (
                <button
                  key={opt.offset}
                  type="button"
                  onClick={() => setSelectedDateOffset(opt.offset)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap tabular-nums ${
                    selectedDateOffset === opt.offset
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {selectedCategory === 'NCAAM' && (
          <div className="inline-flex items-center gap-0.5 overflow-x-auto no-scrollbar bg-slate-900/80 p-1 border border-slate-800 rounded-lg w-fit max-w-full">
            {['All', 'ACC', 'Big 10', 'Big 12', 'SEC'].map(conf => (
              <button
                key={conf}
                type="button"
                onClick={() => setSelectedConference(conf)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  selectedConference === conf
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                }`}
              >
                {conf}
              </button>
            ))}
          </div>
        )}

        {selectedCategory === 'Soccer' && (
          <div className="inline-flex items-center gap-0.5 overflow-x-auto no-scrollbar bg-slate-900/80 p-1 border border-slate-800 rounded-lg w-fit max-w-full">
            {['All', 'EPL', 'MLS', 'UCL'].map(league => {
              const isFav = isLeagueFavorited(league);
              const isSelected = selectedSoccerLeague === league;
              return (
                <div key={league} className="group relative inline-flex items-center shrink-0">
                  <button
                    type="button"
                    onClick={() => setSelectedSoccerLeague(league)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                      league !== 'All' ? (isFav ? 'pr-6' : 'group-hover:pr-6') : ''
                    } ${
                      isSelected
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                    }`}
                  >
                    {league}
                  </button>
                  {league !== 'All' && (
                    <button
                      type="button"
                      title={isFav ? `Remove ${league} from favorites` : `Favorite ${league}`}
                      onClick={e => handleToggleFavoriteLeague(league, e)}
                      className={`absolute right-1 top-1/2 -translate-y-1/2 p-0.5 transition-opacity ${
                        isFav ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      <Star
                        className={`w-3 h-3 transition-colors ${
                          isFav
                            ? isSelected
                              ? 'fill-indigo-200 text-indigo-200'
                              : 'fill-amber-400 text-amber-400'
                            : isSelected
                              ? 'text-indigo-200 hover:text-white'
                              : 'text-slate-500 hover:text-amber-400'
                        }`}
                      />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-col gap-8">
          {isLoadingGames && mergedGames.length === 0 ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-44 w-full rounded-xl bg-slate-900/40" />
              ))}
            </div>
          ) : filteredAndSortedGames.length > 0 ? (
            groupedGames.map(([sport, games]) => (
              <section key={sport} className="space-y-3">
                <div className="flex items-baseline gap-2">
                  <h3 className="text-sm font-semibold text-slate-200 tracking-wide">{sport}</h3>
                  <span className="text-xs text-slate-500 tabular-nums">({games.length})</span>
                </div>

                {games.filter(g => g.statusState === 'in' || g.statusState === 'post').length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3">
                    {games
                      .filter(g => g.statusState === 'in' || g.statusState === 'post')
                      .map(game => (
                        <GameCard
                          key={`${game.id}-${game.homeTeam.name}`}
                          game={game}
                          onGameClick={setSelectedGame}
                          hasActiveBet={!!game.oddsApiId && activeBetGameIds.has(game.oddsApiId)}
                        />
                      ))}
                  </div>
                )}

                {games.filter(g => g.statusState !== 'in' && g.statusState !== 'post').length > 0 && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                    {games
                      .filter(g => g.statusState !== 'in' && g.statusState !== 'post')
                      .map(game => (
                        <GameCard
                          key={`${game.id}-${game.homeTeam.name}`}
                          game={game}
                          onGameClick={setSelectedGame}
                          hasActiveBet={!!game.oddsApiId && activeBetGameIds.has(game.oddsApiId)}
                        />
                      ))}
                  </div>
                )}
              </section>
            ))
          ) : (
            <div className="flex flex-col items-center justify-center py-20 text-center gap-4 bg-slate-900/20 rounded-xl border border-slate-800/80">
              <Activity className="h-10 w-10 text-slate-700" />
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-slate-300">No scheduled games found</h3>
                <p className="text-sm text-slate-500 max-w-[280px]">
                  Try selecting a different date or sport category.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
      <GameDetailModal
        game={selectedGame}
        isOpen={!!selectedGame}
        onClose={() => setSelectedGame(null)}
      />
    </>
  );
}
