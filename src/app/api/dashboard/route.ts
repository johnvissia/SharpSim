import { NextResponse } from 'next/server';
import {
  getCachedDashboardData,
  DASHBOARD_TTL_SECONDS,
} from '@/lib/dashboard-cache';

export const dynamic = 'force-dynamic';

const CACHE_CONTROL_HEADER = `public, s-maxage=${DASHBOARD_TTL_SECONDS}, stale-while-revalidate=300`;

export async function GET() {
  try {
    const payload = await getCachedDashboardData();

    const now = Date.now();
    const hasLiveWindow = payload.games.some(g => {
      if (g.completed || g.statusState === 'post') return false;
      const startMs = new Date(g.startTime || '').getTime();
      return Number.isFinite(startMs) && startMs <= now + 5 * 60_000 && now - startMs <= 4.5 * 60 * 60_000;
    });

    return NextResponse.json(
      {
        success: true,
        games: payload.games,
        cachedAt: payload.cachedAt,
        stale: Boolean(payload.stale),
        stats: payload.stats,
      },
      {
        headers: {
          'Cache-Control':
            payload.stats.firestoreDegraded || hasLiveWindow
              ? 'public, s-maxage=60, stale-while-revalidate=120'
              : CACHE_CONTROL_HEADER,
        },
      }
    );
  } catch (err: any) {
    return NextResponse.json(
      {
        success: false,
        games: [],
        error: err?.message || 'Failed to load dashboard slate.',
      },
      {
        status: 500,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }
}
