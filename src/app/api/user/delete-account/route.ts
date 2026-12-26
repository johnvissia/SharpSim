import { NextRequest, NextResponse } from 'next/server';
import { db, auth } from '@/lib/firebase';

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

    // 1. Delete all user subcollections in safe chunks (avoids Firestore 500-op batch limit)
    const subcollections = await userRef.listCollections();
    for (const subCol of subcollections) {
      await deleteCollectionInChunks(subCol);
    }

    // 2. Delete user profile document
    await userRef.delete();

    // 3. Delete user from Firebase Auth
    try {
      await auth.deleteUser(uid);
    } catch (authErr: any) {
      if (authErr?.code !== 'auth/user-not-found') {
        throw authErr;
      }
    }

    return NextResponse.json({
      success: true,
      message: 'Account and all associated personal data have been permanently deleted.',
    });
  } catch (error: any) {
    console.error('[delete-account] Error:', error);
    return NextResponse.json({ success: false, error: error.message || 'Server error' }, { status: 500 });
  }
}
