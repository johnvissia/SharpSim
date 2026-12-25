import { NextRequest, NextResponse } from 'next/server';
import {
  getCachedDashboardData,
  DASHBOARD_TTL_SECONDS,
} from '@/lib/dashboard-cache';
import { checkRequestIsPro } from '@/lib/server-pro';

export const dynamic = 'force-dynamic';

const CACHE_CONTROL_HEADER = `public, max-age=60, s-maxage=300, stale-while-revalidate=120`;

export async function GET(request: NextRequest) {
  try {
    const hasAuth = Boolean(request.headers.get('Authorization'));
    const proStatus = hasAuth ? await checkRequestIsPro(request) : { isPro: false };
    const payload = await getCachedDashboardData();

    // Lock model predictions server-side: only verified Pro users receive `modelPrediction`
    const games = proStatus.isPro
      ? payload.games
      : payload.games.map(g => {
          if (!('modelPrediction' in g) || g.modelPrediction === undefined) return g;
          const { modelPrediction: _hidden, ...rest } = g;
          return rest;
        });

    const now = Date.now();
    const hasLiveWindow = games.some(g => {
      if (g.completed || g.statusState === 'post') return false;
      const startMs = new Date(g.startTime || '').getTime();
      return Number.isFinite(startMs) && startMs <= now + 5 * 60_000 && now - startMs <= 4.5 * 60 * 60_000;
    });

    return NextResponse.json(
      {
        success: true,
        games,
        modelLocked: !proStatus.isPro,
        cachedAt: payload.cachedAt,
        stale: Boolean(payload.stale),
        stats: payload.stats,
      },
      {
        headers: {
          'Cache-Control': hasAuth
            ? 'private, no-store'
            : payload.stats.firestoreDegraded || hasLiveWindow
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
