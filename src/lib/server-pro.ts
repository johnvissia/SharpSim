import { NextRequest, NextResponse } from 'next/server';
import { auth, db } from '@/lib/firebase';
import { recordFirestoreUsage } from '@/lib/firestore-quota';

const PRO_STATUS_CACHE = new Map<string, { expiresAt: number; isPro: boolean }>();
const PRO_CACHE_TTL_MS = 60_000; // 60 seconds per user to avoid extra Firestore reads

/**
 * Verify a caller's Firebase ID token (from Authorization: Bearer <token>)
 * and check their server-side Firestore profile for verified Pro access.
 */
export async function checkRequestIsPro(request: NextRequest): Promise<{
  authenticated: boolean;
  uid: string | null;
  isPro: boolean;
}> {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { authenticated: false, uid: null, isPro: false };
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return { authenticated: false, uid: null, isPro: false };
  }

  try {
    const decoded = await auth.verifyIdToken(idToken);
    const uid = decoded.uid;
    if (!uid) {
      return { authenticated: false, uid: null, isPro: false };
    }

    const now = Date.now();
    const cached = PRO_STATUS_CACHE.get(uid);
    if (cached && cached.expiresAt > now) {
      return { authenticated: true, uid, isPro: cached.isPro };
    }

    const userSnap = await db.collection('users').doc(uid).get();
    recordFirestoreUsage({ reads: 1, source: 'pro-check:user' });

    const data = userSnap.exists ? userSnap.data() : null;
    const isPro = Boolean(
      data && (
        data.isPro === true ||
        data.membershipTier === 'Stat Elite' ||
        data.membershipTier === 'Sharp Elite'
      )
    );

    PRO_STATUS_CACHE.set(uid, { expiresAt: now + PRO_CACHE_TTL_MS, isPro });
    return { authenticated: true, uid, isPro };
  } catch {
    return { authenticated: false, uid: null, isPro: false };
  }
}

/**
 * Allow access only to internal server-to-server cron calls (matching CRON_SECRET)
 * or verified Pro users. Never grants Pro access to unpaid accounts.
 */
export async function checkProOrInternal(request: NextRequest): Promise<boolean> {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('Authorization') || '';
  const keyParam = request.nextUrl.searchParams.get('key');

  if (cronSecret && (authHeader === `Bearer ${cronSecret}` || keyParam === cronSecret)) {
    return true;
  }

  if (!authHeader.startsWith('Bearer ')) {
    return false;
  }

  const { isPro } = await checkRequestIsPro(request);
  return isPro;
}

export function proRequiredResponse(): NextResponse {
  return NextResponse.json(
    {
      requiresPro: true,
      error: 'Pro membership is required to access model predictions.',
    },
    { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
  );
}

export function clearServerProCache(uid?: string): void {
  if (uid) PRO_STATUS_CACHE.delete(uid);
  else PRO_STATUS_CACHE.clear();
}
