import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase';
import { fetchEspnSchedule } from '@/lib/espn';
import { gradeUserBets } from '@/lib/bet-grading';
import type { CompletedGame, UserBet } from '@/lib/types';
import { FieldValue } from 'firebase-admin/firestore';
import { verifyApiAuth } from '@/lib/api-auth';
import { assertFirestoreBudget, recordFirestoreUsage } from '@/lib/firestore-quota';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
    const authResult = await verifyApiAuth(request);
    if (!authResult.authorized) {
        return authResult.errorResponse!;
    }
    return handleSyncUserBets(request);
}

export async function POST(request: NextRequest) {
    const authResult = await verifyApiAuth(request);
    if (!authResult.authorized) {
        return authResult.errorResponse!;
    }
    return handleSyncUserBets(request);
}

async function handleSyncUserBets(request: NextRequest) {
    try {
        const reqUrl = new URL(request.url);
        const targetUserId = reqUrl.searchParams.get('userId');

        console.log(`[sync-user-bets] Starting user bet grading process${targetUserId ? ` for user ${targetUserId}` : ' for all users'}...`);

        // 1. Query pending bets FIRST so we exit with minimal reads when nothing is pending
        //    (avoids ever scanning 48k+ completed_player_stats or 3k+ completed_games needlessly).
        const pendingBets: Array<{ bet: UserBet; userId: string; docRef: FirebaseFirestore.DocumentReference }> = [];

        if (targetUserId) {
            try {
                assertFirestoreBudget({ reads: 25 }, 'sync-user-bets:pending');
                const betsSnapshot = await db.collection('users')
                    .doc(targetUserId)
                    .collection('bets')
                    .where('status', '==', 'pending')
                    .get();
                recordFirestoreUsage({ reads: Math.max(1, betsSnapshot.size), source: 'sync-user-bets:pending' });

                betsSnapshot.forEach(doc => {
                    pendingBets.push({
                        bet: { ...doc.data() as UserBet, id: doc.id },
                        userId: targetUserId,
                        docRef: doc.ref,
                    });
                });
            } catch (e: any) {
                console.error(`[sync-user-bets] Error fetching bets for user ${targetUserId}:`, e.message);
            }
        } else {
            try {
                assertFirestoreBudget({ reads: 50 }, 'sync-user-bets:users');
                const usersSnapshot = await db.collection('users').get();
                recordFirestoreUsage({ reads: Math.max(1, usersSnapshot.size), source: 'sync-user-bets:users' });
                for (const userDoc of usersSnapshot.docs) {
                    try {
                        const betsSnapshot = await db.collection('users')
                            .doc(userDoc.id)
                            .collection('bets')
                            .where('status', '==', 'pending')
                            .get();
                        recordFirestoreUsage({ reads: Math.max(1, betsSnapshot.size), source: 'sync-user-bets:pending' });

                        betsSnapshot.forEach(doc => {
                            pendingBets.push({
                                bet: { ...doc.data() as UserBet, id: doc.id },
                                userId: userDoc.id,
                                docRef: doc.ref,
                            });
                        });
                    } catch (e: any) {
                        console.warn(`[sync-user-bets] Error fetching bets for user ${userDoc.id}:`, e.message);
                    }
                }
            } catch (e: any) {
                console.error('[sync-user-bets] Error fetching users list:', e.message);
            }
        }

        console.log(`[sync-user-bets] Found ${pendingBets.length} pending user bets to evaluate.`);

        if (pendingBets.length === 0) {
            return NextResponse.json({
                success: true,
                message: 'No pending bets found to grade.',
                gradedCount: 0,
                totalPayout: 0
            });
        }

        // 2. Fetch completed games from ESPN schedule (0 Firestore reads, covers past 4 days & today)
        const espnGames = await fetchEspnSchedule();
        const completedGamesMap = new Map<string, CompletedGame>();

        for (const game of espnGames) {
            if (game.liveScore && (game.completed || game.statusState === 'post')) {
                completedGamesMap.set(game.id, {
                    id: game.id,
                    sportKey: game.sport,
                    commenceTime: game.startTime,
                    homeTeam: game.homeTeam.name,
                    awayTeam: game.awayTeam.name,
                    homeScore: game.liveScore.home,
                    awayScore: game.liveScore.away,
                    completed: true,
                });
            }
        }

        // 3. Only load recent completed_games (bounded window, never full 3k+ collection scan)
        try {
            const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
            assertFirestoreBudget({ reads: 150 }, 'sync-user-bets:completed_games');
            const completedGamesSnapshot = await db
                .collection('completed_games')
                .where('commenceTime', '>=', fourteenDaysAgo)
                .limit(300)
                .get();
            recordFirestoreUsage({ reads: Math.max(1, completedGamesSnapshot.size), source: 'sync-user-bets:completed_games' });
            completedGamesSnapshot.forEach(doc => {
                const cg = doc.data() as CompletedGame;
                if (cg.id && cg.homeScore !== undefined && cg.awayScore !== undefined) {
                    if (!completedGamesMap.has(cg.id)) {
                        completedGamesMap.set(cg.id, cg);
                    }
                }
            });
        } catch (e: any) {
            console.warn('[sync-user-bets] Error reading recent completed_games:', e.message);
        }

        console.log(`[sync-user-bets] Loaded ${completedGamesMap.size} completed games for grading.`);

        // 4. Only query completed_player_stats for pending player-prop bets (NEVER full 48k+ scan!)
        const completedPlayerStatsMap = new Map<string, any>();
        const neededGameIds = new Set<string>();
        for (const { bet } of pendingBets) {
            if (bet.betType === 'player_prop' && bet.gameId) {
                neededGameIds.add(bet.gameId);
            }
            if (bet.betType === 'parlay' && Array.isArray(bet.legs)) {
                for (const leg of bet.legs) {
                    if (leg.betType === 'player_prop' && leg.gameId) {
                        neededGameIds.add(leg.gameId);
                    }
                }
            }
        }
        if (neededGameIds.size > 0) {
            try {
                const gameIdArr = Array.from(neededGameIds).slice(0, 30);
                assertFirestoreBudget({ reads: gameIdArr.length * 25 }, 'sync-user-bets:completed_player_stats');
                const playerStatsSnapshot = await db
                    .collection('completed_player_stats')
                    .where('gameId', 'in', gameIdArr)
                    .limit(500)
                    .get();
                recordFirestoreUsage({ reads: Math.max(1, playerStatsSnapshot.size), source: 'sync-user-bets:completed_player_stats' });
                playerStatsSnapshot.forEach(doc => {
                    completedPlayerStatsMap.set(doc.id, doc.data());
                });
            } catch (e: any) {
                console.warn('[sync-user-bets] Error reading scoped completed_player_stats:', e.message);
            }
        }

        // 5. Grade pending bets
        const betsToGrade = pendingBets.map(pb => pb.bet);
        const { updates, totalPayout } = gradeUserBets(betsToGrade, completedGamesMap, completedPlayerStatsMap);

        const gradedDetails: any[] = [];
        let totalPayoutApplied = 0;

        // 6. Apply updates to Firestore
        for (const update of updates) {
            const matchItem = pendingBets.find(pb => pb.bet.id === update.betId);
            if (!matchItem) continue;

            const { bet, userId, docRef } = matchItem;
            const newStatus = update.payload.status;

            console.log(`[sync-user-bets] Updating bet ${bet.id} for user ${userId} -> status: ${newStatus}`);

            await docRef.update({
                ...update.payload,
                gradedAt: new Date().toISOString(),
            });
            recordFirestoreUsage({ writes: 1, source: 'sync-user-bets:grade' });

            let payoutForThisBet = 0;
            if (newStatus === 'won') {
                payoutForThisBet = bet.potentialWinnings || 0;
            } else if (newStatus === 'push') {
                payoutForThisBet = bet.stake || 0;
            }

            if (payoutForThisBet > 0) {
                try {
                    await db.collection('users').doc(userId).update({
                        balance: FieldValue.increment(payoutForThisBet)
                    });
                    recordFirestoreUsage({ writes: 1, source: 'sync-user-bets:payout' });
                    totalPayoutApplied += payoutForThisBet;
                    console.log(`[sync-user-bets] Credited +${payoutForThisBet} coins to user ${userId}`);
                } catch (e: any) {
                    console.error(`[sync-user-bets] Failed to update balance for user ${userId}:`, e.message);
                }
            }

            gradedDetails.push({
                betId: bet.id,
                userId,
                pick: bet.pick,
                matchup: bet.matchup,
                oldStatus: bet.status,
                newStatus,
                payout: payoutForThisBet
            });
        }

        return NextResponse.json({
            success: true,
            gradedCount: updates.length,
            totalPayout: totalPayoutApplied,
            details: gradedDetails
        });

    } catch (error: any) {
        console.error('[sync-user-bets] Error during user bets sync:', error);
        return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }
}
