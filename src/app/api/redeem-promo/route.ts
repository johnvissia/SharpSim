import { NextRequest, NextResponse } from 'next/server';
import { db, auth } from '@/lib/firebase';
import { FieldValue } from 'firebase-admin/firestore';
import { clearServerProCache } from '@/lib/server-pro';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Missing or invalid token.' }, { status: 401 });
    }

    const idToken = authHeader.substring(7);
    let uid: string;

    try {
      const decoded = await auth.verifyIdToken(idToken);
      uid = decoded.uid;
    } catch {
      return NextResponse.json({ success: false, error: 'Unauthorized: Invalid token.' }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    const { action, paymentMethod, promoCode } = body || {};

    const userRef = db.collection('users').doc(uid);

    if (action === 'cancel') {
      await userRef.update({
        isPro: false,
        membershipTier: 'Free Tier',
        updatedAt: FieldValue.serverTimestamp(),
      });
      clearServerProCache(uid);
      return NextResponse.json({ success: true, message: 'Membership canceled successfully.' });
    }

    if (action === 'upgrade') {
      if (paymentMethod === 'card') {
        // Card billing must be verified via a payment processor webhook (e.g. Stripe)
        // before granting Pro status. Never grant Pro blindly from a client request.
        return NextResponse.json(
          {
            success: false,
            error: 'Card payments are not enabled yet. Please use a valid promo code.',
          },
          { status: 501 }
        );
      }

      if (paymentMethod === 'code') {
        const code = String(promoCode || '').trim().toUpperCase();
        if (!code || code.length > 64) {
          return NextResponse.json({ success: false, error: 'Please enter a valid promo code.' }, { status: 400 });
        }

        // Look up active promo code in admin-only Firestore collection (no hardcoded codes in source)
        const promoSnap = await db
          .collection('promoCodes')
          .where('code', '==', code)
          .where('active', '==', true)
          .limit(1)
          .get();

        if (promoSnap.empty) {
          return NextResponse.json({ success: false, error: 'Invalid or inactive promo code.' }, { status: 400 });
        }

        const promoRef = promoSnap.docs[0].ref;

        // Atomically verify remaining uses, decrement counter, and grant Pro inside one transaction
        const result = await db.runTransaction(async tx => {
          const freshPromoSnap = await tx.get(promoRef);
          if (!freshPromoSnap.exists) {
            return { ok: false as const, error: 'Invalid or inactive promo code.' };
          }
          const promoData = freshPromoSnap.data() || {};
          if (promoData.active !== true) {
            return { ok: false as const, error: 'This promo code is no longer active.' };
          }

          if (promoData.expiresAt) {
            const expMs = new Date(promoData.expiresAt).getTime();
            if (Number.isFinite(expMs) && Date.now() > expMs) {
              return { ok: false as const, error: 'This promo code has expired.' };
            }
          }

          const freshUserSnap = await tx.get(userRef);
          if (freshUserSnap.exists && freshUserSnap.data()?.isPro === true) {
            return { ok: true as const, alreadyPro: true };
          }

          if (typeof promoData.usesRemaining === 'number') {
            if (promoData.usesRemaining <= 0) {
              return { ok: false as const, error: 'This promo code has reached its usage limit.' };
            }
            tx.update(promoRef, {
              usesRemaining: promoData.usesRemaining - 1,
            });
          }

          tx.set(
            userRef,
            {
              isPro: true,
              membershipTier: 'Stat Elite',
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );

          return { ok: true as const, alreadyPro: false };
        });

        if (!result.ok) {
          return NextResponse.json({ success: false, error: result.error }, { status: 400 });
        }

        clearServerProCache(uid);

        return NextResponse.json({
          success: true,
          message: result.alreadyPro
            ? 'Your account already has Stat Elite access.'
            : 'Promo code applied! Welcome to Stat Elite.',
        });
      }

      return NextResponse.json({ success: false, error: 'Invalid payment method.' }, { status: 400 });
    }

    return NextResponse.json({ success: false, error: 'Invalid action.' }, { status: 400 });
  } catch (error: any) {
    console.error('[redeem-promo] Error:', error);
    return NextResponse.json({ success: false, error: error.message || 'Internal server error' }, { status: 500 });
  }
}
