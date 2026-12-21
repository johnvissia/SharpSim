import { NextRequest, NextResponse } from 'next/server';
import { resilientSetDoc, batchSetRestDocs } from '@/lib/firestore-rest';
import { sportKeyMapping } from '@/lib/sports';
import {
    getOddsProviderChain,
    buildProviderUrl,
    getRemainingFromHeaders,
    normalizeGameLineBookmakers,
} from '@/lib/odds-provider';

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

        const providerChain = getOddsProviderChain();
        if (providerChain.length === 0) throw new Error("Missing odds API key (PROPLINE_API_KEY or ODDS_API_KEY)");
        const primaryProvider = providerChain[0];

        console.log(`=== API ROUTE FORCE SYNC (provider: ${primaryProvider.provider}) ===`);
        let totalGames = 0;
        let remainingCredits: number | null = null;
        const bySport: Record<string, { status: string; count: number; provider?: string; error?: string }> = {};
        const errors: string[] = [];

        // Check active sports first to skip off-season sports cleanly
        let activeSportKeys: Set<string> | null = null;
        try {
            const sportsRes = await fetch(buildProviderUrl(primaryProvider, '/sports'), {
                headers: primaryProvider.headers,
            });
            if (sportsRes.ok) {
                const sportsList = await sportsRes.json();
                if (Array.isArray(sportsList)) {
                    activeSportKeys = new Set(sportsList.filter((s: any) => s.active !== false).map((s: any) => s.key));
                }
                const rem = getRemainingFromHeaders(sportsRes, primaryProvider);
                if (rem !== null) remainingCredits = rem;
            }
        } catch (e: any) {
            console.warn('Could not check active sports list:', e.message);
        }

        for (const [label, sport] of Object.entries(sportKeyMapping)) {
            if (!ENABLED_SYNC_SPORTS.has(label)) {
                bySport[label] = { status: 'paused', count: 0 };
                continue;
            }
            // Note: PropLine uses football_nfl as canonical key in /sports but also accepts americanfootball_nfl
            if (
                activeSportKeys &&
                !activeSportKeys.has(sport) &&
                !(sport === 'americanfootball_nfl' && activeSportKeys.has('football_nfl'))
            ) {
                bySport[label] = { status: 'off_season', count: 0 };
                console.log(`Skipping off-season sport ${label} (${sport})`);
                continue;
            }

            try {
                let data: any[] | null = null;
                let usedProvider = primaryProvider.provider;
                let lastErr = '';

                for (const cfg of providerChain) {
                    const url = buildProviderUrl(cfg, `/sports/${sport}/odds`, {
                        regions: 'us',
                        markets: 'h2h,spreads,totals',
                        oddsFormat: 'american',
                        ...(cfg.provider === 'propline' ? { bookmakers: 'draftkings,fanduel,pinnacle,betmgm' } : {}),
                    });
                    console.log(`Fetching odds for ${label} (${sport}) via ${cfg.provider}...`);
                    let res = await fetch(url, { headers: cfg.headers });
                    if (res.status === 429) {
                        await new Promise(r => setTimeout(r, 2000));
                        res = await fetch(url, { headers: cfg.headers });
                    }
                    const rem = getRemainingFromHeaders(res, cfg);
                    if (rem !== null && cfg.provider === primaryProvider.provider) remainingCredits = rem;

                    if (res.ok) {
                        const json = await res.json();
                        if (Array.isArray(json)) {
                            data = json;
                            usedProvider = cfg.provider;
                            break;
                        }
                    }
                    lastErr = `${cfg.provider} HTTP ${res.status}`;
                    console.warn(`Could not fetch odds for ${label} via ${cfg.provider}: HTTP ${res.status}`);
                }

                if (!data) {
                    bySport[label] = { status: 'error', count: 0, error: lastErr };
                    errors.push(`${label}: ${lastErr}`);
                    continue;
                }
                if (data.length === 0) {
                    bySport[label] = { status: 'no_games', count: 0, provider: usedProvider };
                    continue;
                }

                const batch: Array<{ id: string; data: Record<string, any> }> = [];
                const nowMs = Date.now();
                const maxLookaheadMs = 7 * 24 * 60 * 60 * 1000; // cap to next 7 days to avoid writing months-out lines
                for (const game of data) {
                    const gameStart = new Date(game.commence_time).getTime();
                    const timeLimitMs = 15 * 60 * 1000;

                    // Freeze the Vegas line 15 minutes before the game time & skip far-future games
                    if (nowMs >= gameStart - timeLimitMs || gameStart - nowMs > maxLookaheadMs) {
                        continue;
                    }

                    const compactBooks = normalizeGameLineBookmakers(game);
                    if (compactBooks.length === 0) continue;

                    const gameData = {
                        id: String(game.id),
                        sportKey: game.sport_key === 'football_nfl' ? 'americanfootball_nfl' : game.sport_key,
                        commenceTime: game.commence_time,
                        homeTeam: game.home_team,
                        awayTeam: game.away_team,
                        bookmakerOdds: compactBooks.map((b: any) => JSON.stringify(b)),
                    };
                    batch.push({ id: String(game.id), data: gameData });
                    totalGames++;
                }

                if (batch.length > 0) {
                    await batchSetRestDocs('daily_games', batch);
                    bySport[label] = { status: 'synced', count: batch.length, provider: usedProvider };
                } else {
                    bySport[label] = { status: 'all_frozen', count: 0, provider: usedProvider };
                }
                console.log(`Saved ${batch.length} games for ${label} (${sport}) via ${usedProvider}`);
            } catch (sportErr: any) {
                console.error(`Error syncing odds for ${label} (${sport}):`, sportErr.message);
                bySport[label] = { status: 'error', count: 0, error: sportErr.message };
                errors.push(`${label}: ${sportErr.message}`);
            }
        }

        return NextResponse.json({
            success: errors.length === 0,
            provider: primaryProvider.provider,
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
