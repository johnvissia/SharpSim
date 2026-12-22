import { db } from '@/lib/firebase';
import { assertFirestoreBudget, canSpendFirestore, recordFirestoreUsage } from '@/lib/firestore-quota';

export type SnapshotName = 'dashboard' | 'player_props' | 'model_predictions';

export interface SnapshotEnvelope<T = any> {
  version: 1;
  name: SnapshotName;
  updatedAt: string;
  count: number;
  byteSize: number;
  data: T;
}

const SNAPSHOT_COLLECTION = 'snapshots';
// Stay well below Firestore's 1 MiB (1,048,576 byte) hard document limit
const MAX_SNAPSHOT_BYTES = 900_000;

const SNAPSHOT_MEM_TTL_MS = 5 * 60 * 1000; // 5-minute fast L1 cache per instance
const SNAPSHOT_GLOBAL_KEY = '__statloqSnapshotCache__';

function getSnapshotMemCache(): Map<string, { expiresAt: number; envelope: SnapshotEnvelope<any> }> {
  if (!(globalThis as any)[SNAPSHOT_GLOBAL_KEY]) {
    (globalThis as any)[SNAPSHOT_GLOBAL_KEY] = new Map();
  }
  return (globalThis as any)[SNAPSHOT_GLOBAL_KEY];
}

/**
 * Read a single-document public feed snapshot (1 Firestore read max, cached in memory for 5m).
 * Returns null if the snapshot document has not been published yet.
 */
export async function readSnapshot<T = any>(
  name: SnapshotName,
  options?: { bypassMemory?: boolean }
): Promise<SnapshotEnvelope<T> | null> {
  const mem = getSnapshotMemCache();
  const now = Date.now();
  const cached = mem.get(name);

  if (!options?.bypassMemory && cached && cached.expiresAt > now) {
    return cached.envelope as SnapshotEnvelope<T>;
  }

  if (!canSpendFirestore({ reads: 1 })) {
    return cached ? (cached.envelope as SnapshotEnvelope<T>) : null;
  }

  const snap = await db.collection(SNAPSHOT_COLLECTION).doc(name).get();
  recordFirestoreUsage({ reads: 1, source: `snapshot:read:${name}` });

  if (!snap.exists) {
    return null;
  }

  const raw = snap.data() as SnapshotEnvelope<T> | undefined;
  if (!raw || raw.data === undefined) {
    return null;
  }

  mem.set(name, { expiresAt: now + SNAPSHOT_MEM_TTL_MS, envelope: raw });
  return raw;
}

/**
 * Write a single-document public feed snapshot (1 Firestore write).
 * Enforces a hard safety cap under Firestore's 1 MB document limit.
 */
export async function writeSnapshot<T = any>(
  name: SnapshotName,
  data: T,
  count: number
): Promise<{ name: SnapshotName; count: number; byteSize: number; updatedAt: string }> {
  const updatedAt = new Date().toISOString();
  const payload: SnapshotEnvelope<T> = {
    version: 1,
    name,
    updatedAt,
    count,
    byteSize: 0,
    data,
  };

  const json = JSON.stringify(payload);
  const byteSize = Buffer.byteLength(json, 'utf8');
  if (byteSize > MAX_SNAPSHOT_BYTES) {
    throw new Error(
      `Snapshot '${name}' payload is ${(byteSize / 1024).toFixed(1)} KB, exceeding safe Firestore limit of ${(MAX_SNAPSHOT_BYTES / 1024).toFixed(0)} KB.`
    );
  }
  // Round-trip through JSON to strip `undefined` properties (Firestore rejects undefined values)
  const sanitizedPayload = JSON.parse(json) as SnapshotEnvelope<T>;
  sanitizedPayload.byteSize = byteSize;

  assertFirestoreBudget({ writes: 1 }, `snapshot:write:${name}`);
  await db.collection(SNAPSHOT_COLLECTION).doc(name).set(sanitizedPayload);
  recordFirestoreUsage({ writes: 1, source: `snapshot:write:${name}` });

  getSnapshotMemCache().set(name, { expiresAt: Date.now() + SNAPSHOT_MEM_TTL_MS, envelope: sanitizedPayload });
  return { name, count, byteSize, updatedAt };
}

export function clearSnapshotMemoryCache(name?: SnapshotName): void {
  const mem = getSnapshotMemCache();
  if (name) mem.delete(name);
  else mem.clear();
}

/**
 * Publish `snapshots/model_predictions` (1 write).
 * Trims oldest graded items only if needed to stay safely below 900 KB.
 */
export async function publishModelPredictionsSnapshot() {
  assertFirestoreBudget({ reads: 1000, writes: 1 }, 'snapshot:publish:model_predictions');
  const snap = await db.collection('model_predictions').orderBy('startTime', 'desc').limit(1000).get();
  recordFirestoreUsage({ reads: Math.max(1, snap.size), source: 'snapshot:publish:model_predictions' });

  let predictions = snap.docs.map(d => ({ id: d.id, ...d.data() }));

  // Keep under Firestore's 1 MB document limit even as history grows
  while (predictions.length > 50) {
    const estBytes = Buffer.byteLength(JSON.stringify(predictions), 'utf8');
    if (estBytes <= MAX_SNAPSHOT_BYTES - 10_000) break;
    predictions = predictions.slice(0, Math.floor(predictions.length * 0.85));
  }

  return writeSnapshot('model_predictions', predictions, predictions.length);
}

/**
 * Publish `snapshots/player_props` (1 write).
 * Captures only the active 48h window so payload stays compact (~105 KB).
 */
export async function publishPlayerPropsSnapshot() {
  const now = Date.now();
  const minIso = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  const maxIso = new Date(now + 48 * 60 * 60 * 1000).toISOString();

  assertFirestoreBudget({ reads: 400, writes: 1 }, 'snapshot:publish:player_props');
  const snap = await db
    .collection('player_props')
    .where('commenceTime', '>=', minIso)
    .where('commenceTime', '<=', maxIso)
    .orderBy('commenceTime')
    .get();
  recordFirestoreUsage({ reads: Math.max(1, snap.size), source: 'snapshot:publish:player_props' });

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

  let props = snap.docs.map(doc => {
    const raw = doc.data() as Record<string, any>;
    const rawKey = String(raw.marketKey || raw.market || '');
    const baseKey = (ALT_MARKET_BASE[rawKey] || rawKey.replace(/^player_/, ''))
      .toLowerCase()
      .replace(/\s+/g, '_');

    return {
      id: doc.id,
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
      underOdds: raw.underOdds === null || raw.underOdds === undefined ? null : Number(raw.underOdds),
      isAlt: Boolean(raw.isAlt) || rawKey in ALT_MARKET_BASE,
      updatedAt: raw.updatedAt,
    };
  });

  while (props.length > 50) {
    const estBytes = Buffer.byteLength(JSON.stringify(props), 'utf8');
    if (estBytes <= MAX_SNAPSHOT_BYTES - 10_000) break;
    props = props.slice(0, Math.floor(props.length * 0.85));
  }

  return writeSnapshot('player_props', props, props.length);
}
