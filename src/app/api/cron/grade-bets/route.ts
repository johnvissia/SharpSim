import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase';
import { FieldValue } from 'firebase-admin/firestore';
import type { ParlayLeg, SportName, UserBet } from '@/lib/types';
import { isRealMoneyBet } from '@/lib/bet-utils';
import {
  type EspnScoreboardEvent,
  type ParsedBoxScorePlayer,
  resolveCanonicalSport,
  getEspnSportPath,
  formatEtDateYYYYMMDD,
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
const DAY_MS = 24 * 60 * 60 * 1000;
const TRACKING_RETENTION_DAYS = 14;
const TRACKING_RETENTION_MS = TRACKING_RETENTION_DAYS * DAY_MS;
const TRACKING_DOC_COLLECTION = 'system';
const TRACKING_DOC_ID = 'grading_state';

// Sports checked on every run via ESPN's free public scoreboards (0 Firestore reads)
const TRACKED_SPORTS: Array<{ sport: SportName; sportPath: string }> = [
  { sport: 'NBA', sportPath: 'basketball/nba' },
  { sport: 'NFL', sportPath: 'football/nfl' },
  { sport: 'MLB', sportPath: 'baseball/mlb' },
  { sport: 'NCAAM', sportPath: 'basketball/mens-college-basketball' },
  { sport: 'EPL', sportPath: 'soccer/eng.1' },
  { sport: 'UCL', sportPath: 'soccer/uefa.champions' },
  { sport: 'NHL', sportPath: 'hockey/nhl' },
];

interface PendingBetEntry {
  betId: string;
  userId: string;
  bet: UserBet;
  docRef: FirebaseFirestore.DocumentReference;
}

interface GradingStateDoc {
  gradedEvents: Record<string, number>;
  trackedCount: number;
  retentionDays: number;
  lastCheckedAt: string;
  updatedAt: string;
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

  const expected = `Bearer ${secret}`;
  const provided = request.headers.get('Authorization') || '';

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Return unique ET YYYYMMDD dates covering recent completed and active games.
 * [-2, -1, 0] covers 2 days prior through today in America/New_York so delayed
 * outages or late west-coast finishes are still caught automatically.
 */
function getRecentEtDatesYYYYMMDD(nowMs: number, dayOffsets: number[] = [-2, -1, 0]): string[] {
  const dates = new Set<string>();
  for (const offset of dayOffsets) {
    const d = formatEtDateYYYYMMDD(new Date(nowMs + offset * DAY_MS));
    if (d) dates.add(d);
  }
  return Array.from(dates);
}

/**
 * Keep only event IDs recorded within the last 14 days.
 */
function pruneGradedEvents(
  raw: unknown,
  nowMs: number
): { kept: Record<string, number>; prunedCount: number } {
  const cutoffMs = nowMs - TRACKING_RETENTION_MS;
  const kept: Record<string, number> = {};
  let prunedCount = 0;

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [eventId, value] of Object.entries(raw as Record<string, unknown>)) {
      const ts =
        typeof value === 'number'
          ? value
          : typeof value === 'string'
            ? new Date(value).getTime()
            : NaN;
      if (eventId && Number.isFinite(ts) && ts >= cutoffMs) {
        kept[eventId] = ts;
      } else {
        prunedCount++;
      }
    }
  }

  return { kept, prunedCount };
}

async function fetchScoreboards(
  targets: Array<{ sport: SportName; sportPath: string; date: string }>,
  eventsById: Map<string, EspnScoreboardEvent>,
  allEvents: EspnScoreboardEvent[],
  errors: string[]
): Promise<void> {
  await Promise.allSettled(
    targets.map(async ({ sport, sportPath, date }) => {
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
}

async function handleGradeBets(request: NextRequest) {
  // 1. Strict CRON_SECRET Authorization: Bearer authentication (constant-time comparison)
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const nowMs = Date.now();
  const force = request.nextUrl.searchParams.get('force') === 'true';
  const errors: string[] = [];
  let skipped = 0;
  let gradedBets = 0;
  let updatedParlayLegs = 0;

  try {
    // 2. ESPN-first check (0 Firestore reads): fetch recent free scoreboards across tracked sports
    const eventsById = new Map<string, EspnScoreboardEvent>();
    const allEvents: EspnScoreboardEvent[] = [];
    const fetchedScoreboardKeys = new Set<string>();
    const recentDates = getRecentEtDatesYYYYMMDD(nowMs, [-2, -1, 0]);
    const initialTargets: Array<{ sport: SportName; sportPath: string; date: string }> = [];

    for (const { sport, sportPath } of TRACKED_SPORTS) {
      for (const date of recentDates) {
        const key = `${sportPath}:${date}`;
        if (!fetchedScoreboardKeys.has(key)) {
          fetchedScoreboardKeys.add(key);
          initialTargets.push({ sport, sportPath, date });
        }
      }
    }

    await fetchScoreboards(initialTargets, eventsById, allEvents, errors);

    const finishedEvents = allEvents.filter(e => e.state === 'final' || e.state === 'canceled');

    // 3. Read single tracking doc (system/grading_state) to skip already-graded games
    const stateRef = db.collection(TRACKING_DOC_COLLECTION).doc(TRACKING_DOC_ID);
    const stateSnap = await stateRef.get();
    const stateData = stateSnap.exists ? (stateSnap.data() as Partial<GradingStateDoc>) : undefined;
    const { kept: gradedEvents, prunedCount } = pruneGradedEvents(stateData?.gradedEvents, nowMs);

    const newFinishedEvents = force
      ? finishedEvents
      : finishedEvents.filter(ev => !(ev.id in gradedEvents));

    // Fast exit: 1 Firestore read, 0 bet queries when no new game has finished
    if (!force && newFinishedEvents.length === 0) {
      if (prunedCount > 0) {
        const iso = new Date(nowMs).toISOString();
        await db.runTransaction(async tx => {
          const fresh = await tx.get(stateRef);
          const freshRaw = fresh.exists ? (fresh.data() as Partial<GradingStateDoc>)?.gradedEvents : undefined;
          const { kept } = pruneGradedEvents(freshRaw, nowMs);
          tx.set(stateRef, {
            gradedEvents: kept,
            trackedCount: Object.keys(kept).length,
            retentionDays: TRACKING_RETENTION_DAYS,
            lastCheckedAt: iso,
            updatedAt: iso,
          } satisfies GradingStateDoc);
        });
      }

      return NextResponse.json({
        checkedBets: 0,
        espnFinishedChecked: finishedEvents.length,
        newFinishedGames: 0,
        finishedGamesFound: 0,
        gradedBets: 0,
        updatedParlayLegs: 0,
        skipped: 0,
        trackedGameCount: Object.keys(gradedEvents).length,
        prunedGameIds: prunedCount,
        skippedReason: 'no_new_finished_games',
        errors,
      });
    }

    // 4. Only now query Firestore for pending bets (collectionGroup index on bets.status)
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

    // If ?force=true and pending bets reference older dates not yet fetched, fetch those too
    if (force && qualifying.length > 0) {
      const extraTargets: Array<{ sport: SportName; sportPath: string; date: string }> = [];
      const registerLegTarget = (sportRaw?: string, commenceTime?: string) => {
        const sport = resolveCanonicalSport(sportRaw);
        const sportPath = getEspnSportPath(sportRaw);
        if (!sport || !sportPath || !commenceTime) return;
        for (const date of getCandidateDatesYYYYMMDD(commenceTime)) {
          const key = `${sportPath}:${date}`;
          if (!fetchedScoreboardKeys.has(key)) {
            fetchedScoreboardKeys.add(key);
            extraTargets.push({ sport, sportPath, date });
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

      if (extraTargets.length > 0) {
        await fetchScoreboards(extraTargets, eventsById, allEvents, errors);
      }
    }

    const allFinishedEvents = allEvents.filter(e => e.state === 'final' || e.state === 'canceled');
    const retryEventIds = new Set<string>();
    const settledAt = new Date(nowMs).toISOString();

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

    if (qualifying.length > 0) {
      // 5. Identify which finished events need a single ESPN summary box-score fetch for player props
      const summaryNeeded = new Map<string, EspnScoreboardEvent>();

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
          const ev = matchTarget(
            t.sport || bet.sport,
            t.commenceTime,
            t.gameId,
            t.espnEventId,
            t.matchup,
            t.pick
          );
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
              retryEventIds.add(ev.id);
              errors.push(`ESPN summary ${ev.sportPath} ${ev.id}: HTTP ${res.status}`);
              return;
            }
            const json = await res.json();
            const parsedBox = parseEspnSummaryBoxScore(ev.sport, json);
            // If ESPN just flipped to STATUS_FINAL before populating box score rows, retry next run
            if (parsedBox.byId.size === 0 && parsedBox.byName.size === 0) {
              retryEventIds.add(ev.id);
              errors.push(`ESPN summary ${ev.sportPath} ${ev.id}: box score empty, will retry`);
              return;
            }
            boxScoresByEventId.set(ev.id, parsedBox);
          } catch (err: any) {
            retryEventIds.add(ev.id);
            errors.push(`ESPN summary ${ev.sportPath} ${ev.id}: ${err?.message || 'fetch failed'}`);
          }
        })
      );

      // 6. Grade & atomically settle every qualifying bet in its own Firestore Transaction
      for (const entry of qualifying) {
        const { betId, userId, bet, docRef } = entry;
        const userRef = db.collection('users').doc(userId);
        const isLiveBet = isRealMoneyBet(bet);
        const touchedEventIds = new Set<string>();

        try {
          if (bet.betType === 'parlay' && Array.isArray(bet.legs) && bet.legs.length > 0) {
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
                touchedEventIds.add(ev.id);
                proposedLegUpdates.set(idx, {
                  result: 'push',
                  espnEventId: ev.id,
                  finalScore: 'CANCELED',
                });
                return;
              }
              if (ev.state !== 'final') return;

              touchedEventIds.add(ev.id);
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
              touchedEventIds.add(ev.id);
              result = 'push';
              finalScore = 'CANCELED';
            } else if (ev.state === 'final') {
              touchedEventIds.add(ev.id);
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

            // Atomic double-grade-proof transaction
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
          for (const id of touchedEventIds) {
            retryEventIds.add(id);
          }
          errors.push(`Bet ${betId}: ${err?.message || 'settlement failed'}`);
        }
      }
    }

    // 7. Atomically record newly processed event IDs (skip any with transient failures)
    //    and prune entries older than 14 days.
    const eventIdsToRecord = allFinishedEvents
      .map(ev => ev.id)
      .filter(id => !retryEventIds.has(id));

    let trackedGameCount = Object.keys(gradedEvents).length;
    if (eventIdsToRecord.length > 0 || prunedCount > 0) {
      trackedGameCount = await db.runTransaction(async tx => {
        const freshSnap = await tx.get(stateRef);
        const freshRaw = freshSnap.exists
          ? (freshSnap.data() as Partial<GradingStateDoc>)?.gradedEvents
          : undefined;
        const { kept } = pruneGradedEvents(freshRaw, nowMs);

        for (const id of eventIdsToRecord) {
          if (!(id in kept)) {
            kept[id] = nowMs;
          }
        }

        const nextState: GradingStateDoc = {
          gradedEvents: kept,
          trackedCount: Object.keys(kept).length,
          retentionDays: TRACKING_RETENTION_DAYS,
          lastCheckedAt: settledAt,
          updatedAt: settledAt,
        };
        tx.set(stateRef, nextState);
        return nextState.trackedCount;
      });
    }

    return NextResponse.json({
      checkedBets: qualifying.length,
      espnFinishedChecked: allFinishedEvents.length,
      newFinishedGames: newFinishedEvents.length,
      finishedGamesFound: allFinishedEvents.length,
      gradedBets,
      updatedParlayLegs,
      skipped,
      trackedGameCount,
      deferredForRetry: retryEventIds.size,
      prunedGameIds: prunedCount,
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
