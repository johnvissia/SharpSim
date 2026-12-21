import { NextRequest, NextResponse } from 'next/server';
import { verifyApiAuth } from '@/lib/api-auth';
import { publishDashboardSnapshot } from '@/lib/dashboard-cache';
import { publishModelPredictionsSnapshot, publishPlayerPropsSnapshot } from '@/lib/snapshots';
import { invalidatePlayerPropsCache } from '@/lib/player-props-cache';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

async function handlePublish(request: NextRequest) {
  const authResult = await verifyApiAuth(request);
  if (!authResult.authorized) {
    return authResult.errorResponse!;
  }

  const targetParam = (request.nextUrl.searchParams.get('target') || 'all').toLowerCase();
  const targets =
    targetParam === 'all'
      ? ['dashboard', 'player_props', 'model_predictions']
      : targetParam.split(',').map(s => s.trim());

  const results: Record<string, any> = {};
  const errors: string[] = [];

  for (const t of targets) {
    try {
      if (t === 'dashboard') {
        results.dashboard = await publishDashboardSnapshot();
      } else if (t === 'player_props') {
        results.player_props = await publishPlayerPropsSnapshot();
        invalidatePlayerPropsCache();
      } else if (t === 'model_predictions') {
        results.model_predictions = await publishModelPredictionsSnapshot();
      }
    } catch (err: any) {
      errors.push(`${t}: ${err?.message || 'publish failed'}`);
    }
  }

  return NextResponse.json(
    {
      success: errors.length === 0,
      results,
      errors,
    },
    { status: errors.length === 0 ? 200 : 207 }
  );
}

export async function POST(request: NextRequest) {
  return handlePublish(request);
}

export async function GET(request: NextRequest) {
  return handlePublish(request);
}
