import { NextRequest, NextResponse } from 'next/server';
import { getCachedUpcomingPlayerProps } from '@/lib/player-props-cache';

export const dynamic = 'force-dynamic';

const CACHE_CONTROL_HEADER = `public, s-maxage=60, stale-while-revalidate=60`;

function normalizeTeam(name: string): string {
  return (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const gameId = searchParams.get('gameId') || '';
    const sport = (searchParams.get('sport') || '').toUpperCase();
    const homeTeam = (searchParams.get('homeTeam') || '').toLowerCase();
    const awayTeam = (searchParams.get('awayTeam') || '').toLowerCase();

    const payload = await getCachedUpcomingPlayerProps();
    const nowMs = Date.now();
    let props = payload.props.filter(p => {
      if (!p.commenceTime) return true;
      const ms = new Date(p.commenceTime).getTime();
      return Number.isFinite(ms) && ms > nowMs;
    });

    if (sport) {
      props = props.filter(p => (p.sport || '').toUpperCase() === sport);
    }

    if (gameId || (homeTeam && awayTeam)) {
      const hNorm = normalizeTeam(homeTeam);
      const aNorm = normalizeTeam(awayTeam);
      const homeLast = homeTeam.split(' ').pop() || '';
      const awayLast = awayTeam.split(' ').pop() || '';

      props = props.filter(p => {
        if (gameId && p.gameId === gameId) return true;
        if (p.matchup && hNorm && aNorm) {
          const mNorm = normalizeTeam(p.matchup);
          if (mNorm.includes(hNorm) && mNorm.includes(aNorm)) return true;
          const mLower = p.matchup.toLowerCase();
          return Boolean(
            homeLast.length > 2 &&
              awayLast.length > 2 &&
              mLower.includes(homeLast) &&
              mLower.includes(awayLast)
          );
        }
        return false;
      });
    }

    return NextResponse.json(
      {
        success: true,
        props,
        count: props.length,
        cachedAt: payload.cachedAt,
        stale: Boolean(payload.stale),
      },
      {
        headers: {
          'Cache-Control': CACHE_CONTROL_HEADER,
        },
      }
    );
  } catch (err: any) {
    const isQuota =
      err?.code === 8 || String(err?.message || '').includes('RESOURCE_EXHAUSTED');
    return NextResponse.json(
      {
        success: false,
        props: [],
        error: isQuota
          ? 'Firestore daily read quota reached. Please try again after quota resets or upgrade the plan.'
          : err?.message || 'Failed to load cached player props.',
      },
      {
        status: isQuota ? 503 : 500,
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  }
}
