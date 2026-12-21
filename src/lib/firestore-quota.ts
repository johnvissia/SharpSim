import * as fs from 'fs';
import * as path from 'path';

/**
 * Daily Firestore Read / Write / Delete Budget Guard & Circuit Breaker.
 *
 * Designed to stay safely beneath the Firebase Spark (free) tier limits:
 * - 50,000 reads / day  -> default soft cap 35,000
 * - 20,000 writes / day -> default soft cap 12,000
 * - 20,000 deletes / day -> default soft cap 12,000
 *
 * Resets automatically every day at 08:00 UTC (midnight Pacific Time,
 * matching Google Firebase's Firestore daily quota reset).
 *
 * Persists to `.firestore-quota.json` on writable hosts (local dev) and
 * gracefully falls back to in-memory tracking on read-only serverless hosts.
 */

export interface QuotaCounters {
  reads: number;
  writes: number;
  deletes: number;
}

export interface QuotaState {
  quotaDay: string;
  totals: QuotaCounters;
  bySource: Record<string, QuotaCounters>;
  blockedEvents: number;
  lastUpdatedAt: string;
}

export interface QuotaStatus extends QuotaState {
  limits: QuotaCounters;
  remaining: QuotaCounters;
  percentUsed: QuotaCounters;
  resetsAt: string;
}

export class FirestoreQuotaBudgetError extends Error {
  public readonly kind: keyof QuotaCounters;
  public readonly requested: number;
  public readonly used: number;
  public readonly limit: number;
  public readonly source: string;

  constructor(
    kind: keyof QuotaCounters,
    requested: number,
    used: number,
    limit: number,
    source: string
  ) {
    super(
      `Firestore daily ${kind} budget reached (${used}/${limit}, requested ${requested} by ${source}). Serving cached data or pausing until quota reset.`
    );
    this.name = 'FirestoreQuotaBudgetError';
    this.kind = kind;
    this.requested = requested;
    this.used = used;
    this.limit = limit;
    this.source = source;
  }
}

const DEFAULT_MAX_READS = 35_000;
const DEFAULT_MAX_WRITES = 12_000;
const DEFAULT_MAX_DELETES = 12_000;
const RESET_HOUR_UTC = 8; // 00:00 PST (Firebase daily reset)

const QUOTA_FILE = path.join(process.cwd(), '.firestore-quota.json');

function getEnvLimit(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

export function getQuotaLimits(): QuotaCounters {
  return {
    reads: getEnvLimit('FIRESTORE_MAX_DAILY_READS', DEFAULT_MAX_READS),
    writes: getEnvLimit('FIRESTORE_MAX_DAILY_WRITES', DEFAULT_MAX_WRITES),
    deletes: getEnvLimit('FIRESTORE_MAX_DAILY_DELETES', DEFAULT_MAX_DELETES),
  };
}

function getQuotaDayKey(nowMs = Date.now()): string {
  // Shift by -8 hours so the day rolls over at 08:00 UTC
  const shifted = new Date(nowMs - RESET_HOUR_UTC * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function getNextResetIso(nowMs = Date.now()): string {
  const shifted = new Date(nowMs - RESET_HOUR_UTC * 60 * 60 * 1000);
  shifted.setUTCHours(0, 0, 0, 0);
  shifted.setUTCDate(shifted.getUTCDate() + 1);
  return new Date(shifted.getTime() + RESET_HOUR_UTC * 60 * 60 * 1000).toISOString();
}

function createEmptyState(quotaDay: string): QuotaState {
  return {
    quotaDay,
    totals: { reads: 0, writes: 0, deletes: 0 },
    bySource: {},
    blockedEvents: 0,
    lastUpdatedAt: new Date().toISOString(),
  };
}

const GLOBAL_KEY = '__statloqFirestoreQuotaState__';
let diskWritable = true;

interface GlobalQuotaCache {
  state: QuotaState;
  fileMtimeMs: number;
}

function getGlobalCache(): GlobalQuotaCache | null {
  return (globalThis as any)[GLOBAL_KEY] || null;
}

function setGlobalCache(cache: GlobalQuotaCache): void {
  (globalThis as any)[GLOBAL_KEY] = cache;
}

function loadState(): QuotaState {
  const today = getQuotaDayKey();
  const cached = getGlobalCache();

  if (diskWritable) {
    try {
      if (fs.existsSync(QUOTA_FILE)) {
        const stat = fs.statSync(QUOTA_FILE);
        if (cached && cached.state.quotaDay === today && cached.fileMtimeMs === stat.mtimeMs) {
          return cached.state;
        }
        const parsed = JSON.parse(fs.readFileSync(QUOTA_FILE, 'utf8')) as Partial<QuotaState>;
        if (parsed && parsed.quotaDay === today && parsed.totals) {
          const loaded: QuotaState = {
            quotaDay: today,
            totals: {
              reads: Number(parsed.totals.reads || 0),
              writes: Number(parsed.totals.writes || 0),
              deletes: Number(parsed.totals.deletes || 0),
            },
            bySource: parsed.bySource && typeof parsed.bySource === 'object' ? parsed.bySource : {},
            blockedEvents: Number(parsed.blockedEvents || 0),
            lastUpdatedAt: String(parsed.lastUpdatedAt || new Date().toISOString()),
          };
          setGlobalCache({ state: loaded, fileMtimeMs: stat.mtimeMs });
          return loaded;
        }
      }
    } catch {
      // Ignore corrupt file and start clean
    }
  }

  if (cached && cached.state.quotaDay === today) {
    return cached.state;
  }

  const fresh = createEmptyState(today);
  setGlobalCache({ state: fresh, fileMtimeMs: 0 });
  return fresh;
}

function persistState(state: QuotaState): void {
  state.lastUpdatedAt = new Date().toISOString();
  if (!diskWritable) {
    setGlobalCache({ state, fileMtimeMs: 0 });
    return;
  }
  try {
    fs.writeFileSync(QUOTA_FILE, JSON.stringify(state, null, 2), 'utf8');
    const stat = fs.statSync(QUOTA_FILE);
    setGlobalCache({ state, fileMtimeMs: stat.mtimeMs });
  } catch {
    diskWritable = false;
    setGlobalCache({ state, fileMtimeMs: 0 });
  }
}

export function canSpendFirestore(requested: Partial<QuotaCounters>): boolean {
  const state = loadState();
  const limits = getQuotaLimits();
  if ((requested.reads || 0) > 0 && state.totals.reads + (requested.reads || 0) > limits.reads) {
    return false;
  }
  if ((requested.writes || 0) > 0 && state.totals.writes + (requested.writes || 0) > limits.writes) {
    return false;
  }
  if ((requested.deletes || 0) > 0 && state.totals.deletes + (requested.deletes || 0) > limits.deletes) {
    return false;
  }
  return true;
}

export function assertFirestoreBudget(
  requested: Partial<QuotaCounters>,
  source: string
): void {
  const state = loadState();
  const limits = getQuotaLimits();

  const check = (kind: keyof QuotaCounters, amount?: number) => {
    const n = amount || 0;
    if (n > 0 && state.totals[kind] + n > limits[kind]) {
      state.blockedEvents += 1;
      persistState(state);
      throw new FirestoreQuotaBudgetError(kind, n, state.totals[kind], limits[kind], source);
    }
  };

  check('reads', requested.reads);
  check('writes', requested.writes);
  check('deletes', requested.deletes);
}

export function recordFirestoreUsage(
  usage: Partial<QuotaCounters> & { source: string }
): void {
  const reads = Math.max(0, Math.floor(usage.reads || 0));
  const writes = Math.max(0, Math.floor(usage.writes || 0));
  const deletes = Math.max(0, Math.floor(usage.deletes || 0));
  if (reads === 0 && writes === 0 && deletes === 0) return;

  const state = loadState();
  state.totals.reads += reads;
  state.totals.writes += writes;
  state.totals.deletes += deletes;

  const prev = state.bySource[usage.source] || { reads: 0, writes: 0, deletes: 0 };
  state.bySource[usage.source] = {
    reads: prev.reads + reads,
    writes: prev.writes + writes,
    deletes: prev.deletes + deletes,
  };

  persistState(state);
}

export function getFirestoreQuotaStatus(): QuotaStatus {
  const state = loadState();
  const limits = getQuotaLimits();
  const pct = (used: number, limit: number) =>
    limit > 0 ? Math.min(100, Math.round((used / limit) * 1000) / 10) : 0;

  return {
    ...state,
    limits,
    remaining: {
      reads: Math.max(0, limits.reads - state.totals.reads),
      writes: Math.max(0, limits.writes - state.totals.writes),
      deletes: Math.max(0, limits.deletes - state.totals.deletes),
    },
    percentUsed: {
      reads: pct(state.totals.reads, limits.reads),
      writes: pct(state.totals.writes, limits.writes),
      deletes: pct(state.totals.deletes, limits.deletes),
    },
    resetsAt: getNextResetIso(),
  };
}
