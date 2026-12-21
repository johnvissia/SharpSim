import { NextRequest, NextResponse } from 'next/server';
import { normalizeTeamName } from '@/lib/team-names';

export const dynamic = 'force-dynamic';

const SPORT_PATHS: Record<string, string> = {
  NBA: 'basketball/nba',
  NFL: 'football/nfl',
  MLB: 'baseball/mlb',
  NHL: 'hockey/nhl',
};

export interface LiveInjuryItem {
  name: string;
  status: string;
  detail?: string;
}

const CACHE = new Map<string, { expiresAt: number; data: Record<string, LiveInjuryItem[]> }>();
const TTL_MS = 10 * 60 * 1000; // 10 minutes

const IGNORED_STATUSES = new Set(['active', 'healthy', 'available', 'probable']);

function normKey(name: string): string {
  return normalizeTeamName(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export async function GET(request: NextRequest) {
  const sport = (request.nextUrl.searchParams.get('sport') || 'NBA').toUpperCase();
  const sportPath = SPORT_PATHS[sport];

  if (!sportPath) {
    return NextResponse.json({ success: true, injuriesByTeam: {} });
  }

  const now = Date.now();
  const cached = CACHE.get(sport);
  if (cached && cached.expiresAt > now) {
    return NextResponse.json(
      { success: true, injuriesByTeam: cached.data, cached: true },
      { headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=600' } }
    );
  }

  try {
    const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sportPath}/injuries`, {
      cache: 'no-store',
    });
    if (!res.ok) {
      return NextResponse.json({ success: false, injuriesByTeam: {} }, { status: 200 });
    }

    const json = await res.json();
    const rawTeams: any[] = Array.isArray(json?.injuries) ? json.injuries : [];
    const injuriesByTeam: Record<string, LiveInjuryItem[]> = {};

    for (const teamEntry of rawTeams) {
      const displayName = String(teamEntry?.displayName || teamEntry?.team?.displayName || '');
      if (!displayName) continue;

      const list: LiveInjuryItem[] = [];
      for (const inj of teamEntry?.injuries || []) {
        const name = String(inj?.athlete?.displayName || '').trim();
        const status = String(inj?.status || '').trim();
        if (!name || !status) continue;
        if (IGNORED_STATUSES.has(status.toLowerCase())) continue;

        list.push({
          name,
          status,
          detail: inj?.shortComment ? String(inj.shortComment).trim() : undefined,
        });
      }

      injuriesByTeam[normKey(displayName)] = list;
      injuriesByTeam[displayName.toLowerCase().replace(/[^a-z0-9]/g, '')] = list;
    }

    CACHE.set(sport, { expiresAt: now + TTL_MS, data: injuriesByTeam });

    return NextResponse.json(
      { success: true, injuriesByTeam, cached: false },
      { headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=600' } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, injuriesByTeam: {}, error: err?.message || 'Failed to load injuries' },
      { status: 200 }
    );
  }
}
