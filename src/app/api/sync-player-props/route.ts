import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase';
import { verifyApiAuth } from '@/lib/api-auth';
import { batchSetRestDocs } from '@/lib/firestore-rest';
import { canSpendFirestore, recordFirestoreUsage } from '@/lib/firestore-quota';
import { invalidatePlayerPropsCache } from '@/lib/player-props-cache';
import { publishPlayerPropsSnapshot, writeGamePropsSnapshot } from '@/lib/snapshots';
import {
    getOddsProviderChain,
    buildProviderUrl,
    getRemainingFromHeaders,
    parseProviderPropOutcome,
} from '@/lib/odds-provider';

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

// Map PropLine-specific market keys to our canonical StatLoq market keys
const MARKET_KEY_ALIASES: Record<string, string> = {
    anytime_goal_scorer: 'player_goal_scorer_anytime',
};

const ONE_SIDED_MARKETS = new Set(['player_anytime_td', 'player_goal_scorer_anytime']);

const CLEAN_ALT_TARGETS: Record<string, number[]> = {
    player_points: [10, 15, 20, 25, 30, 35, 40, 45, 50],
    player_rebounds: [2, 4, 6, 8, 10, 12, 14, 16],
    player_assists: [1, 2, 3, 4, 6, 8, 10, 12, 14],
    player_threes: [1, 2, 3, 4, 5, 6, 7],
    player_pass_yds: [150, 175, 200, 225, 250, 275, 300, 325, 350, 375, 400],
    player_rush_yds: [20, 30, 40, 50, 60, 70, 80, 90, 100, 125, 150, 175, 200],
    player_reception_yds: [20, 30, 40, 50, 60, 70, 80, 90, 100, 125, 150, 175, 200],
    player_receptions: [2, 3, 4, 5, 6, 7, 8, 9, 10],
    player_shots: [1, 2, 3, 4, 5],
    player_shots_on_target: [1, 2, 3, 4, 5],
    player_anytime_td: [0.5, 1.5, 2.5],
    player_goal_scorer_anytime: [0.5, 1.5, 2.5],
};

const BASE_MARKET_MAP: Record<string, string> = {
    player_points: 'points',
    player_rebounds: 'rebounds',
    player_assists: 'assists',
    player_threes: 'threes',
    player_pass_yds: 'pass_yds',
    player_rush_yds: 'rush_yds',
    player_reception_yds: 'reception_yds',
    player_pass_tds: 'pass_tds',
    player_receptions: 'receptions',
    player_anytime_td: 'anytime_td',
    player_goal_scorer_anytime: 'goal_scorer_anytime',
    player_shots_on_target: 'shots_on_target',
    player_shots: 'shots',
};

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

        const providerChain = getOddsProviderChain();
        if (providerChain.length === 0) throw new Error('Odds API Key missing (PROPLINE_API_KEY or ODDS_API_KEY)');
        const primaryProvider = providerChain[0];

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

        // 1. Clean up stale props (capped to 250 per run so a single sync never exhausts daily read/delete quotas)
        const MAX_CLEANUP_PER_RUN = 250;
        try {
            if (db && canSpendFirestore({ reads: MAX_CLEANUP_PER_RUN, deletes: MAX_CLEANUP_PER_RUN })) {
                const sixHoursAgo = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
                const stalePropsSnapshot = await db.collection('player_props')
                    .where('commenceTime', '<', sixHoursAgo)
                    .limit(MAX_CLEANUP_PER_RUN)
                    .get();
                recordFirestoreUsage({ reads: Math.max(1, stalePropsSnapshot.size), source: 'sync-player-props:cleanup-read' });

                if (!stalePropsSnapshot.empty) {
                    console.log(`[PLAYER PROPS API] Cleaning up ${stalePropsSnapshot.size} stale player props (cap ${MAX_CLEANUP_PER_RUN}/run)...`);
                    let deleteBatch = db.batch();
                    let deleteCount = 0;
                    for (const doc of stalePropsSnapshot.docs) {
                        deleteBatch.delete(doc.ref);
                        deleteCount++;
                        if (deleteCount % 450 === 0) {
                            await deleteBatch.commit();
                            deleteBatch = db.batch();
                        }
                    }
                    if (deleteCount % 450 !== 0) {
                        await deleteBatch.commit();
                    }
                    recordFirestoreUsage({ deletes: deleteCount, source: 'sync-player-props:cleanup-delete' });
                    console.log(`[PLAYER PROPS API] Successfully cleaned up ${deleteCount} stale props.`);
                }
            } else if (db) {
                console.warn('[PLAYER PROPS API] Skipped stale cleanup to preserve daily Firestore quota.');
            }
        } catch (cleanupErr) {
            console.warn("[PLAYER PROPS API] Skipped stale props cleanup:", cleanupErr);
        }

        // 2. Fetch active events for the sport
        const { sportKey, markets } = SPORT_CONFIG[sport];

        let events: any[] | null = null;
        let activeProvider = primaryProvider;
        for (const cfg of providerChain) {
            const eventsRes = await fetch(buildProviderUrl(cfg, `/sports/${sportKey}/events`), { headers: cfg.headers });
            if (eventsRes.ok) {
                const json = await eventsRes.json();
                if (Array.isArray(json)) {
                    events = json;
                    activeProvider = cfg;
                    break;
                }
            }
            console.warn(`[PLAYER PROPS API] Events fetch failed via ${cfg.provider}: HTTP ${eventsRes.status}`);
        }
        if (!events) throw new Error('Failed to fetch events from configured odds provider(s)');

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

            console.log(`[PLAYER PROPS API] Fetching props for ${event.away_team} @ ${event.home_team} via ${activeProvider.provider}...`);

            const requestMarkets =
                activeProvider.provider === 'propline' && sport === 'EPL'
                    ? markets.replace('player_goal_scorer_anytime', 'anytime_goal_scorer')
                    : markets;
            const propsUrl = buildProviderUrl(activeProvider, `/sports/${sportKey}/events/${event.id}/odds`, {
                regions: 'us',
                markets: requestMarkets,
                oddsFormat: 'american',
                bookmakers: 'fanduel,draftkings,pinnacle',
            });
            const propsRes = await fetch(propsUrl, { headers: activeProvider.headers });

            const rem = getRemainingFromHeaders(propsRes, activeProvider);
            if (rem !== null) remainingCredits = rem;

            if (!propsRes.ok) {
                console.error(`[PLAYER PROPS API] Failed to fetch props for ${event.id}: ${propsRes.status}`);
                if (propsRes.status === 401 || propsRes.status === 403) break;
                continue;
            }

            const gameOdds = await propsRes.json();
            eventsSynced++;
            if (!gameOdds.bookmakers || gameOdds.bookmakers.length === 0) continue;

            // Merge ALL player markets across preferred bookmakers.
            // Note: PropLine emits a SEPARATE market object per player and per line_type
            // ('main' vs 'milestone' vs 'alternate'), so never dedupe purely by marketKey.
            const bkPriority = ['fanduel', 'draftkings', 'pinnacle'];
            const sortedBooks = [...gameOdds.bookmakers].sort((a: any, b: any) => {
                const ia = bkPriority.indexOf(a.key);
                const ib = bkPriority.indexOf(b.key);
                return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            });

            const mainPlayerMarketMap = new Map<string, any>();
            const milestoneCandidateMap = new Map<string, any>();

            for (const bookmaker of sortedBooks) {
                if (!bookmaker.markets || bookmaker.markets.length === 0) continue;

                // Process 'main' markets before 'milestone' / 'alternate' within each book
                const sortedMarkets = [...bookmaker.markets].sort((a: any, b: any) => {
                    const rank = (m: any) => (!m?.line_type || m.line_type === 'main' ? 0 : 1);
                    return rank(a) - rank(b);
                });

                for (const market of sortedMarkets) {
                    const marketKey = MARKET_KEY_ALIASES[market.key] || market.key;
                    if (!Array.isArray(market.outcomes) || market.outcomes.length === 0) continue;

                    const marketDisplayName = getMarketDisplayName(marketKey, sport);
                    const isOneSided = ONE_SIDED_MARKETS.has(marketKey);
                    const isNonMainMarket = Boolean(market.line_type && market.line_type !== 'main');

                    // Collect outcomes scoped to this single market entry so Over/Under pairs stay together
                    const entryPlayers = new Map<string, { main?: any; alts: any[] }>();

                    for (const outcome of market.outcomes) {
                        const parsed = parseProviderPropOutcome(outcome, isOneSided);
                        if (!parsed) continue;

                        const safePlayerId = parsed.playerName.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '');
                        if (!safePlayerId) continue;

                        let bucket = entryPlayers.get(parsed.playerName);
                        if (!bucket) {
                            bucket = { alts: [] };
                            entryPlayers.set(parsed.playerName, bucket);
                        }

                        if (!parsed.isAlt && !isNonMainMarket) {
                            if (!bucket.main) {
                                bucket.main = {
                                    id: `${event.id}_${safePlayerId}_${marketKey}`,
                                    gameId: String(event.id),
                                    playerName: parsed.playerName,
                                    playerId: safePlayerId,
                                    matchup: `${event.away_team} @ ${event.home_team}`,
                                    commenceTime: event.commence_time,
                                    market: marketDisplayName,
                                    marketKey,
                                    sport,
                                    isAlt: false,
                                    line: parsed.line,
                                    updatedAt: new Date().toISOString(),
                                };
                            }
                            if (parsed.side === 'over') {
                                bucket.main.line = parsed.line;
                                bucket.main.overOdds = parsed.price;
                            } else if (parsed.side === 'under') {
                                bucket.main.line = parsed.line;
                                bucket.main.underOdds = parsed.price;
                            } else if (parsed.side === 'yes') {
                                bucket.main.line = parsed.line;
                                bucket.main.overOdds = parsed.price;
                                bucket.main.underOdds = null;
                            }
                        } else if (parsed.side === 'over' || parsed.side === 'yes') {
                            const lineToken = String(parsed.line).replace('.', 'p');
                            bucket.alts.push({
                                id: `${event.id}_${safePlayerId}_${marketKey}_${lineToken}_alt`,
                                gameId: String(event.id),
                                playerName: parsed.playerName,
                                playerId: safePlayerId,
                                matchup: `${event.away_team} @ ${event.home_team}`,
                                commenceTime: event.commence_time,
                                market: marketDisplayName,
                                marketKey,
                                sport,
                                isAlt: true,
                                line: parsed.line,
                                overOdds: parsed.price,
                                underOdds: null,
                                updatedAt: new Date().toISOString(),
                            });
                        }
                    }

                    for (const [playerName, bucket] of entryPlayers.entries()) {
                        const baseKey = `${playerName}\u0000${marketKey}`;
                        if (bucket.main) {
                            const isCompleteMain = isOneSided
                                ? bucket.main.overOdds !== undefined
                                : bucket.main.line !== undefined &&
                                  bucket.main.overOdds !== undefined &&
                                  bucket.main.underOdds !== undefined;
                            // First book with a complete main line wins (fanduel -> draftkings -> pinnacle)
                            if (isCompleteMain && !mainPlayerMarketMap.has(baseKey)) {
                                mainPlayerMarketMap.set(baseKey, bucket.main);
                            }
                        }
                        if (bucket.alts.length > 0) {
                            const existing = milestoneCandidateMap.get(baseKey) || [];
                            for (const alt of bucket.alts) {
                                if (!existing.some((e: any) => e.line === alt.line)) {
                                    existing.push(alt);
                                }
                            }
                            milestoneCandidateMap.set(baseKey, existing);
                        }
                    }
                }
            }

            // 1. Bulk `player_props` collection & global `snapshots/player_props`:
            //    save all main O/U lines + compact fallback milestones ONLY when a player lacks a main line.
            const propsToSave: Array<{ id: string; data: Record<string, any> }> = [];
            for (const prop of mainPlayerMarketMap.values()) {
                propsToSave.push({ id: prop.id, data: prop });
                count++;
            }
            for (const [baseKey, alts] of milestoneCandidateMap.entries()) {
                if (mainPlayerMarketMap.has(baseKey)) continue;
                const ranked = alts
                    .filter((a: any) => a.overOdds >= -450 && a.overOdds <= 600)
                    .sort((a: any, b: any) => Math.abs(a.overOdds) - Math.abs(b.overOdds))
                    .slice(0, sport === 'EPL' ? 3 : 2);
                for (const prop of ranked) {
                    propsToSave.push({ id: prop.id, data: prop });
                    count++;
                }
            }

            // 2. Per-game snapshot `snapshots/props_<gameId>` (Option B):
            //    1 Firestore write per game containing ALL main lines + FULL curated alt ladders!
            const gameSnapshotProps: any[] = [];
            const toSnapshotItem = (p: any) => ({
                id: p.id,
                gameId: p.gameId,
                sport: p.sport,
                matchup: p.matchup,
                commenceTime: p.commenceTime,
                playerId: p.playerId,
                playerName: p.playerName,
                market: BASE_MARKET_MAP[p.marketKey] || String(p.marketKey || p.market || '').replace(/^player_/, '').toLowerCase(),
                marketKey: p.marketKey,
                line: Number(p.line ?? 0),
                overOdds: Number(p.overOdds ?? 0),
                underOdds: p.underOdds === null || p.underOdds === undefined ? null : Number(p.underOdds),
                isAlt: Boolean(p.isAlt),
                updatedAt: p.updatedAt,
            });

            for (const prop of mainPlayerMarketMap.values()) {
                gameSnapshotProps.push(toSnapshotItem(prop));
            }
            for (const alts of milestoneCandidateMap.values()) {
                for (const alt of alts) {
                    if (alt.overOdds < -600 || alt.overOdds > 750) continue;
                    // Keep EVERY real sportsbook alternate milestone between -600 and +600
                    // (e.g. 18+ Pts, 8+ Pts, 3+/5+/7+/9+ Reb, 5+/7+ Ast) so Parlay Builder can
                    // always hit lower target multipliers like 2x in 3-4 legs across every game.
                    // Only filter extreme longshots (+601..+750) to clean round milestones.
                    if (alt.overOdds > 600) {
                        const targets = CLEAN_ALT_TARGETS[alt.marketKey];
                        if (targets && !targets.includes(alt.line)) continue;
                    }
                    gameSnapshotProps.push(toSnapshotItem(alt));
                }
            }

            if (gameSnapshotProps.length > 0 && canSpendFirestore({ writes: 1 })) {
                try {
                    await writeGamePropsSnapshot(String(event.id), gameSnapshotProps);
                } catch (gsErr: any) {
                    console.warn(`[PLAYER PROPS API] Per-game snapshot write failed for ${event.id}:`, gsErr?.message);
                }
            }

            if (propsToSave.length > 0) {
                if (canSpendFirestore({ writes: propsToSave.length })) {
                    await batchSetRestDocs('player_props', propsToSave);
                } else {
                    console.warn(`[PLAYER PROPS API] Daily write budget reached; stopping before writing ${propsToSave.length} props.`);
                    break;
                }
            }

            // Small delay to respect rate limits
            await new Promise(r => setTimeout(r, 250));
        }

        if (count > 0) {
            try {
                await publishPlayerPropsSnapshot();
            } catch (snapErr: any) {
                console.warn('[PLAYER PROPS API] Snapshot publish skipped:', snapErr?.message);
            }
            invalidatePlayerPropsCache();
        }
        console.log(`[PLAYER PROPS API] Successfully synced ${count} ${sport} props across ${eventsSynced} event(s).`);
        return NextResponse.json({ success: true, provider: activeProvider.provider, count, eventsSynced, sport, remainingCredits });
    } catch (error: any) {
        console.error("[PLAYER PROPS API] Error:", error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

export async function GET(request: NextRequest) {
    // Standardize GET request to call the same logic
    return POST(request);
}
