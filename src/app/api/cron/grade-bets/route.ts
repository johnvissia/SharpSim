import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase';
import { FieldValue } from 'firebase-admin/firestore';
import type { ParlayLeg, UserBet } from '@/lib/types';
import { isRealMoneyBet } from '@/lib/bet-utils';
import {
  type EspnScoreboardEvent,
  type ParsedBoxScorePlayer,
  resolveCanonicalSport,
  getEspnSportPath,
  getCandidateDatesYYYYMMDD,
  parseEspnScoreboardEvents,
  findMatchingEspnEvent,
  gradeGameLine,
  parseEspnSummaryBoxScore,
  gradePlayerPropLeg,
  computeParlaySettlement,
  computeSingleSettlement,
} from '@/lib/espn-grading';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SIXTY_MIN_MS = 60 * 60 * 1000;

interface PendingBetEntry {
  betId: string;
  userId: string;
  bet: UserBet;
  docRef: FirebaseFirestore.DocumentReference;
}

function isBetReadyToCheck(bet: UserBet, nowMs: number): boolean {
  if (bet.status !== 'pending') return false;

  if (bet.betType === 'parlay' && Array.isArray(bet.legs) && bet.legs.length > 0) {
    return bet.legs.some(leg => {
      const st = leg.legStatus || leg.status || 'pending';
      if (st !== 'pending' || !leg.commenceTime) return false;
      const ms = new Date(leg.commenceTime).getTime();
      return Number.isFinite(ms) && ms <= nowMs;
    });
  }

  if (!bet.commenceTime) return false;
  const startMs = new Date(bet.commenceTime).getTime();
  return Number.isFinite(startMs) && nowMs - startMs >= SIXTY_MIN_MS;
}

function authorizeCron(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const authHeader = request.headers.get('Authorization') || '';
  return authHeader === `Bearer ${secret}`;
}

async function handleGradeBets(request: NextRequest) {
  // 1. Strict CRON_SECRET bearer authentication
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const nowMs = Date.now();
  const errors: string[] = [];
  let skipped = 0;
  let gradedBets = 0;
  let updatedParlayLegs = 0;

  try {
    // 2. Query all pending bets across users via Firebase Admin SDK
    // Falls back to scanning user subcollections if the collectionGroup index on `status` isn't deployed yet.
    const qualifying: PendingBetEntry[] = [];
    const considerDoc = (docSnap: FirebaseFirestore.QueryDocumentSnapshot) => {
      const data = docSnap.data() as UserBet;
      const userId = data.userId || docSnap.ref.parent.parent?.id || '';
      if (!userId) return;
      const bet: UserBet = { ...data, id: docSnap.id, userId };
      if (isBetReadyToCheck(bet, nowMs)) {
        qualifying.push({ betId: docSnap.id, userId, bet, docRef: docSnap.ref });
      }
    };

    try {
      const pendingSnap = await db
        .collectionGroup('bets')
        .where('status', '==', 'pending')
        .get();
      pendingSnap.forEach(considerDoc);
    } catch (cgErr: any) {
      if (String(cgErr?.message || '').includes('FAILED_PRECONDITION') || cgErr?.code === 9) {
        const usersSnap = await db.collection('users').get();
        await Promise.all(
          usersSnap.docs.map(async uDoc => {
            const snap = await uDoc.ref.collection('bets').where('status', '==', 'pending').get();
            snap.forEach(considerDoc);
          })
        );
      } else {
        throw cgErr;
      }
    }

    // Fast short-circuit: zero ESPN API calls when nothing qualifies
    if (qualifying.length === 0) {
      return NextResponse.json({
        checked: 0,
        graded: 0,
        checkedBets: 0,
        finishedGamesFound: 0,
        gradedBets: 0,
        updatedParlayLegs: 0,
        skipped: 0,
        errors: [],
      });
    }

    // 3. Collect unique (sportPath, YYYYMMDD) scoreboard fetches (ET date ± 1 day)
    const scoreboardKeys = new Map<string, { sport: NonNullable<ReturnType<typeof resolveCanonicalSport>>; sportPath: string; date: string }>();

    const registerLegTarget = (sportRaw?: string, commenceTime?: string) => {
      const sport = resolveCanonicalSport(sportRaw);
      const sportPath = getEspnSportPath(sportRaw);
      if (!sport || !sportPath || !commenceTime) return;
      for (const date of getCandidateDatesYYYYMMDD(commenceTime)) {
        const key = `${sportPath}:${date}`;
        if (!scoreboardKeys.has(key)) {
          scoreboardKeys.set(key, { sport, sportPath, date });
        }
      }
    };

    for (const entry of qualifying) {
      const { bet } = entry;
      if (bet.betType === 'parlay' && Array.isArray(bet.legs)) {
        for (const leg of bet.legs) {
          const st = leg.legStatus || leg.status || 'pending';
          if (st !== 'pending') continue;
          registerLegTarget(leg.sport || bet.sport, leg.commenceTime);
        }
      } else {
        registerLegTarget(bet.sport, bet.commenceTime);
      }
    }

    // 4. Fetch each unique ESPN scoreboard once
    const eventsById = new Map<string, EspnScoreboardEvent>();
    const allEvents: EspnScoreboardEvent[] = [];

    await Promise.allSettled(
      Array.from(scoreboardKeys.values()).map(async ({ sport, sportPath, date }) => {
        try {
          const url = `https://site.api.espn.com/apis/site/v2/sports/${sportPath}/scoreboard?dates=${date}`;
          const res = await fetch(url, { cache: 'no-store' });
          if (!res.ok) {
            errors.push(`ESPN scoreboard ${sportPath} ${date}: HTTP ${res.status}`);
            return;
          }
          const json = await res.json();
          const parsed = parseEspnScoreboardEvents(sport, sportPath, json);
          for (const ev of parsed) {
            if (!eventsById.has(ev.id)) {
              eventsById.set(ev.id, ev);
              allEvents.push(ev);
            }
          }
        } catch (err: any) {
          errors.push(`ESPN scoreboard ${sportPath} ${date}: ${err?.message || 'fetch failed'}`);
        }
      })
    );

    const finishedEvents = allEvents.filter(e => e.state === 'final' || e.state === 'canceled');

    // 5. Identify which finished events need a single ESPN summary box-score fetch for player props
    const summaryNeeded = new Map<string, EspnScoreboardEvent>();
    const matchTarget = (
      sport: string | undefined,
      commenceTime: string | undefined,
      gameId: string | undefined,
      espnEventId: string | undefined,
      matchup: string | undefined,
      pick: string | undefined
    ) =>
      findMatchingEspnEvent(
        { sport, commenceTime, gameId, espnEventId, matchup, pick },
        eventsById,
        allEvents
      );

    for (const entry of qualifying) {
      const { bet } = entry;
      const targets =
        bet.betType === 'parlay' && Array.isArray(bet.legs)
          ? bet.legs.filter(l => (l.legStatus || l.status || 'pending') === 'pending')
          : [
              {
                betType: bet.betType,
                sport: bet.sport,
                commenceTime: bet.commenceTime,
                gameId: bet.gameId,
                espnEventId: bet.espnEventId,
                matchup: bet.matchup,
                pick: bet.pick,
              },
            ];

      for (const t of targets) {
        if (t.betType !== 'player_prop') continue;
        const ev = matchTarget(t.sport || bet.sport, t.commenceTime, t.gameId, t.espnEventId, t.matchup, t.pick);
        if (ev && ev.state === 'final' && !summaryNeeded.has(ev.id)) {
          summaryNeeded.set(ev.id, ev);
        }
      }
    }

    // Fetch ESPN summary box score once per finished event with pending props
    const boxScoresByEventId = new Map<
      string,
      { byId: Map<string, ParsedBoxScorePlayer>; byName: Map<string, ParsedBoxScorePlayer> }
    >();

    await Promise.allSettled(
      Array.from(summaryNeeded.values()).map(async ev => {
        try {
          const url = `https://site.api.espn.com/apis/site/v2/sports/${ev.sportPath}/summary?event=${encodeURIComponent(ev.id)}`;
          const res = await fetch(url, { cache: 'no-store' });
          if (!res.ok) {
            errors.push(`ESPN summary ${ev.sportPath} ${ev.id}: HTTP ${res.status}`);
            return;
          }
          const json = await res.json();
          boxScoresByEventId.set(ev.id, parseEspnSummaryBoxScore(ev.sport, json));
        } catch (err: any) {
          errors.push(`ESPN summary ${ev.sportPath} ${ev.id}: ${err?.message || 'fetch failed'}`);
        }
      })
    );

    const settledAt = new Date().toISOString();

    // 6. Grade & atomically settle every qualifying bet in its own Firestore Transaction
    for (const entry of qualifying) {
      const { betId, userId, bet, docRef } = entry;
      const userRef = db.collection('users').doc(userId);
      const isLiveBet = isRealMoneyBet(bet);

      try {
        if (bet.betType === 'parlay' && Array.isArray(bet.legs) && bet.legs.length > 0) {
          // Compute proposed leg updates strictly against final/canceled events
          const proposedLegUpdates = new Map<
            number,
            { result: 'won' | 'lost' | 'push'; espnEventId: string; finalScore: string }
          >();

          bet.legs.forEach((leg, idx) => {
            const currentState = leg.legStatus || leg.status || 'pending';
            if (currentState !== 'pending') return;

            const ev = matchTarget(
              leg.sport || bet.sport,
              leg.commenceTime,
              leg.gameId,
              leg.espnEventId,
              leg.matchup,
              leg.pick
            );
            if (!ev) return;

            if (ev.state === 'canceled') {
              proposedLegUpdates.set(idx, {
                result: 'push',
                espnEventId: ev.id,
                finalScore: 'CANCELED',
              });
              return;
            }
            if (ev.state !== 'final') return;

            let result: 'won' | 'lost' | 'push' | null = null;
            if (leg.betType === 'player_prop') {
              const box = boxScoresByEventId.get(ev.id);
              if (box) result = gradePlayerPropLeg(leg, box);
            } else {
              result = gradeGameLine(leg.betType, leg.pick, ev);
            }

            if (result) {
              proposedLegUpdates.set(idx, {
                result,
                espnEventId: ev.id,
                finalScore: ev.finalScore,
              });
            }
          });

          if (proposedLegUpdates.size === 0) {
            skipped++;
            continue;
          }

          // Atomic double-grade-proof transaction
          const txResult = await db.runTransaction(async tx => {
            const freshSnap = await tx.get(docRef);
            if (!freshSnap.exists) return { changedLegs: 0, settled: false };
            const freshBet = freshSnap.data() as UserBet;
            if (freshBet.status !== 'pending' || !Array.isArray(freshBet.legs)) {
              return { changedLegs: 0, settled: false };
            }

            let changedLegs = 0;
            const nextLegs: ParlayLeg[] = freshBet.legs.map((leg, idx) => {
              const currentState = leg.legStatus || leg.status || 'pending';
              if (currentState !== 'pending') return leg;
              const upd = proposedLegUpdates.get(idx);
              if (!upd) return leg;

              changedLegs++;
              return {
                ...leg,
                status: upd.result,
                legStatus: upd.result,
                espnEventId: upd.espnEventId,
                finalScore: upd.finalScore,
                settledAt,
              };
            });

            if (changedLegs === 0) return { changedLegs: 0, settled: false };

            const settlement = computeParlaySettlement(
              Number(freshBet.stake) || 0,
              nextLegs,
              freshBet.profitBoostPercent
            );
            if (settlement.status !== 'pending') {
              tx.update(docRef, {
                legs: nextLegs,
                status: settlement.status,
                payout: settlement.payout,
                settledAt,
              });
              if (!isLiveBet && settlement.payout > 0) {
                tx.update(userRef, {
                  balance: FieldValue.increment(settlement.payout),
                  updatedAt: FieldValue.serverTimestamp(),
                });
              }
              return { changedLegs, settled: true };
            }

            tx.update(docRef, { legs: nextLegs });
            return { changedLegs, settled: false };
          });

          updatedParlayLegs += txResult.changedLegs;
          if (txResult.settled) gradedBets++;
          else if (txResult.changedLegs === 0) skipped++;
        } else {
          // Single bet (game line or player prop)
          const ev = matchTarget(
            bet.sport,
            bet.commenceTime,
            bet.gameId,
            bet.espnEventId,
            bet.matchup,
            bet.pick
          );
          if (!ev) {
            skipped++;
            continue;
          }

          let result: 'won' | 'lost' | 'push' | null = null;
          let finalScore = ev.finalScore;

          if (ev.state === 'canceled') {
            result = 'push';
            finalScore = 'CANCELED';
          } else if (ev.state === 'final') {
            if (bet.betType === 'player_prop') {
              const box = boxScoresByEventId.get(ev.id);
              if (box) {
                result = gradePlayerPropLeg(
                  {
                    playerId: bet.playerId,
                    playerName: bet.playerName,
                    pick: bet.pick,
                    market: bet.market,
                    line: bet.line,
                  },
                  box
                );
              }
            } else {
              result = gradeGameLine(bet.betType, bet.pick, ev);
            }
          } else {
            skipped++;
            continue;
          }

          if (!result) {
            skipped++;
            continue;
          }

          const payout = computeSingleSettlement(
            Number(bet.stake) || 0,
            Number(bet.potentialWinnings) || 0,
            Number(bet.odds) || 0,
            result
          );

          const didSettle = await db.runTransaction(async tx => {
            const freshSnap = await tx.get(docRef);
            if (!freshSnap.exists) return false;
            const freshBet = freshSnap.data() as UserBet;
            if (freshBet.status !== 'pending') return false;

            tx.update(docRef, {
              status: result,
              payout,
              finalScore,
              espnEventId: ev.id,
              settledAt,
            });
            if (!isLiveBet && payout > 0) {
              tx.update(userRef, {
                balance: FieldValue.increment(payout),
                updatedAt: FieldValue.serverTimestamp(),
              });
            }
            return true;
          });

          if (didSettle) gradedBets++;
          else skipped++;
        }
      } catch (err: any) {
        errors.push(`Bet ${betId}: ${err?.message || 'settlement failed'}`);
      }
    }

    return NextResponse.json({
      checkedBets: qualifying.length,
      finishedGamesFound: finishedEvents.length,
      gradedBets,
      updatedParlayLegs,
      skipped,
      errors,
    });
  } catch (err: any) {
    console.error('[cron/grade-bets] Fatal error:', err);
    return NextResponse.json(
      {
        error: err?.message || 'Internal grading error',
        checkedBets: 0,
        finishedGamesFound: 0,
        gradedBets,
        updatedParlayLegs,
        skipped,
        errors: [...errors, err?.message || 'Fatal error'],
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return handleGradeBets(request);
}

export async function POST(request: NextRequest) {
  return handleGradeBets(request);
}
