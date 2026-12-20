import { NextRequest, NextResponse } from 'next/server';
import { resilientSetDoc, batchSetRestDocs } from '@/lib/firestore-rest';
import { sportKeyMapping } from '@/lib/sports';

export const dynamic = 'force-dynamic';
export const maxDuration = 300; // Allow 5 minutes for syncing odds from 8 sports sequentially

// Only sync active focus sports daily (UCL, NHL, etc. paused until further notice).
const ENABLED_SYNC_SPORTS = new Set(['NBA', 'NFL', 'EPL']);

export async function POST(request: NextRequest) {
    return GET(request);
}

export async function GET(request: NextRequest) {
    try {
        // Auth check (if CRON_SECRET is configured)
        const authHeader = request.headers.get('Authorization');
        const cronSecret = process.env.CRON_SECRET;
        if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const API_KEY = process.env.ODDS_API_KEY || process.env.NEXT_PUBLIC_ODDS_API_KEY;
        if (!API_KEY) throw new Error("Missing odds API key");

        console.log("=== API ROUTE FORCE SYNC ===");
        let totalGames = 0;
        let remainingCredits: number | null = null;
        const bySport: Record<string, { status: string; count: number; error?: string }> = {};
        const errors: string[] = [];

        // Check active sports first (0 credit cost) to skip off-season sports cleanly
        let activeSportKeys: Set<string> | null = null;
        try {
            const sportsRes = await fetch(`https://api.the-odds-api.com/v4/sports/?apiKey=${API_KEY}`, {
                headers: { 'User-Agent': 'Mozilla/5.0' }
            });
            if (sportsRes.ok) {
                const sportsList = await sportsRes.json();
                if (Array.isArray(sportsList)) {
                    activeSportKeys = new Set(sportsList.filter((s: any) => s.active).map((s: any) => s.key));
                }
                const rem = sportsRes.headers.get('x-requests-remaining');
                if (rem !== null) remainingCredits = Number(rem);
            }
        } catch (e: any) {
            console.warn('Could not check active sports list:', e.message);
        }

        for (const [label, sport] of Object.entries(sportKeyMapping)) {
            if (!ENABLED_SYNC_SPORTS.has(label)) {
                bySport[label] = { status: 'paused', count: 0 };
                continue;
            }
            if (activeSportKeys && !activeSportKeys.has(sport)) {
                bySport[label] = { status: 'off_season', count: 0 };
                console.log(`Skipping off-season sport ${label} (${sport})`);
                continue;
            }

            try {
                console.log(`Fetching odds for ${label} (${sport})...`);
                let res = await fetch(`https://api.the-odds-api.com/v4/sports/${sport}/odds/?apiKey=${API_KEY}&regions=us&markets=h2h,spreads,totals&oddsFormat=american`, {
                    headers: { 'User-Agent': 'Mozilla/5.0' }
                });
                if (res.status === 429) {
                    await new Promise(r => setTimeout(r, 2000));
                    res = await fetch(`https://api.the-odds-api.com/v4/sports/${sport}/odds/?apiKey=${API_KEY}&regions=us&markets=h2h,spreads,totals&oddsFormat=american`, {
                        headers: { 'User-Agent': 'Mozilla/5.0' }
                    });
                }
                const rem = res.headers.get('x-requests-remaining');
                if (rem !== null) remainingCredits = Number(rem);

                if (!res.ok) {
                    const errText = await res.text().catch(() => '');
                    console.warn(`Could not fetch odds for ${label} (${sport}): HTTP ${res.status} ${errText}`);
                    bySport[label] = { status: `error_${res.status}`, count: 0, error: errText };
                    errors.push(`${label}: HTTP ${res.status}`);
                    if (res.status === 401 || res.status === 403) break;
                    continue;
                }

                const data = await res.json();
                if (!Array.isArray(data) || data.length === 0) {
                    bySport[label] = { status: 'no_games', count: 0 };
                    continue;
                }

                const batch: Array<{ id: string; data: Record<string, any> }> = [];
                for (const game of data) {
                    const gameStart = new Date(game.commence_time).getTime();
                    const now = new Date().getTime();
                    const timeLimitMs = 15 * 60 * 1000;
                    
                    // Freeze the Vegas line 15 minutes before the game time
                    if (now >= gameStart - timeLimitMs) {
                        continue; // Skip this game to keep the line frozen
                    }

                    const gameData = {
                        id: game.id,
                        sportKey: game.sport_key,
                        commenceTime: game.commence_time,
                        homeTeam: game.home_team,
                        awayTeam: game.away_team,
                        bookmakerOdds: game.bookmakers?.map((b: any) => JSON.stringify(b)) || [],
                    };
                    batch.push({ id: game.id, data: gameData });
                    totalGames++;
                }

                if (batch.length > 0) {
                    await batchSetRestDocs('daily_games', batch);
                    bySport[label] = { status: 'synced', count: batch.length };
                } else {
                    bySport[label] = { status: 'all_frozen', count: 0 };
                }
                console.log(`Saved ${batch.length} games for ${label} (${sport})`);
            } catch (sportErr: any) {
                console.error(`Error syncing odds for ${label} (${sport}):`, sportErr.message);
                bySport[label] = { status: 'error', count: 0, error: sportErr.message };
                errors.push(`${label}: ${sportErr.message}`);
            }
        }

        return NextResponse.json({
            success: errors.length === 0,
            totalGames,
            remainingCredits,
            bySport,
            errors
        });
    } catch (err: any) {
        console.error(err);
        return NextResponse.json({ success: false, error: err.message });
    }
}
