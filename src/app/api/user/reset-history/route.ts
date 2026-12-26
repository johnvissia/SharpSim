import { NextRequest, NextResponse } from 'next/server';
import { db, auth } from '@/lib/firebase';
import { FieldValue } from 'firebase-admin/firestore';

export const dynamic = 'force-dynamic';

const BATCH_LIMIT = 400;

async function deleteCollectionInChunks(colRef: FirebaseFirestore.CollectionReference) {
  let snap = await colRef.limit(BATCH_LIMIT).get();
  while (!snap.empty) {
    const batch = db.batch();
    snap.docs.forEach(docSnap => batch.delete(docSnap.ref));
    await batch.commit();
    if (snap.size < BATCH_LIMIT) break;
    snap = await colRef.limit(BATCH_LIMIT).get();
  }
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const idToken = authHeader.substring(7);
    let uid: string;

    try {
      const decoded = await auth.verifyIdToken(idToken);
      uid = decoded.uid;
    } catch {
      return NextResponse.json({ success: false, error: 'Unauthorized: Invalid token.' }, { status: 401 });
    }

    const userRef = db.collection('users').doc(uid);

    // 1. Delete all bets and activity in safe chunks (avoids Firestore 500-op batch limit)
    await deleteCollectionInChunks(userRef.collection('bets'));
    await deleteCollectionInChunks(userRef.collection('activity'));

    // 2. Reset preferences & starting balance (preserve profile, membership, favorites)
    await userRef.set(
      {
        balance: 100,
        preferences: {
          sports: {},
          betTypes: {},
          teams: {},
          players: {},
          conferences: {},
          performance: { wins: 0, losses: 0, pushes: 0 },
        },
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    return NextResponse.json({
      success: true,
      message: 'Your betting history and performance stats have been successfully reset.',
    });
  } catch (error: any) {
    console.error('[reset-history] Error:', error);
    return NextResponse.json({ success: false, error: error.message || 'Server error' }, { status: 500 });
  }
}
