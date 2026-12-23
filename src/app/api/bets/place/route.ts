import { NextRequest, NextResponse } from 'next/server';
import { db, auth } from '@/lib/firebase';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import type { ParlayLeg, SportName, UserBet } from '@/lib/types';

export const dynamic = 'force-dynamic';

const FREEZE_BUFFER_MS = 15 * 60 * 1000;
const MAX_STAKE = 100_000;
const MAX_LEGS = 15;
const MIN_ODDS = -10_000;
const MAX_ODDS = 10_000;
const MAX_BOOST_PERCENT = 500;
const FIREBASE_API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || 'AIzaSyCsZFIQYt7yAUpRKM1-KZB0dg36_0WBSQE';

const ALLOWED_BET_TYPES = new Set(['moneyline', 'spread', 'total', 'player_prop']);

class HttpValidationError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface IncomingPick {
  gameId?: string;
  sport?: string;
  betType?: string;
  pick?: string;
  matchup?: string;
  commenceTime?: string;
  odds?: number;
  playerId?: string;
  playerName?: string;
  market?: string;
  line?: number;
  conference?: string;
  homeTeamName?: string;
  awayTeamName?: string;
  homeConference?: string;
  awayConference?: string;
}

async function verifyToken(idToken: string): Promise<string | null> {
  try {
    const decoded = await auth.verifyIdToken(idToken);
    if (decoded?.uid) return decoded.uid;
  } catch {
    // Fallback to Identity Toolkit REST
  }

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (res.ok) {
      const data = await res.json();
      if (data.users && data.users[0]?.localId) {
        return data.users[0].localId;
      }
    }
  } catch {
    // Fall through
  }

  return null;
}

function americanToDecimal(americanOdds: number): number {
  return americanOdds > 0 ? 1 + americanOdds / 100 : 1 + 100 / Math.abs(americanOdds);
}

function decimalToAmerican(dec: number): number {
  if (!Number.isFinite(dec) || dec <= 1.0001) return 0;
  return dec >= 2 ? Math.round((dec - 1) * 100) : Math.round(-100 / (dec - 1));
}

function extractCleanPlayerName(pickStr: string, marketStr?: string): string {
  const beforeDash = (pickStr || '').split(' - ')[0] || pickStr || '';
  const beforeOU = beforeDash.replace(/\s+(Over|Under)\b.*$/i, '').trim();
  if (marketStr) {
    const escaped = marketStr.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (escaped) {
      return beforeOU.replace(new RegExp(`\\s+${escaped}$`, 'i'), '').trim() || beforeOU;
    }
  }
  return beforeOU;
}

function validatePick(raw: IncomingPick, index: number, nowMs: number) {
  const label = `Selection ${index + 1}`;
  const gameId = typeof raw?.gameId === 'string' ? raw.gameId.trim() : '';
  const sport = typeof raw?.sport === 'string' ? raw.sport.trim() : '';
  const betType = typeof raw?.betType === 'string' ? raw.betType.trim() : '';
  const pick = typeof raw?.pick === 'string' ? raw.pick.trim() : '';
  const matchup = typeof raw?.matchup === 'string' && raw.matchup.trim() ? raw.matchup.trim() : pick;
  const commenceTime = typeof raw?.commenceTime === 'string' ? raw.commenceTime.trim() : '';
  const odds = Number(raw?.odds);

  if (!gameId || gameId.length > 128) {
    throw new HttpValidationError(400, `${label} is missing a valid game ID.`);
  }
  if (!sport || sport.length > 32) {
    throw new HttpValidationError(400, `${label} is missing a valid sport.`);
  }
  if (!ALLOWED_BET_TYPES.has(betType)) {
    throw new HttpValidationError(400, `${label} has an unsupported bet type.`);
  }
  if (!pick || pick.length > 200) {
    throw new HttpValidationError(400, `${label} is missing a valid pick.`);
  }
  if (!Number.isFinite(odds) || odds === 0 || odds < MIN_ODDS || odds > MAX_ODDS) {
    throw new HttpValidationError(400, `${label} has invalid odds.`);
  }

  // Enforce 15-minute pre-game lock window server-side
  const startMs = new Date(commenceTime).getTime();
  if (!commenceTime || !Number.isFinite(startMs)) {
    throw new HttpValidationError(400, `${label} is missing a valid game start time.`);
  }
  if (nowMs >= startMs - FREEZE_BUFFER_MS) {
    throw new HttpValidationError(
      400,
      `Bet unavailable: ${matchup} starts in less than 15 minutes (or has already started).`
    );
  }

  if (betType === 'player_prop') {
    const playerId = typeof raw?.playerId === 'string' ? raw.playerId.trim() : '';
    const market = typeof raw?.market === 'string' ? raw.market.trim() : '';
    const line = Number(raw?.line);
    if (!playerId || !market || !Number.isFinite(line)) {
      throw new HttpValidationError(400, `${label} is missing required player prop details.`);
    }
    const playerName =
      typeof raw?.playerName === 'string' && raw.playerName.trim()
        ? raw.playerName.trim()
        : undefined;
    return {
      gameId,
      sport: sport as SportName,
      betType: 'player_prop' as const,
      pick,
      matchup,
      commenceTime,
      odds: Math.round(odds),
      playerId,
      ...(playerName ? { playerName } : {}),
      market,
      line,
      homeTeamName: typeof raw?.homeTeamName === 'string' ? raw.homeTeamName.trim() : '',
      awayTeamName: typeof raw?.awayTeamName === 'string' ? raw.awayTeamName.trim() : '',
      homeConference: typeof raw?.homeConference === 'string' ? raw.homeConference.trim() : '',
      awayConference: typeof raw?.awayConference === 'string' ? raw.awayConference.trim() : '',
    };
  }

  return {
    gameId,
    sport: sport as SportName,
    betType: betType as Exclude<UserBet['betType'], 'parlay' | 'player_prop'>,
    pick,
    matchup,
    commenceTime,
    odds: Math.round(odds),
    homeTeamName: typeof raw?.homeTeamName === 'string' ? raw.homeTeamName.trim() : '',
    awayTeamName: typeof raw?.awayTeamName === 'string' ? raw.awayTeamName.trim() : '',
    homeConference: typeof raw?.homeConference === 'string' ? raw.homeConference.trim() : '',
    awayConference: typeof raw?.awayConference === 'string' ? raw.awayConference.trim() : '',
  };
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Missing auth token.' }, { status: 401 });
    }

    const idToken = authHeader.substring(7);
    const uid = await verifyToken(idToken);
    if (!uid) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Invalid or expired session.' }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ success: false, error: 'Invalid request body.' }, { status: 400 });
    }

    const stakeNum = Number(body.stake);
    if (!Number.isFinite(stakeNum) || stakeNum <= 0 || stakeNum > MAX_STAKE) {
      return NextResponse.json(
        { success: false, error: `Stake must be between 0.01 and ${MAX_STAKE.toLocaleString()}.` },
        { status: 400 }
      );
    }
    const cleanStake = Number(stakeNum.toFixed(2));

    const isRealMoney = body.isRealMoney === true;
    const sportsbook =
      isRealMoney && typeof body.sportsbook === 'string' ? body.sportsbook.trim().slice(0, 64) : '';

    // Profit boosts are only allowed in Live (real money tracking) mode
    let activeBoostPercent = 0;
    if (isRealMoney && body.profitBoostPercent !== undefined && body.profitBoostPercent !== null) {
      const parsedBoost = Number(body.profitBoostPercent);
      if (Number.isFinite(parsedBoost) && parsedBoost > 0) {
        activeBoostPercent = Math.min(parsedBoost, MAX_BOOST_PERCENT);
      }
    }

    const rawPicks: IncomingPick[] = Array.isArray(body.picks) ? body.picks : [];
    if (rawPicks.length === 0) {
      return NextResponse.json({ success: false, error: 'No selections provided.' }, { status: 400 });
    }
    if (rawPicks.length > MAX_LEGS) {
      return NextResponse.json(
        { success: false, error: `Parlays are limited to ${MAX_LEGS} legs.` },
        { status: 400 }
      );
    }

    const nowMs = Date.now();
    const placedAt = new Date(nowMs).toISOString();
    const validatedPicks = rawPicks.map((p: IncomingPick, idx: number) => validatePick(p, idx, nowMs));

    // Compute odds and potential payout strictly on the server
    const baseDecimal = validatedPicks.reduce((acc, p) => acc * americanToDecimal(p.odds), 1);
    const baseAmerican = validatedPicks.length === 1 ? validatedPicks[0].odds : decimalToAmerican(baseDecimal);
    const boostMult = 1 + activeBoostPercent / 100;
    const boostedDecimal = 1 + (baseDecimal - 1) * boostMult;
    const finalOdds = activeBoostPercent > 0 ? decimalToAmerican(boostedDecimal) : baseAmerican;
    const baseProfit = cleanStake * (baseDecimal - 1);
    const finalPotentialWinnings = Number(
      (activeBoostPercent > 0 ? cleanStake + baseProfit * boostMult : cleanStake * baseDecimal).toFixed(2)
    );

    let newBetData: Omit<UserBet, 'id'>;

    if (validatedPicks.length === 1) {
      const p = validatedPicks[0];
      newBetData = {
        gameId: p.gameId,
        userId: uid,
        sport: p.sport,
        betType: p.betType,
        pick: p.pick,
        matchup: p.matchup,
        commenceTime: p.commenceTime,
        stake: cleanStake,
        odds: finalOdds,
        potentialWinnings: finalPotentialWinnings,
        status: 'pending',
        placedAt,
        isRealMoney,
        ...(sportsbook ? { sportsbook } : {}),
        ...(activeBoostPercent > 0 ? { profitBoostPercent: activeBoostPercent, originalOdds: baseAmerican } : {}),
        ...(p.betType === 'player_prop'
          ? {
              playerId: p.playerId,
              ...(p.playerName ? { playerName: p.playerName } : {}),
              market: p.market,
              line: p.line,
            }
          : {}),
      };
    } else {
      const parlayLegs: ParlayLeg[] = validatedPicks.map(p => ({
        gameId: p.gameId,
        matchup: p.matchup,
        commenceTime: p.commenceTime,
        pick: p.pick,
        betType: p.betType,
        odds: p.odds,
        status: 'pending',
        sport: p.sport,
        ...(p.betType === 'player_prop'
          ? {
              playerId: p.playerId,
              ...(p.playerName ? { playerName: p.playerName } : {}),
              market: p.market,
              line: p.line,
            }
          : {}),
      }));

      newBetData = {
        gameId: validatedPicks.map(p => p.gameId).join(','),
        userId: uid,
        sport: validatedPicks[0].sport,
        betType: 'parlay',
        pick: `${validatedPicks.length}-Leg Parlay`,
        stake: cleanStake,
        odds: finalOdds,
        potentialWinnings: finalPotentialWinnings,
        status: 'pending',
        placedAt,
        legs: parlayLegs,
        isRealMoney,
        ...(sportsbook ? { sportsbook } : {}),
        ...(activeBoostPercent > 0 ? { profitBoostPercent: activeBoostPercent, originalOdds: baseAmerican } : {}),
      };
    }

    // Accumulate preference updates safely using FieldPath (handles dots in player/team names)
    const prefCounts = new Map<string, { category: string; key: string; count: number }>();
    const bumpPref = (category: string, rawKey?: string) => {
      const key = (rawKey || '').trim();
      if (!key) return;
      const mapKey = `${category}\u0000${key}`;
      const existing = prefCounts.get(mapKey);
      if (existing) existing.count += 1;
      else prefCounts.set(mapKey, { category, key, count: 1 });
    };

    for (const p of validatedPicks) {
      bumpPref('sports', p.sport);
      bumpPref('betTypes', p.betType);
      if (p.betType === 'player_prop') {
        bumpPref('players', extractCleanPlayerName(p.pick, p.market));
      } else {
        if (p.homeTeamName && p.pick.includes(p.homeTeamName)) {
          bumpPref('teams', p.homeTeamName);
          if (p.sport === 'NCAAM' && p.homeConference) {
            bumpPref('conferences', p.homeConference);
          }
        } else if (p.awayTeamName && p.pick.includes(p.awayTeamName)) {
          bumpPref('teams', p.awayTeamName);
          if (p.sport === 'NCAAM' && p.awayConference) {
            bumpPref('conferences', p.awayConference);
          }
        }
      }
    }

    const userRef = db.collection('users').doc(uid);
    const betRef = userRef.collection('bets').doc();

    // Atomic transaction: verify balance, create bet, deduct stake, update preferences
    const txResult = await db.runTransaction(async tx => {
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) {
        throw new HttpValidationError(404, 'User profile not found.');
      }

      const currentBalance = Number(userSnap.data()?.balance ?? 0);
      if (!isRealMoney && cleanStake > currentBalance) {
        throw new HttpValidationError(
          400,
          `Insufficient balance. You only have ${currentBalance.toLocaleString(undefined, { maximumFractionDigits: 2 })} coins.`
        );
      }

      tx.set(betRef, newBetData);

      const updateArgs: Array<string | FieldPath | FirebaseFirestore.FieldValue> = [];
      if (!isRealMoney) {
        updateArgs.push('balance', FieldValue.increment(-cleanStake));
      }
      for (const { category, key, count } of prefCounts.values()) {
        updateArgs.push(new FieldPath('preferences', category, key), FieldValue.increment(count));
      }
      if (updateArgs.length >= 2) {
        const [firstField, firstVal, ...rest] = updateArgs;
        tx.update(userRef, firstField as string | FieldPath, firstVal, ...rest);
      }

      return {
        betId: betRef.id,
        newBalance: isRealMoney ? currentBalance : Number((currentBalance - cleanStake).toFixed(2)),
      };
    });

    return NextResponse.json({
      success: true,
      betId: txResult.betId,
      bet: { ...newBetData, id: txResult.betId },
      newBalance: txResult.newBalance,
    });
  } catch (error: any) {
    if (error instanceof HttpValidationError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error('[bets/place] Error:', error);
    return NextResponse.json({ success: false, error: error?.message || 'Could not place bet.' }, { status: 500 });
  }
}
