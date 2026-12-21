import { NextResponse } from 'next/server';
import { getFirestoreQuotaStatus } from '@/lib/firestore-quota';

export const dynamic = 'force-dynamic';

/**
 * Returns today's tracked Firestore read/write/delete usage against safe daily soft-caps.
 * Makes ZERO Firestore calls.
 */
export async function GET() {
  return NextResponse.json(
    {
      success: true,
      ...getFirestoreQuotaStatus(),
    },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
