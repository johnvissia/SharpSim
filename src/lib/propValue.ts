export type ValueTier = 'strong' | 'good' | 'fair' | 'poor';
export type ValueTierLabel = 'Strong Value' | 'Good Value' | 'Fair / Neutral' | 'Poor Value';

export const EV_THRESHOLD_STRONG = 5;
export const EV_THRESHOLD_GOOD = 1;
export const EV_THRESHOLD_FAIR_FLOOR = -2;

export interface PropValueInput {
  odds: number; // American odds (e.g. -110, +148)
  marketKey?: string;
  line: number;
  side?: 'over' | 'under';
  isAlt?: boolean;
  l5Hits?: number;
  l5Total?: number;
  l10Hits?: number;
  l10Total?: number;
  seasonHits?: number;
  seasonGames?: number;
  mainLine?: number | null;
  statValues?: number[]; // Recent game stat values (e.g. L10) for std dev / mean cross-check
}

export interface PropValueResult {
  decimalOdds: number;
  impliedProb: number; // 0..1
  trueProb: number; // 0..1
  empiricalProb: number; // 0..1 (Laplace-smoothed hit rate)
  distributionProb: number | null; // 0..1 when Normal/Poisson cross-check applied
  evPercent: number; // ((trueProb * decimalOdds) - 1) * 100
  edgePercent: number; // (trueProb - impliedProb) * 100
  tier: ValueTier;
  label: ValueTierLabel;
  usedDistributionCheck: boolean;
  sampleSize: number;
}

const POISSON_MARKETS = new Set(['rebounds', 'assists', 'threes']);

/**
 * Convert American odds to Decimal odds.
 * - odds > 0 -> (odds / 100) + 1
 * - odds < 0 -> (100 / |odds|) + 1
 */
export function americanToDecimalOdds(odds: number): number {
  if (!Number.isFinite(odds) || odds === 0) return 1;
  if (odds > 0) return odds / 100 + 1;
  return 100 / Math.abs(odds) + 1;
}

/**
 * Convert American odds to sportsbook implied probability (0..1).
 * - odds > 0 -> 100 / (odds + 100)
 * - odds < 0 -> |odds| / (|odds| + 100)
 */
export function americanToImpliedProb(odds: number): number {
  if (!Number.isFinite(odds) || odds === 0) return 0.5;
  if (odds > 0) return 100 / (odds + 100);
  const abs = Math.abs(odds);
  return abs / (abs + 100);
}

/**
 * Laplace smoothing: (hits + 1) / (games + 2).
 * Prevents small-sample inflation (e.g. 5/5 -> 85.7% instead of 100%).
 */
export function laplaceSmooth(hits: number, games: number): number {
  if (!Number.isFinite(games) || games <= 0) return 0.5;
  const clampedHits = Math.max(0, Math.min(games, hits));
  return (clampedHits + 1) / (games + 2);
}

function clampProb(p: number): number {
  return Math.max(0.01, Math.min(0.99, p));
}

/**
 * Standard normal CDF using Abramowitz & Stegun approximation for erf (max error < 1.5e-7).
 */
export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return 0.5;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const erf = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

/**
 * Exact Poisson tail probability P(X >= minK) for count props (rebounds, assists, threes).
 */
export function poissonTailProb(lambda: number, minK: number): number {
  if (!Number.isFinite(lambda) || lambda <= 0) return 0;
  const kTarget = Math.max(0, Math.floor(minK));
  if (kTarget === 0) return 1;

  let term = Math.exp(-lambda);
  let cdf = term;
  for (let k = 1; k < kTarget; k++) {
    term *= lambda / k;
    cdf += term;
    if (!Number.isFinite(cdf)) return 0;
  }
  return clampProb(1 - Math.min(1, Math.max(0, cdf)));
}

function computeMean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function computeSampleStdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = computeMean(values);
  const variance =
    values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (values.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

export function getValueTier(evPercent: number): { tier: ValueTier; label: ValueTierLabel } {
  if (evPercent >= EV_THRESHOLD_STRONG) return { tier: 'strong', label: 'Strong Value' };
  if (evPercent >= EV_THRESHOLD_GOOD) return { tier: 'good', label: 'Good Value' };
  if (evPercent >= EV_THRESHOLD_FAIR_FLOOR) return { tier: 'fair', label: 'Fair / Neutral' };
  return { tier: 'poor', label: 'Poor Value' };
}

function computeDistributionAltProb({
  marketKey,
  line,
  mainLine,
  statValues,
}: {
  marketKey?: string;
  line: number;
  mainLine?: number | null;
  statValues?: number[];
}): number | null {
  const mk = (marketKey || '').toLowerCase().replace(/^player_/, '').replace(/_alternate$/, '');
  const validValues = Array.isArray(statValues) ? statValues.filter(v => Number.isFinite(v)) : [];

  if (mk === 'points') {
    const center =
      typeof mainLine === 'number' && Number.isFinite(mainLine) && mainLine > 0
        ? mainLine
        : validValues.length >= 4
          ? computeMean(validValues)
          : null;
    if (center === null) return null;

    const rawStd = validValues.length >= 4 ? computeSampleStdDev(validValues) : 0;
    // Floor std dev to avoid overconfident tails on tiny samples
    const sigma = Math.max(rawStd, center * 0.22, 3.5);
    const threshold = Number.isInteger(line) ? line - 0.5 : line;
    const z = (threshold - center) / sigma;
    return clampProb(1 - normalCdf(z));
  }

  if (POISSON_MARKETS.has(mk)) {
    const lambda =
      typeof mainLine === 'number' && Number.isFinite(mainLine) && mainLine > 0
        ? mainLine
        : validValues.length >= 4
          ? computeMean(validValues)
          : null;
    if (lambda === null || lambda <= 0) return null;

    const minK = Number.isInteger(line) ? line : Math.floor(line) + 1;
    return poissonTailProb(lambda, minK);
  }

  return null;
}

/**
 * Estimate true probability, EV%, edge%, and value tier for a prop leg.
 */
export function evaluatePropValue(input: PropValueInput): PropValueResult {
  const {
    odds,
    marketKey,
    line,
    side = 'over',
    isAlt = false,
    l5Hits = 0,
    l5Total = 0,
    l10Hits = 0,
    l10Total = 0,
    seasonHits = 0,
    seasonGames = 0,
    mainLine = null,
    statValues,
  } = input;

  const decimalOdds = americanToDecimalOdds(odds);
  const impliedProb = americanToImpliedProb(odds);

  // 1. Empirical probability with Laplace smoothing
  const hasSeason = Number.isFinite(seasonGames) && seasonGames > 0;
  const hasL10 = Number.isFinite(l10Total) && l10Total > 0;
  const hasL5 = Number.isFinite(l5Total) && l5Total > 0;

  let empiricalProb = 0.5;
  let sampleSize = 0;

  if (hasSeason && hasL10) {
    const seasonSmoothed = laplaceSmooth(seasonHits, seasonGames);
    const l10Smoothed = laplaceSmooth(l10Hits, l10Total);
    empiricalProb = seasonSmoothed * 0.6 + l10Smoothed * 0.4;
    sampleSize = seasonGames;
  } else if (hasL10) {
    empiricalProb = laplaceSmooth(l10Hits, l10Total);
    sampleSize = l10Total;
  } else if (hasL5) {
    empiricalProb = laplaceSmooth(l5Hits, l5Total);
    sampleSize = l5Total;
  } else if (hasSeason) {
    empiricalProb = laplaceSmooth(seasonHits, seasonGames);
    sampleSize = seasonGames;
  }

  // 2. Optional Normal / Poisson cross-check on alt over milestones
  let distributionProb: number | null = null;
  if (isAlt && side === 'over') {
    distributionProb = computeDistributionAltProb({
      marketKey,
      line,
      mainLine,
      statValues,
    });
  }

  const usedDistributionCheck = distributionProb !== null;
  const trueProb = clampProb(
    distributionProb !== null
      ? empiricalProb * 0.6 + distributionProb * 0.4
      : empiricalProb
  );

  // 3. EV% & Edge%
  const evPercent = (trueProb * decimalOdds - 1) * 100;
  const edgePercent = (trueProb - impliedProb) * 100;
  const { tier, label } = getValueTier(evPercent);

  return {
    decimalOdds,
    impliedProb,
    trueProb,
    empiricalProb,
    distributionProb,
    evPercent,
    edgePercent,
    tier,
    label,
    usedDistributionCheck,
    sampleSize,
  };
}

/**
 * Plain-English tooltip copy explaining a leg's EV% badge.
 * Example: "Model/Trend estimates 45% chance vs. 40% implied by +148 odds."
 */
export function formatEvTooltip(leg: {
  trueProb: number;
  impliedProb: number;
  odds: number;
  usedDistributionCheck?: boolean;
}): string {
  const truePct = Math.round(leg.trueProb * 100);
  const impliedPct = Math.round(leg.impliedProb * 100);
  const oddsStr = leg.odds > 0 ? `+${Math.round(leg.odds)}` : `${Math.round(leg.odds)}`;
  const prefix = leg.usedDistributionCheck ? 'Model/Trend' : 'Trend';
  return `${prefix} estimates ${truePct}% chance vs. ${impliedPct}% implied by ${oddsStr} odds.`;
}
