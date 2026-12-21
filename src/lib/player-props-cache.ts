import { unstable_cache, revalidateTag } from 'next/cache';
import { db } from '@/lib/firebase';

export const PLAYER_PROPS_CACHE_TAG = 'player-props-upcoming';
export const PLAYER_PROPS_TTL_SECONDS = 300; // 5 minutes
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

let memoryCache: { expiresAt: number; payload: CachedPropsPayload } | null = null;
let inFlightPromise: Promise<CachedPropsPayload> | null = null;

async function fetchUpcomingPropsFromFirestore(): Promise<CachedPropsPayload> {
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

  if (memoryCache && memoryCache.expiresAt > now) {
    return memoryCache.payload;
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = (async () => {
    try {
      const payload = await fetchWithNextCache();
      memoryCache = {
        expiresAt: Date.now() + MEMORY_TTL_MS,
        payload,
      };
      return payload;
    } catch (err) {
      if (memoryCache) {
        return {
          ...memoryCache.payload,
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
  memoryCache = null;
  try {
    revalidateTag(PLAYER_PROPS_CACHE_TAG);
  } catch {
    // Safe no-op outside Next.js request context
  }
}
