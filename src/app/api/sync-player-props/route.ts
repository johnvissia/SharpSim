import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase';
import { verifyApiAuth } from '@/lib/api-auth';
import { batchSetRestDocs } from '@/lib/firestore-rest';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const SPORT_CONFIG: Record<string, { sportKey: string; markets: string }> = {
    NBA: {
        sportKey: 'basketball_nba',
        markets: 'player_points,player_rebounds,player_assists,player_threes',
    },
    NFL: {
        sportKey: 'americanfootball_nfl',
        markets: 'player_pass_yds,player_rush_yds,player_reception_yds,player_pass_tds,player_receptions,player_anytime_td',
    },
    EPL: {
        sportKey: 'soccer_epl',
        markets: 'player_goal_scorer_anytime,player_shots_on_target,player_shots,player_assists',
    },
};

const ONE_SIDED_MARKETS = new Set(['player_anytime_td', 'player_goal_scorer_anytime']);

function getMarketDisplayName(marketKey: string, sport: string): string {
    if (sport === 'NBA') {
        const nbaMapping: Record<string, string> = {
            'player_points': 'Points',
            'player_rebounds': 'Rebounds',
            'player_assists': 'Assists',
            'player_threes': '3-Pointers',
            'player_blocks': 'Blocks',
            'player_steals': 'Steals',
            'player_turnovers': 'Turnovers',
            'player_points_rebounds_assists': 'Pts + Reb + Ast',
            'player_points_rebounds': 'Pts + Reb',
            'player_points_assists': 'Pts + Ast',
            'player_rebounds_assists': 'Reb + Ast',
        };
        return nbaMapping[marketKey] || marketKey;
    }

    if (sport === 'NFL') {
        const nflMapping: Record<string, string> = {
            'player_pass_yds': 'Passing Yards',
            'player_rush_yds': 'Rushing Yards',
            'player_reception_yds': 'Receiving Yards',
            'player_pass_tds': 'Passing TDs',
            'player_receptions': 'Receptions',
            'player_anytime_td': 'Anytime TD',
        };
        return nflMapping[marketKey] || marketKey;
    }

    if (sport === 'EPL') {
        const eplMapping: Record<string, string> = {
            'player_goal_scorer_anytime': 'Anytime Goal Scorer',
            'player_shots_on_target': 'Shots on Target',
            'player_shots': 'Total Shots',
            'player_assists': 'Assists',
        };
        return eplMapping[marketKey] || marketKey;
    }

    return marketKey;
}

export async function POST(request: NextRequest) {
    try {
        const authResult = await verifyApiAuth(request);
        if (!authResult.authorized) {
            return authResult.errorResponse!;
        }

        const API_KEY = process.env.ODDS_API_KEY || process.env.NEXT_PUBLIC_ODDS_API_KEY;
        if (!API_KEY) throw new Error('Odds API Key missing');

        // Parse sport parameter (default to NBA)
        let sport = 'NBA';
        try {
            const body = await request.clone().json();
            if (body && body.sport) {
                sport = body.sport.toUpperCase();
            }
        } catch (e) {
            // No body or failed parsing, check query params
            const { searchParams } = new URL(request.url);
            const sportParam = searchParams.get('sport');
            if (sportParam) {
                sport = sportParam.toUpperCase();
            }
        }

        if (!SPORT_CONFIG[sport]) {
            return NextResponse.json(
                { error: `Unsupported or paused sport: ${sport}. Active sports: NBA, NFL, EPL.` },
                { status: 400 }
            );
        }

        console.log(`[PLAYER PROPS API] Starting sync for sport: ${sport}...`);

        // 1. Clean up stale props (e.g., commenceTime older than 6 hours ago)
        try {
            if (db) {
                const sixHoursAgo = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
                const stalePropsSnapshot = await db.collection('player_props')
                    .where('commenceTime', '<', sixHoursAgo)
                    .get();

                if (!stalePropsSnapshot.empty) {
                    console.log(`[PLAYER PROPS API] Cleaning up ${stalePropsSnapshot.size} stale player props...`);
                    let deleteBatch = db.batch();
                    let deleteCount = 0;
                    for (const doc of stalePropsSnapshot.docs) {
                        deleteBatch.delete(doc.ref);
                        deleteCount++;
                        if (deleteCount % 500 === 0) {
                            await deleteBatch.commit();
                            deleteBatch = db.batch();
                        }
                    }
                    if (deleteCount % 500 !== 0) {
                        await deleteBatch.commit();
                    }
                    console.log(`[PLAYER PROPS API] Successfully cleaned up ${deleteCount} stale props.`);
                }
            }
        } catch (cleanupErr) {
            console.warn("[PLAYER PROPS API] Skipped stale props cleanup:", cleanupErr);
        }

        // 2. Fetch active events for the sport
        const { sportKey, markets } = SPORT_CONFIG[sport];

        const eventsRes = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/events?apiKey=${API_KEY}`);
        if (!eventsRes.ok) throw new Error(`Odds API Events error: ${eventsRes.status}`);
        const events = await eventsRes.json();

        // Limit optional batch window to next 36 hours (or caller override via ?hours=...) to protect Odds API credits
        const { searchParams } = new URL(request.url);
        const hoursParam = Number(searchParams.get('hours') || 36);
        const maxWindowMs = (Number.isFinite(hoursParam) && hoursParam > 0 ? hoursParam : 36) * 60 * 60 * 1000;
        const maxEventsParam = Number(searchParams.get('maxEvents') || 0);

        console.log(`[PLAYER PROPS API] Found ${events.length} active ${sport} events (window: ${hoursParam}h)`);

        let count = 0;
        let eventsSynced = 0;
        let remainingCredits: number | null = null;

        // 3. For each event, fetch player props
        for (const event of events) {
            if (maxEventsParam > 0 && eventsSynced >= maxEventsParam) break;

            const gameStart = new Date(event.commence_time).getTime();
            const now = new Date().getTime();
            const timeLimitMs = 15 * 60 * 1000;
            
            // Freeze the line 15 minutes before the game time
            if (now >= gameStart - timeLimitMs) {
                continue;
            }
            if (gameStart - now > maxWindowMs) {
                continue;
            }

            console.log(`[PLAYER PROPS API] Fetching props for ${event.away_team} @ ${event.home_team}...`);

            const propsRes = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/events/${event.id}/odds?apiKey=${API_KEY}&regions=us&markets=${markets}&oddsFormat=american&bookmakers=fanduel,draftkings,pinnacle`);

            const rem = propsRes.headers.get('x-requests-remaining');
            if (rem !== null) remainingCredits = Number(rem);

            if (!propsRes.ok) {
                console.error(`[PLAYER PROPS API] Failed to fetch props for ${event.id}: ${propsRes.status}`);
                if (propsRes.status === 401 || propsRes.status === 403) break;
                continue;
            }

            const gameOdds = await propsRes.json();
            eventsSynced++;
            if (!gameOdds.bookmakers || gameOdds.bookmakers.length === 0) continue;

            // Merge markets across preferred bookmakers so EPL shots/assists (FanDuel) combine with DraftKings lines
            const bkPriority = ['fanduel', 'draftkings', 'pinnacle'];
            const sortedBooks = [...gameOdds.bookmakers].sort((a: any, b: any) => {
                const ia = bkPriority.indexOf(a.key);
                const ib = bkPriority.indexOf(b.key);
                return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            });

            const seenMarkets = new Set<string>();
            const propsToSave: Array<{ id: string; data: Record<string, any> }> = [];

            for (const bookmaker of sortedBooks) {
                if (!bookmaker.markets || bookmaker.markets.length === 0) continue;

                for (const market of bookmaker.markets) {
                    const marketKey = market.key;
                    if (!market.outcomes || seenMarkets.has(marketKey)) continue;
                    seenMarkets.add(marketKey);

                    const marketDisplayName = getMarketDisplayName(marketKey, sport);
                    const isOneSided = ONE_SIDED_MARKETS.has(marketKey);
                    const playerMap = new Map<string, any>();

                    market.outcomes.forEach((outcome: any) => {
                        const playerName = outcome.description;
                        if (!playerName) return;
                        const playerKey = `${playerName}_${marketKey}`;

                        if (!playerMap.has(playerKey)) {
                            playerMap.set(playerKey, {
                                id: `${event.id}_${playerName.replace(/\s+/g, '_')}_${marketKey}`,
                                gameId: event.id,
                                playerName: playerName,
                                playerId: playerName.replace(/\s+/g, '_'),
                                matchup: `${event.away_team} @ ${event.home_team}`,
                                commenceTime: event.commence_time,
                                market: marketDisplayName,
                                marketKey: marketKey,
                                sport: sport,
                                updatedAt: new Date().toISOString(),
                            });
                        }

                        const prop = playerMap.get(playerKey);
                        if (outcome.name === 'Over') {
                            prop.line = outcome.point;
                            prop.overOdds = outcome.price;
                        } else if (outcome.name === 'Under') {
                            prop.line = outcome.point;
                            prop.underOdds = outcome.price;
                        } else if (outcome.name === 'Yes' && isOneSided) {
                            prop.line = 0.5;
                            prop.overOdds = outcome.price;
                            prop.underOdds = null;
                        }
                    });

                    for (const prop of playerMap.values()) {
                        if (isOneSided) {
                            if (prop.overOdds === undefined) continue;
                        } else if (prop.line === undefined || prop.overOdds === undefined || prop.underOdds === undefined) {
                            continue;
                        }
                        propsToSave.push({ id: prop.id, data: prop });
                        count++;
                    }
                }
            }

            if (propsToSave.length > 0) {
                await batchSetRestDocs('player_props', propsToSave);
            }

            // Small delay to respect rate limits
            await new Promise(r => setTimeout(r, 250));
        }

        console.log(`[PLAYER PROPS API] Successfully synced ${count} ${sport} props across ${eventsSynced} event(s).`);
        return NextResponse.json({ success: true, count, eventsSynced, sport, remainingCredits });
    } catch (error: any) {
        console.error("[PLAYER PROPS API] Error:", error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

export async function GET(request: NextRequest) {
    // Standardize GET request to call the same logic
    return POST(request);
}
