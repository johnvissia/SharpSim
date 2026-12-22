import { unstable_cache, revalidateTag } from 'next/cache';
import { db } from '@/lib/firebase';
import { assertFirestoreBudget, recordFirestoreUsage } from '@/lib/firestore-quota';
import { readSnapshot, clearSnapshotMemoryCache } from '@/lib/snapshots';

export const PLAYER_PROPS_CACHE_TAG = 'player-props-upcoming';
export const PLAYER_PROPS_TTL_SECONDS = 900; // 15 minutes (invalidated automatically on write)
const MEMORY_TTL_MS = PLAYER_PROPS_TTL_SECONDS * 1000;

export interface CachedPlayerProp {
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
  updatedAt?: string;
}

export interface CachedPropsPayload {
  props: CachedPlayerProp[];
  cachedAt: string;
  stale?: boolean;
}

const ALT_MARKET_BASE: Record<string, string> = {
  player_points_alternate: 'points',
  player_rebounds_alternate: 'rebounds',
  player_assists_alternate: 'assists',
  player_threes_alternate: 'threes',
  player_pass_yds_alternate: 'pass_yds',
  player_rush_yds_alternate: 'rush_yds',
  player_reception_yds_alternate: 'reception_yds',
  player_tds_over: 'anytime_td',
};

function normalizePropDoc(id: string, raw: Record<string, any>): CachedPlayerProp {
  const rawKey = String(raw.marketKey || raw.market || '');
  const baseKey = (ALT_MARKET_BASE[rawKey] || rawKey.replace(/^player_/, ''))
    .toLowerCase()
    .replace(/\s+/g, '_');

  return {
    id,
    gameId: raw.gameId,
    sport: raw.sport,
    matchup: raw.matchup,
    commenceTime: raw.commenceTime,
    playerId: String(raw.playerId || ''),
    playerName: String(raw.playerName || ''),
    market: baseKey,
    marketKey: rawKey,
    line: Number(raw.line ?? 0),
    overOdds: Number(raw.overOdds ?? 0),
    underOdds:
      raw.underOdds === null || raw.underOdds === undefined ? null : Number(raw.underOdds),
    isAlt: Boolean(raw.isAlt) || rawKey in ALT_MARKET_BASE,
    updatedAt: raw.updatedAt,
  };
}

const PROPS_MEM_CACHE_KEY = '__statloqPlayerPropsMemCache__';
function getMemCache(): { expiresAt: number; payload: CachedPropsPayload } | null {
  return (globalThis as any)[PROPS_MEM_CACHE_KEY] || null;
}
function setMemCache(val: { expiresAt: number; payload: CachedPropsPayload } | null): void {
  (globalThis as any)[PROPS_MEM_CACHE_KEY] = val;
}
let inFlightPromise: Promise<CachedPropsPayload> | null = null;

async function fetchUpcomingPropsFromFirestore(): Promise<CachedPropsPayload> {
  // 1. FAST PATH: Read the single-document `snapshots/player_props` (1 Firestore read vs ~254!)
  try {
    const snap = await readSnapshot<CachedPlayerProp[]>('player_props');
    if (snap && Array.isArray(snap.data)) {
      return {
        props: snap.data,
        cachedAt: snap.updatedAt || new Date().toISOString(),
      };
    }
  } catch {
    // Fall through to legacy query if snapshot is unavailable
  }

  // 2. Fallback: Legacy range query on `player_props` collection
  assertFirestoreBudget({ reads: 250 }, 'player-props-cache');
  const now = Date.now();
  // Match the 48-hour active slate (with a 2h lookback for games just started)
  const minIso = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  const maxIso = new Date(now + 48 * 60 * 60 * 1000).toISOString();

  const snapshot = await db
    .collection('player_props')
    .where('commenceTime', '>=', minIso)
    .where('commenceTime', '<=', maxIso)
    .orderBy('commenceTime')
    .get();

  recordFirestoreUsage({ reads: Math.max(1, snapshot.size), source: 'player-props-cache' });

  const props: CachedPlayerProp[] = [];
  snapshot.forEach(doc => {
    props.push(normalizePropDoc(doc.id, doc.data()));
  });

  return {
    props,
    cachedAt: new Date(now).toISOString(),
  };
}

const fetchWithNextCache = unstable_cache(
  fetchUpcomingPropsFromFirestore,
  [PLAYER_PROPS_CACHE_TAG],
  {
    revalidate: PLAYER_PROPS_TTL_SECONDS,
    tags: [PLAYER_PROPS_CACHE_TAG],
  }
);

/**
 * Fetch upcoming player_props using a shared 5-minute server cache (in-memory + Next.js unstable_cache).
 * Deduplicates concurrent requests and falls back to the last cached payload if Firestore is temporarily unavailable.
 */
export async function getCachedUpcomingPlayerProps(): Promise<CachedPropsPayload> {
  const now = Date.now();

  const cached = getMemCache();
  if (cached && cached.expiresAt > now) {
    return cached.payload;
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = (async () => {
    try {
      const payload = await fetchWithNextCache();
      setMemCache({
        expiresAt: Date.now() + MEMORY_TTL_MS,
        payload,
      });
      return payload;
    } catch (err) {
      const prev = getMemCache();
      if (prev) {
        return {
          ...prev.payload,
          stale: true,
        };
      }
      throw err;
    } finally {
      inFlightPromise = null;
    }
  })();

  return inFlightPromise;
}

export function invalidatePlayerPropsCache(): void {
  setMemCache(null);
  clearSnapshotMemoryCache('player_props');
  try {
    revalidateTag(PLAYER_PROPS_CACHE_TAG);
  } catch {
    // Safe no-op outside Next.js request context
  }
}
