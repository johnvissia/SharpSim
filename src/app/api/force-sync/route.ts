import { NextRequest, NextResponse } from 'next/server';
import { resilientSetDoc, batchSetRestDocs } from '@/lib/firestore-rest';
import { sportKeyMapping } from '@/lib/sports';

export const dynamic = 'force-dynamic';
export const maxDuration = 300; // Allow 5 minutes for syncing odds from 8 sports sequentially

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

        for (const sport of Object.values(sportKeyMapping)) {
            try {
                console.log(`Fetching odds for ${sport}...`);
                const res = await fetch(`https://api.the-odds-api.com/v4/sports/${sport}/odds/?apiKey=${API_KEY}&regions=us&markets=h2h,spreads,totals&oddsFormat=american`, {
                    headers: { 'User-Agent': 'Mozilla/5.0' }
                });
                if (!res.ok) {
                    console.warn(`Could not fetch odds for ${sport}: HTTP ${res.status}`);
                    continue;
                }

                const data = await res.json();
                if (!data || data.length === 0) continue;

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
                }
                console.log(`Saved ${batch.length} games for ${sport}`);
            } catch (sportErr: any) {
                console.error(`Error syncing odds for ${sport}:`, sportErr.message);
            }
        }

        return NextResponse.json({ success: true, totalGames });
    } catch (err: any) {
        console.error(err);
        return NextResponse.json({ success: false, error: err.message });
    }
}
