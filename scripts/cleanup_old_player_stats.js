/**
 * scripts/cleanup_old_player_stats.js
 * -----------------------------------
 * Safe, multi-day batched cleanup for `completed_player_stats`.
 *
 * Deletes docs whose `gameDate` is older than `--days` (default: 2),
 * capped at `--limit` docs per run (default: 5,000) so we stay well
 * beneath the Firebase Spark free-tier 20,000 deletes/day limit.
 *
 * At 5,000 docs/day, 48,071 stale docs drain cleanly over ~10 days.
 *
 * Usage:
 *   node scripts/cleanup_old_player_stats.js --dry-run
 *   node scripts/cleanup_old_player_stats.js --limit=5000 --days=2
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
dotenv.config({ path: path.join(process.cwd(), '.env.local') });
const admin = require('firebase-admin');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const limitArg = args.find(a => a.startsWith('--limit='));
const daysArg = args.find(a => a.startsWith('--days='));
const BATCH_LIMIT = Math.min(Math.max(Number(limitArg?.split('=')[1] || 5000), 1), 10000);
const RETENTION_DAYS = Math.max(Number(daysArg?.split('=')[1] || 2), 1);
const CHUNK_SIZE = 400;

let privateKey = process.env.FIREBASE_PRIVATE_KEY || process.env.FIREBASE_ADMIN_PRIVATE_KEY;
if (privateKey) {
  if ((privateKey.startsWith('"') && privateKey.endsWith('"')) || (privateKey.startsWith("'") && privateKey.endsWith("'"))) {
    privateKey = privateKey.slice(1, -1);
  }
  privateKey = privateKey.replace(/\\n/g, '\n');
}

admin.initializeApp({
  credential: admin.credential.cert({
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL || process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
    privateKey,
  }),
});

const db = admin.firestore();

function recordLocalQuota(reads, deletes) {
  const quotaPath = path.join(process.cwd(), '.firestore-quota.json');
  const shifted = new Date(Date.now() - 8 * 60 * 60 * 1000);
  const quotaDay = shifted.toISOString().slice(0, 10);
  let state = {
    quotaDay,
    totals: { reads: 0, writes: 0, deletes: 0 },
    bySource: {},
    blockedEvents: 0,
    lastUpdatedAt: new Date().toISOString(),
  };
  try {
    if (fs.existsSync(quotaPath)) {
      const parsed = JSON.parse(fs.readFileSync(quotaPath, 'utf8'));
      if (parsed && parsed.quotaDay === quotaDay) state = parsed;
    }
    state.totals.reads += reads;
    state.totals.deletes += deletes;
    const prev = state.bySource['cleanup-player-stats:script'] || { reads: 0, writes: 0, deletes: 0 };
    state.bySource['cleanup-player-stats:script'] = {
      reads: prev.reads + reads,
      writes: prev.writes,
      deletes: prev.deletes + deletes,
    };
    state.lastUpdatedAt = new Date().toISOString();
    fs.writeFileSync(quotaPath, JSON.stringify(state, null, 2), 'utf8');
  } catch (e) {
    console.warn('Could not update .firestore-quota.json:', e.message);
  }
}

async function main() {
  const cutoffIso = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  console.log(`Cutoff: gameDate < ${cutoffIso} (retention: ${RETENTION_DAYS}d, batch limit: ${BATCH_LIMIT}, dryRun: ${dryRun})`);

  const beforeSnap = await db.collection('completed_player_stats').where('gameDate', '<', cutoffIso).count().get();
  const beforeCount = beforeSnap.data().count;
  console.log(`Eligible docs before run: ${beforeCount}`);

  if (dryRun || beforeCount === 0) {
    console.log(`Estimated days at ${BATCH_LIMIT}/day: ${Math.ceil(beforeCount / BATCH_LIMIT)}`);
    process.exit(0);
  }

  let deleted = 0;
  let remaining = BATCH_LIMIT;

  while (remaining > 0) {
    const size = Math.min(CHUNK_SIZE, remaining);
    const snap = await db
      .collection('completed_player_stats')
      .where('gameDate', '<', cutoffIso)
      .limit(size)
      .select()
      .get();

    if (snap.empty) break;

    const batch = db.batch();
    for (const doc of snap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();

    deleted += snap.size;
    remaining -= snap.size;
    console.log(`  Deleted ${deleted}/${Math.min(BATCH_LIMIT, beforeCount)}...`);

    if (snap.size < size) break;
  }

  recordLocalQuota(deleted, deleted);

  const afterSnap = await db.collection('completed_player_stats').where('gameDate', '<', cutoffIso).count().get();
  const afterCount = afterSnap.data().count;
  const daysLeft = afterCount > 0 ? Math.ceil(afterCount / BATCH_LIMIT) : 0;

  console.log(`Done! Deleted ${deleted} docs. Remaining old docs: ${afterCount} (~${daysLeft} day(s) left at ${BATCH_LIMIT}/day).`);
  process.exit(0);
}

main().catch(err => {
  console.error('Cleanup error:', err);
  process.exit(1);
});
