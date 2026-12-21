import { NextRequest, NextResponse } from 'next/server';
import { db, auth } from '@/lib/firebase';
import { FieldValue } from 'firebase-admin/firestore';
import { parseFirestoreValue, updateRestDoc, resilientGetDoc } from '@/lib/firestore-rest';
import { isRealMoneyBet, hasBetStarted } from '@/lib/bet-utils';
import type { UserBet } from '@/lib/types';

export const dynamic = 'force-dynamic';

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'studio-5044041186-4b498';
const FIREBASE_API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || 'AIzaSyCsZFIQYt7yAUpRKM1-KZB0dg36_0WBSQE';

async function verifyToken(idToken: string): Promise<string | null> {
  try {
    const decoded = await auth.verifyIdToken(idToken);
    if (decoded?.uid) return decoded.uid;
  } catch {
    // Fallback to Identity Toolkit REST
  }

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (res.ok) {
      const data = await res.json();
      if (data.users && data.users[0]?.localId) {
        return data.users[0].localId;
      }
    }
  } catch {
    // Fall through
  }

  return null;
}

class HttpValidationError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function validateDeletableSimBet(bet: Partial<UserBet> | null, nowMs: number): number {
  if (!bet) {
    throw new HttpValidationError(404, 'Pick not found.');
  }
  if (isRealMoneyBet(bet)) {
    throw new HttpValidationError(400, 'Live mode picks cannot be deleted for a coin refund.');
  }
  if (bet.status !== 'pending') {
    throw new HttpValidationError(400, 'Only pending picks can be deleted.');
  }
  if (hasBetStarted(bet, nowMs)) {
    throw new HttpValidationError(400, 'Cannot delete a pick after its game has started.');
  }
  const stake = Number(bet.stake);
  if (!Number.isFinite(stake) || stake <= 0) {
    throw new HttpValidationError(400, 'Invalid stake amount on this pick.');
  }
  return stake;
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Missing auth token.' }, { status: 401 });
    }

    const idToken = authHeader.substring(7);
    const uid = await verifyToken(idToken);
    if (!uid) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Invalid or expired session.' }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    const betId = typeof body?.betId === 'string' ? body.betId.trim() : '';
    if (!betId || betId.includes('/')) {
      return NextResponse.json({ success: false, error: 'Invalid bet ID.' }, { status: 400 });
    }

    const nowMs = Date.now();

    // 1. Preferred path: atomic Admin SDK transaction (prevents any double-refund race)
    try {
      const betRef = db.collection('users').doc(uid).collection('bets').doc(betId);
      const userRef = db.collection('users').doc(uid);

      const refunded = await db.runTransaction(async tx => {
        const betSnap = await tx.get(betRef);
        const betData = betSnap.exists ? (betSnap.data() as Partial<UserBet>) : null;
        const stake = validateDeletableSimBet(betData, nowMs);

        tx.delete(betRef);
        tx.update(userRef, {
          balance: FieldValue.increment(stake),
          updatedAt: FieldValue.serverTimestamp(),
        });

        return stake;
      });

      return NextResponse.json({
        success: true,
        betId,
        refunded,
        message: `Deleted pick and refunded ${refunded.toFixed(2)} coins.`,
      });
    } catch (adminErr: any) {
      if (adminErr instanceof HttpValidationError) {
        return NextResponse.json(
          { success: false, error: adminErr.message },
          { status: adminErr.status }
        );
      }
      console.warn('[delete-bet] Admin SDK unavailable, falling back to Firestore REST:', adminErr.message);
    }

    // 2. Fallback path: Firestore REST with the verified user ID token
    const betUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${encodeURIComponent(uid)}/bets/${encodeURIComponent(betId)}?key=${FIREBASE_API_KEY}`;
    const betRes = await fetch(betUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
      cache: 'no-store',
    });

    if (betRes.status === 404) {
      return NextResponse.json({ success: false, error: 'Pick not found.' }, { status: 404 });
    }
    if (!betRes.ok) {
      const txt = await betRes.text().catch(() => '');
      throw new Error(`Could not read pick: ${betRes.status} ${txt}`);
    }

    const betJson = await betRes.json();
    const betData: Record<string, any> = { id: betId };
    for (const [k, v] of Object.entries(betJson.fields || {})) {
      betData[k] = parseFirestoreValue(v);
    }

    let stake: number;
    try {
      stake = validateDeletableSimBet(betData as Partial<UserBet>, nowMs);
    } catch (valErr: any) {
      return NextResponse.json(
        { success: false, error: valErr.message },
        { status: valErr.status || 400 }
      );
    }

    // Fetch current balance before deleting
    const userData = await resilientGetDoc<any>('users', uid, idToken);
    if (!userData) {
      return NextResponse.json({ success: false, error: 'User profile not found.' }, { status: 404 });
    }

    // Delete FIRST so a concurrent double-click cannot double-refund
    const delRes = await fetch(betUrl, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!delRes.ok) {
      const txt = await delRes.text().catch(() => '');
      if (delRes.status === 404) {
        return NextResponse.json({ success: false, error: 'Pick already deleted.' }, { status: 404 });
      }
      throw new Error(`Could not delete pick: ${delRes.status} ${txt}`);
    }

    const currentBalance = Number(userData.balance) || 0;
    const newBalance = currentBalance + stake;
    try {
      await updateRestDoc(
        'users',
        uid,
        {
          balance: newBalance,
          updatedAt: new Date(nowMs).toISOString(),
        },
        idToken
      );
    } catch (refundErr: any) {
      console.error('[delete-bet] Refund update failed after delete:', refundErr.message);
      return NextResponse.json(
        {
          success: false,
          error: 'Pick was removed, but the coin refund could not be applied automatically. Check server Admin credentials.',
        },
        { status: 503 }
      );
    }

    return NextResponse.json({
      success: true,
      betId,
      refunded: stake,
      newBalance,
      message: `Deleted pick and refunded ${stake.toFixed(2)} coins.`,
    });
  } catch (error: any) {
    console.error('[delete-bet] Error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Server error while deleting pick.' },
      { status: 500 }
    );
  }
}
