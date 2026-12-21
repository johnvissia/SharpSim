import type { UserBet } from '@/lib/types';

/**
 * Determine whether a bet belongs to Live (real-money tracking) mode or Simulation mode.
 * Legacy bets without an explicit `isRealMoney` field fall back to `Boolean(bet.sportsbook)`.
 */
export function isRealMoneyBet(bet: Partial<UserBet> | null | undefined): boolean {
  if (!bet) return false;
  if (typeof bet.isRealMoney === 'boolean') return bet.isRealMoney;
  return Boolean(bet.sportsbook);
}

/**
 * Return true if the bet's game (or ANY leg of a parlay) has already started or lacks a valid start time.
 */
export function hasBetStarted(bet: Partial<UserBet> | null | undefined, nowMs: number = Date.now()): boolean {
  if (!bet) return true;

  if (bet.betType === 'parlay' && Array.isArray(bet.legs) && bet.legs.length > 0) {
    return bet.legs.some(leg => {
      if (!leg?.commenceTime) return true;
      const startMs = new Date(leg.commenceTime).getTime();
      return !Number.isFinite(startMs) || nowMs >= startMs;
    });
  }

  if (!bet.commenceTime) return true;
  const startMs = new Date(bet.commenceTime).getTime();
  return !Number.isFinite(startMs) || nowMs >= startMs;
}

/**
 * A pick or parlay can be deleted (and refunded) ONLY when:
 * 1. It is a Simulation mode bet (never Live real-money tracking)
 * 2. Its status is still 'pending'
 * 3. Neither its game nor any parlay leg has started yet
 */
export function canDeleteSimBet(bet: Partial<UserBet> | null | undefined, nowMs: number = Date.now()): boolean {
  if (!bet) return false;
  if (isRealMoneyBet(bet)) return false;
  if (bet.status !== 'pending') return false;
  return !hasBetStarted(bet, nowMs);
}
