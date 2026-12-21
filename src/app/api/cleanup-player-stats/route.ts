import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase';
import { verifyApiAuth } from '@/lib/api-auth';
import { canSpendFirestore, recordFirestoreUsage } from '@/lib/firestore-quota';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const DEFAULT_BATCH_LIMIT = 5_000;
const MAX_BATCH_LIMIT = 10_000;
const DEFAULT_RETENTION_DAYS = 2;
const FIRESTORE_BATCH_SIZE = 400;

/**
 * Batched rolling retention cleanup for `completed_player_stats`.
 * Deletes at most `limit` docs older than `days` (default: 5,000 docs older than 2 days)
 * so we spread deletion safely across multiple days under the Spark 20,000 delete/day limit.
 */
async function handleCleanup(request: NextRequest) {
  const authResult = await verifyApiAuth(request);
  if (!authResult.authorized) {
    return authResult.errorResponse!;
  }

  try {
    const sp = request.nextUrl.searchParams;
    const rawLimit = Number(sp.get('limit') || DEFAULT_BATCH_LIMIT);
    const limit = Math.min(
      Math.max(Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : DEFAULT_BATCH_LIMIT, 1),
      MAX_BATCH_LIMIT
    );
    const rawDays = Number(sp.get('days') || DEFAULT_RETENTION_DAYS);
    const days = Number.isFinite(rawDays) && rawDays >= 1 ? rawDays : DEFAULT_RETENTION_DAYS;
    const dryRun = sp.get('dryRun') === 'true';

    const cutoffIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    if (!dryRun && !canSpendFirestore({ reads: limit, deletes: limit })) {
      return NextResponse.json(
        {
          success: false,
          skipped: true,
          reason: 'Daily Firestore read/delete budget guard prevented cleanup run.',
        },
        { status: 429 }
      );
    }

    let deleted = 0;
    let remainingToDelete = limit;

    if (dryRun) {
      const countSnap = await db
        .collection('completed_player_stats')
        .where('gameDate', '<', cutoffIso)
        .count()
        .get();
      return NextResponse.json({
        success: true,
        dryRun: true,
        cutoffIso,
        eligibleToDelete: countSnap.data().count,
        plannedBatchLimit: limit,
      });
    }

    while (remainingToDelete > 0) {
      const chunkSize = Math.min(FIRESTORE_BATCH_SIZE, remainingToDelete);
      const snap = await db
        .collection('completed_player_stats')
        .where('gameDate', '<', cutoffIso)
        .limit(chunkSize)
        .select()
        .get();

      if (snap.empty) break;

      recordFirestoreUsage({ reads: snap.size, source: 'cleanup-player-stats:read' });

      const batch = db.batch();
      for (const doc of snap.docs) {
        batch.delete(doc.ref);
      }
      await batch.commit();
      recordFirestoreUsage({ deletes: snap.size, source: 'cleanup-player-stats:delete' });

      deleted += snap.size;
      remainingToDelete -= snap.size;

      if (snap.size < chunkSize) break;
    }

    const remainingSnap = await db
      .collection('completed_player_stats')
      .where('gameDate', '<', cutoffIso)
      .count()
      .get();
    const remainingOldDocs = remainingSnap.data().count;

    return NextResponse.json({
      success: true,
      cutoffIso,
      deleted,
      remainingOldDocs,
      estimatedDaysLeft: remainingOldDocs > 0 ? Math.ceil(remainingOldDocs / limit) : 0,
    });
  } catch (err: any) {
    console.error('[cleanup-player-stats] Error:', err);
    return NextResponse.json({ success: false, error: err?.message || 'Cleanup failed' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  return handleCleanup(request);
}

export async function GET(request: NextRequest) {
  return handleCleanup(request);
}
