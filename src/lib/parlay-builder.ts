import { americanToDecimal } from '@/context/OddsFormatContext';
import {
  isOneSidedMarket,
  normalizeMarketKey,
  normalizePlayerName,
  getMarketMeta,
  selectCleanAltMilestones,
  type ActivePropSport,
} from '@/lib/prop-utils';
import { didStatHit, getTrendStatValue, type GameTile, type LoadedProp, type PlayerMeta } from '@/lib/prop-shared';

export type HitRateFilter = '5/5' | '4/5+' | '8/10+';
export type MarketFilter = 'all' | 'alt_yards' | 'anytime_td' | 'receptions' | 'shots_goals';

export const TARGET_MULTIPLIER_PRESETS = [2, 3, 5, 10] as const;
export const LEG_COUNT_OPTIONS = [2, 3, 4, 5, 6] as const;
export const HIT_RATE_OPTIONS: Array<{ value: HitRateFilter; label: string }> = [
  { value: '5/5', label: '5 of 5' },
  { value: '4/5+', label: '4+ of 5' },
  { value: '8/10+', label: '8+ of 10' },
];
export const MARKET_FILTER_OPTIONS: Array<{ value: MarketFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'alt_yards', label: 'Alt Yards' },
  { value: 'anytime_td', label: 'Anytime TD' },
  { value: 'receptions', label: 'Receptions' },
  { value: 'shots_goals', label: 'Shots/Goals' },
];

export const TOLERANCE_RATIO = 0.15; // ±15% target multiplier window

export interface ParlayCandidate {
  id: string;
  gameId: string;
  sport: ActivePropSport;
  matchup: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  playerId: string;
  playerName: string;
  playerKey: string;
  marketKey: string;
  marketLabel: string;
  displayProp: string; // e.g. "Anytime TD" or "200+ Pass Yds" or "Over 22.5 Pts"
  pickString: string; // compatible with /player-props betslip format
  marketId: string; // compatible with BetSlipContext marketId
  line: number;
  side: 'over' | 'under';
  odds: number; // American odds
  decimalOdds: number;
  isAlt: boolean;
  l5Hits: number;
  l5Total: number;
  l10Hits: number;
  l10Total: number;
  hitRateScore: number; // 0..1 weighted for tie-breaking
  meta?: PlayerMeta;
  games: any[];
}

export interface ParlayFallbackAction {
  type: 'relax_hit_rate' | 'adjust_legs';
  label: string;
  nextHitRate?: HitRateFilter;
  nextLegCount?: number;
  projectedMultiplier?: number;
}

export interface ParlayMatchResult {
  legs: ParlayCandidate[];
  combinedDecimal: number;
  combinedAmerican: number;
  withinTolerance: boolean;
  relativeError: number; // |combined - target| / target
  fallbackReason: string | null;
  fallbackActions: ParlayFallbackAction[];
  candidateCount: number;
  distinctGameCount: number;
  singleGameMode: boolean;
  autoRelaxedSameGame: boolean;
}

export function decimalToAmerican(decimalOdd: number): number {
  if (!Number.isFinite(decimalOdd) || decimalOdd <= 1.0001) return -10000;
  if (decimalOdd >= 2.0) return Math.round((decimalOdd - 1) * 100);
  return Math.round(-100 / (decimalOdd - 1));
}

export function normalizeBaseMarketKey(raw: string): string {
  const k = normalizeMarketKey(raw).replace(/_alternate$/, '');
  if (k === 'tds_over') return 'anytime_td';
  return k;
}

export function matchesMarketFilter(marketKey: string, side: 'over' | 'under', filter: MarketFilter): boolean {
  if (filter === 'all') return true;
  const mk = normalizeBaseMarketKey(marketKey);
  if (filter === 'alt_yards') {
    return (mk === 'pass_yds' || mk === 'rush_yds' || mk === 'reception_yds') && side === 'over';
  }
  if (filter === 'anytime_td') {
    return mk === 'anytime_td' && side === 'over';
  }
  if (filter === 'receptions') {
    return mk === 'receptions';
  }
  if (filter === 'shots_goals') {
    return mk === 'shots' || mk === 'shots_on_target' || mk === 'goal_scorer_anytime';
  }
  return true;
}

export function meetsHitRateFilter(
  candidate: Pick<ParlayCandidate, 'l5Hits' | 'l5Total' | 'l10Hits' | 'l10Total'>,
  filter: HitRateFilter
): boolean {
  if (filter === '5/5') {
    return candidate.l5Total >= 5 && candidate.l5Hits === 5;
  }
  if (filter === '4/5+') {
    return candidate.l5Total >= 5 && candidate.l5Hits >= 4;
  }
  if (filter === '8/10+') {
    return candidate.l10Total >= 10 && candidate.l10Hits >= 8;
  }
  return false;
}

export function formatShortMarketName(marketKey: string): string {
  const mk = normalizeBaseMarketKey(marketKey);
  switch (mk) {
    case 'pass_yds': return 'Pass Yds';
    case 'rush_yds': return 'Rush Yds';
    case 'reception_yds': return 'Rec Yds';
    case 'receptions': return 'Receptions';
    case 'pass_tds': return 'Pass TDs';
    case 'anytime_td': return 'Anytime TD';
    case 'goal_scorer_anytime': return 'Anytime Goal';
    case 'shots_on_target': return 'Shots on Target';
    case 'shots': return 'Shots';
    case 'points': return 'Pts';
    case 'rebounds': return 'Reb';
    case 'assists': return 'Ast';
    case 'threes': return '3PT';
    case 'points_rebounds_assists': return 'PRA';
    default: return getMarketMeta(mk).label;
  }
}

export function formatDisplayProp(
  marketKey: string,
  line: number,
  side: 'over' | 'under',
  isAlt: boolean,
  milestoneLabel?: string
): string {
  const mk = normalizeBaseMarketKey(marketKey);
  if (mk === 'anytime_td') {
    if (milestoneLabel && milestoneLabel !== '1+ TD') return `${milestoneLabel}`;
    const n = Math.ceil(line);
    return n <= 1 ? 'Anytime TD' : `${n}+ TDs`;
  }
  if (mk === 'goal_scorer_anytime') return 'Anytime Goal';

  const short = formatShortMarketName(mk);
  if (isAlt) {
    const label = milestoneLabel || `${Number.isInteger(line) ? line : Math.ceil(line)}+`;
    return `${label} ${short}`;
  }
  const prefix = side === 'under' ? 'Under' : 'Over';
  return `${prefix} ${line} ${short}`;
}

/**
 * Expand raw loaded props into clean, deduplicated candidate legs with L5/L10 hit rates attached.
 */
export function buildCandidatePool({
  rawPropsByGame,
  gamesById,
  rosterMap,
  gamelogMap,
}: {
  rawPropsByGame: Map<string, LoadedProp[]>;
  gamesById: Map<string, GameTile>;
  rosterMap: Record<string, PlayerMeta>;
  gamelogMap: Map<string, any[]>;
}): ParlayCandidate[] {
  const candidates: ParlayCandidate[] = [];
  const seenIds = new Set<string>();

  for (const [gameId, props] of rawPropsByGame.entries()) {
    const game = gamesById.get(gameId);
    if (!game) continue;
    const matchup = `${game.awayTeam} @ ${game.homeTeam}`;

    // Group by player + normalized base market so we can run selectCleanAltMilestones cleanly
    const byMarketPlayer = new Map<string, { marketKey: string; playerId: string; playerName: string; lines: LoadedProp[] }>();
    for (const p of props) {
      const marketKey = normalizeBaseMarketKey(p.market || p.marketKey || '');
      const pKey = normalizePlayerName(p.playerName);
      const groupKey = `${marketKey}::${pKey}`;
      if (!byMarketPlayer.has(groupKey)) {
        byMarketPlayer.set(groupKey, {
          marketKey,
          playerId: p.playerId || p.playerName.replace(/\s+/g, '_'),
          playerName: p.playerName,
          lines: [],
        });
      }
      const rawKey = (p.marketKey || '').toLowerCase();
      const isAlt = Boolean(p.isAlt) || rawKey.endsWith('_alternate') || rawKey === 'player_tds_over';
      byMarketPlayer.get(groupKey)!.lines.push({ ...p, market: marketKey, isAlt });
    }

    for (const group of byMarketPlayer.values()) {
      const { marketKey, playerId, playerName, lines } = group;
      const playerKey = normalizePlayerName(playerName);
      const meta = rosterMap[`${game.sport}:${playerKey}`] || rosterMap[playerKey];
      const logKey = `${game.sport}:${meta?.athleteId || playerKey}`;
      const games = gamelogMap.get(logKey) || gamelogMap.get(`${game.sport}:${playerKey}`) || [];
      if (games.length === 0) continue;

      const l5Games = games.slice(-5);
      const l10Games = games.slice(-10);
      const marketMeta = getMarketMeta(marketKey);
      const isOneSided = isOneSidedMarket(marketKey);

      const pushCandidate = (
        line: number,
        side: 'over' | 'under',
        odds: number,
        isAlt: boolean,
        pickString: string,
        milestoneLabel?: string
      ) => {
        if (!Number.isFinite(odds) || odds === 0) return;
        const decimalOdds = americanToDecimal(odds);
        if (!Number.isFinite(decimalOdds) || decimalOdds <= 1.02) return;

        const id = `${gameId}_${playerId}_${marketKey}_${line}_${side}_${isAlt ? 'alt' : 'main'}`;
        if (seenIds.has(id)) return;
        seenIds.add(id);

        const l5Hits = l5Games.filter(g => didStatHit(getTrendStatValue(g, marketKey), line, side, isAlt)).length;
        const l10Hits = l10Games.filter(g => didStatHit(getTrendStatValue(g, marketKey), line, side, isAlt)).length;
        const l5Total = l5Games.length;
        const l10Total = l10Games.length;
        const hitRateScore =
          (l5Total > 0 ? l5Hits / l5Total : 0) * 0.55 + (l10Total > 0 ? l10Hits / l10Total : 0) * 0.45;

        candidates.push({
          id,
          gameId,
          sport: game.sport,
          matchup,
          homeTeam: game.homeTeam,
          awayTeam: game.awayTeam,
          commenceTime: game.commenceTime,
          playerId,
          playerName,
          playerKey,
          marketKey,
          marketLabel: marketMeta.label,
          displayProp: formatDisplayProp(marketKey, line, side, isAlt, milestoneLabel),
          pickString,
          marketId: `${gameId}_${playerId}_${marketKey}_${line}`,
          line,
          side,
          odds,
          decimalOdds,
          isAlt,
          l5Hits,
          l5Total,
          l10Hits,
          l10Total,
          hitRateScore,
          meta,
          games,
        });
      };

      const mainCandidates = lines.filter(l => !l.isAlt);
      const altCandidates = lines.filter(l => l.isAlt);

      if (isOneSided) {
        const combined = [...mainCandidates, ...altCandidates];
        if (marketKey === 'anytime_td') {
          const steps = selectCleanAltMilestones(combined, 'anytime_td');
          for (const { item, label, milestoneValue } of steps) {
            pushCandidate(
              item.line,
              'over',
              item.overOdds,
              milestoneValue > 1,
              milestoneValue === 1 ? 'Anytime (Yes)' : `${milestoneValue}+ TDs`,
              label
            );
          }
        } else {
          const main = combined.sort((a, b) => a.line - b.line)[0];
          if (main) {
            pushCandidate(main.line, 'over', main.overOdds, false, 'Anytime (Yes)', 'Goal');
          }
        }
      } else {
        const main =
          mainCandidates.find(m => m.underOdds !== null && m.underOdds !== undefined) || mainCandidates[0];
        if (main) {
          pushCandidate(main.line, 'over', main.overOdds, false, `Over ${main.line}`);
          if (main.underOdds !== null && main.underOdds !== undefined) {
            pushCandidate(main.line, 'under', main.underOdds, false, `Under ${main.line}`);
          }
        }
        if (altCandidates.length > 0) {
          const cleaned = selectCleanAltMilestones(altCandidates, marketKey, game.sport);
          for (const { item, label } of cleaned) {
            pushCandidate(item.line, 'over', item.overOdds, true, `Over ${item.line}`, label);
          }
        }
      }
    }
  }

  return candidates;
}

function getCandidatePoolForFilters(
  candidates: ParlayCandidate[],
  hitRateFilter: HitRateFilter,
  selectedGames: string[],
  selectedMarket: MarketFilter
): ParlayCandidate[] {
  const gameSet = selectedGames.length > 0 ? new Set(selectedGames) : null;
  return candidates.filter(c => {
    if (gameSet && !gameSet.has(c.gameId)) return false;
    if (!matchesMarketFilter(c.marketKey, c.side, selectedMarket)) return false;
    if (!meetsHitRateFilter(c, hitRateFilter)) return false;
    return true;
  });
}

function isCompatibleLeg(
  candidate: ParlayCandidate,
  chosen: ParlayCandidate[],
  singleGameMode: boolean
): boolean {
  for (const existing of chosen) {
    if (existing.id === candidate.id) return false;
    if (existing.marketId === candidate.marketId) return false;
    if (!singleGameMode && existing.gameId === candidate.gameId) return false;
    // Always avoid putting the exact same player twice in one parlay
    if (existing.gameId === candidate.gameId && existing.playerKey === candidate.playerKey) return false;
  }
  return true;
}

interface SearchOutcome {
  legs: ParlayCandidate[];
  combinedDecimal: number;
  relativeError: number;
  withinTolerance: boolean;
}

function searchBestCombination({
  pool,
  lockedLegs,
  legCount,
  targetMultiplier,
  singleGameMode,
  excludeIds,
  preferRandomness = false,
}: {
  pool: ParlayCandidate[];
  lockedLegs: ParlayCandidate[];
  legCount: number;
  targetMultiplier: number;
  singleGameMode: boolean;
  excludeIds?: Set<string>;
  preferRandomness?: boolean;
}): SearchOutcome {
  const lockedDecimal = lockedLegs.reduce((acc, l) => acc * l.decimalOdds, 1);
  const remaining = Math.max(0, legCount - lockedLegs.length);

  if (remaining === 0) {
    const rel = targetMultiplier > 0 ? Math.abs(lockedDecimal - targetMultiplier) / targetMultiplier : 0;
    return {
      legs: [...lockedLegs],
      combinedDecimal: lockedDecimal,
      relativeError: rel,
      withinTolerance: rel <= TOLERANCE_RATIO,
    };
  }

  // Filter pool to legs compatible with all locked legs
  const usable = pool.filter(c => isCompatibleLeg(c, lockedLegs, singleGameMode));
  if (usable.length === 0) {
    return {
      legs: [...lockedLegs],
      combinedDecimal: lockedDecimal,
      relativeError: 1,
      withinTolerance: false,
    };
  }

  const targetLog = Math.log(Math.max(1.01, targetMultiplier));
  const lockedLog = Math.log(Math.max(1.0, lockedDecimal));
  const neededLog = targetLog - lockedLog;
  const idealStepLog = neededLog / remaining;

  // Keep a diverse working set sorted by closeness to ideal step odds (plus variety bonus)
  // Cap pool per player/game bucket to keep beam search ultra-fast even with thousands of props
  const scoredPool = usable.map(c => {
    const cLog = Math.log(c.decimalOdds);
    const jitter = preferRandomness ? (Math.random() - 0.5) * 0.45 : 0;
    const excludePenalty = excludeIds?.has(c.id) ? 0.28 : 0;
    return {
      c,
      cLog,
      priority: Math.abs(cLog - idealStepLog) + excludePenalty + jitter - c.hitRateScore * 0.08,
    };
  });
  scoredPool.sort((a, b) => a.priority - b.priority);

  // Beam search over `remaining` steps
  interface BeamState {
    legs: ParlayCandidate[];
    logSum: number;
    score: number;
    excludedCount: number;
  }

  let beam: BeamState[] = [
    {
      legs: [],
      logSum: lockedLog,
      score: 0,
      excludedCount: 0,
    },
  ];

  // Limit candidate breadth to keep UI snappy (<25ms) while still covering extreme ends (min/max odds)
  const workingCandidates: ParlayCandidate[] = [];
  const addedIds = new Set<string>();
  const pushUnique = (c: ParlayCandidate) => {
    if (!addedIds.has(c.id)) {
      addedIds.add(c.id);
      workingCandidates.push(c);
    }
  };

  for (const item of scoredPool.slice(0, 65)) pushUnique(item.c);
  const byAscOdds = [...usable].sort((a, b) => a.decimalOdds - b.decimalOdds);
  for (const c of byAscOdds.slice(0, 18)) pushUnique(c);
  for (const c of byAscOdds.slice(-18)) pushUnique(c);

  const BEAM_WIDTH = 160;

  for (let step = 0; step < remaining; step++) {
    const stepsLeft = remaining - step - 1;
    const nextStates: BeamState[] = [];
    const stateSignatures = new Set<string>();

    for (const state of beam) {
      const targetSoFarLog =
        step === remaining - 1
          ? targetLog
          : lockedLog + neededLog * ((step + 1) / remaining);

      for (const cand of workingCandidates) {
        if (!isCompatibleLeg(cand, state.legs, singleGameMode)) continue;

        const nextLegs = [...state.legs, cand];
        const nextLogSum = state.logSum + Math.log(cand.decimalOdds);
        const nextExcluded = state.excludedCount + (excludeIds?.has(cand.id) ? 1 : 0);

        const logErr = Math.abs(nextLogSum - targetSoFarLog);
        const randomNoise = preferRandomness ? Math.random() * 0.06 : 0;
        const varietyPenalty = nextExcluded * (stepsLeft === 0 ? 0.14 : 0.08);
        const heavyJuicePenalty = cand.decimalOdds < 1.12 ? 0.18 : 0;
        const qualityBonus = cand.hitRateScore * 0.03;

        // Deduplicate identical unordered sets
        const sig = nextLegs
          .map(l => l.id)
          .sort()
          .join('|');
        if (stateSignatures.has(sig)) continue;
        stateSignatures.add(sig);

        nextStates.push({
          legs: nextLegs,
          logSum: nextLogSum,
          score: logErr + varietyPenalty + heavyJuicePenalty + randomNoise - qualityBonus,
          excludedCount: nextExcluded,
        });
      }
    }

    if (nextStates.length === 0) break;

    nextStates.sort((a, b) => a.score - b.score);
    beam = nextStates.slice(0, BEAM_WIDTH);
  }

  // Pick the best final state prioritizing full leg count, then ±15% tolerance + freshness
  let best = beam[0];
  let bestRank = Infinity;

  for (const st of beam) {
    const combined = Math.exp(st.logSum);
    const relErr = targetMultiplier > 0 ? Math.abs(combined - targetMultiplier) / targetMultiplier : 0;
    const missingPenalty = (remaining - st.legs.length) * 100;
    const outOfTolPenalty = relErr > TOLERANCE_RATIO ? 2 + relErr * 5 : 0;
    const freshPenalty = excludeIds && excludeIds.size > 0 && st.legs.length > 0 ? st.excludedCount * 0.18 : 0;
    const avgHit =
      st.legs.length > 0 ? st.legs.reduce((a, l) => a + l.hitRateScore, 0) / st.legs.length : 0;
    const fillerPenalty = st.legs.filter(l => l.decimalOdds < 1.12).length * 0.16;
    const rank = missingPenalty + outOfTolPenalty + relErr + freshPenalty + fillerPenalty - avgHit * 0.04;

    if (rank < bestRank) {
      bestRank = rank;
      best = st;
    }
  }

  const finalLegs = [...lockedLegs, ...(best?.legs || [])];
  const combinedDecimal = finalLegs.reduce((acc, l) => acc * l.decimalOdds, 1);
  const relativeError =
    targetMultiplier > 0 ? Math.abs(combinedDecimal - targetMultiplier) / targetMultiplier : 0;

  return {
    legs: finalLegs,
    combinedDecimal,
    relativeError,
    withinTolerance: finalLegs.length === legCount && relativeError <= TOLERANCE_RATIO,
  };
}

function computeExtremeMultipliers(
  pool: ParlayCandidate[],
  lockedLegs: ParlayCandidate[],
  legCount: number,
  singleGameMode: boolean
): { maxLegs: number; minDecimal: number; maxDecimal: number } {
  const lockedDecimal = lockedLegs.reduce((acc, l) => acc * l.decimalOdds, 1);
  const remaining = Math.max(0, legCount - lockedLegs.length);
  if (remaining === 0) {
    return { maxLegs: lockedLegs.length, minDecimal: lockedDecimal, maxDecimal: lockedDecimal };
  }

  const pickGreedy = (sorted: ParlayCandidate[]) => {
    const chosen: ParlayCandidate[] = [];
    for (const c of sorted) {
      if (chosen.length >= remaining) break;
      if (!isCompatibleLeg(c, lockedLegs, singleGameMode)) continue;
      if (!isCompatibleLeg(c, chosen, singleGameMode)) continue;
      chosen.push(c);
    }
    return chosen;
  };

  const asc = pickGreedy([...pool].sort((a, b) => a.decimalOdds - b.decimalOdds));
  const desc = pickGreedy([...pool].sort((a, b) => b.decimalOdds - a.decimalOdds));

  const minDecimal = asc.reduce((acc, l) => acc * l.decimalOdds, lockedDecimal);
  const maxDecimal = desc.reduce((acc, l) => acc * l.decimalOdds, lockedDecimal);
  return {
    maxLegs: lockedLegs.length + Math.max(asc.length, desc.length),
    minDecimal,
    maxDecimal,
  };
}

export function getQualifyingCandidates(
  candidates: ParlayCandidate[],
  hitRateFilter: HitRateFilter,
  selectedGames: string[],
  selectedMarket: MarketFilter
): ParlayCandidate[] {
  return getCandidatePoolForFilters(candidates, hitRateFilter, selectedGames, selectedMarket)
    .sort((a, b) => {
      if (b.hitRateScore !== a.hitRateScore) return b.hitRateScore - a.hitRateScore;
      return a.decimalOdds - b.decimalOdds;
    });
}

export function matchTrendParlay({
  candidates,
  targetMultiplier,
  legCount,
  hitRateFilter,
  selectedGames,
  selectedMarket,
  lockedLegs = [],
  excludeIds,
  preferRandomness = false,
  allowSameGame = false,
}: {
  candidates: ParlayCandidate[];
  targetMultiplier: number;
  legCount: number;
  hitRateFilter: HitRateFilter;
  selectedGames: string[];
  selectedMarket: MarketFilter;
  lockedLegs?: ParlayCandidate[];
  excludeIds?: Set<string>;
  preferRandomness?: boolean;
  allowSameGame?: boolean;
}): ParlayMatchResult {
  const safeTarget = Math.max(1.1, Number.isFinite(targetMultiplier) ? targetMultiplier : 2);
  const clampedLocked = lockedLegs.slice(0, legCount);

  const pool = getCandidatePoolForFilters(candidates, hitRateFilter, selectedGames, selectedMarket);
  const distinctGames = new Set(pool.map(c => c.gameId));
  const autoRelaxedSameGame =
    !allowSameGame &&
    selectedGames.length !== 1 &&
    distinctGames.size > 0 &&
    distinctGames.size < legCount;
  const singleGameMode = allowSameGame || selectedGames.length === 1 || autoRelaxedSameGame;
  const outcome = searchBestCombination({
    pool,
    lockedLegs: clampedLocked,
    legCount,
    targetMultiplier: safeTarget,
    singleGameMode,
    excludeIds,
    preferRandomness,
  });

  const fallbackActions: ParlayFallbackAction[] = [];
  let fallbackReason: string | null = null;

  if (!outcome.withinTolerance || outcome.legs.length < legCount) {
    const extremes = computeExtremeMultipliers(pool, clampedLocked, legCount, singleGameMode);
    const marketLabel =
      MARKET_FILTER_OPTIONS.find(m => m.value === selectedMarket)?.label || 'selected market';
    const hitLabel = HIT_RATE_OPTIONS.find(h => h.value === hitRateFilter)?.label || hitRateFilter;

    if (pool.length === 0) {
      fallbackReason = `No ${hitLabel} ${selectedMarket === 'all' ? '' : `${marketLabel} `}props match the current filters.`;
    } else if (outcome.legs.length < legCount) {
      fallbackReason = singleGameMode
        ? `Only ${outcome.legs.length} unique player${outcome.legs.length === 1 ? '' : 's'} hit ${hitLabel} in this game (requested ${legCount} legs).`
        : `Only ${distinctGames.size} game${distinctGames.size === 1 ? ' has' : 's have'} qualifying ${hitLabel} legs (max 1 leg per game, requested ${legCount}).`;
    } else if (extremes.minDecimal > safeTarget * (1 + TOLERANCE_RATIO)) {
      fallbackReason = `Lowest ${legCount}-leg ${hitLabel} ${selectedMarket === 'all' ? 'combo' : marketLabel} is ${extremes.minDecimal.toFixed(2)}x — above your ${safeTarget.toFixed(2)}x target.`;
    } else if (extremes.maxDecimal < safeTarget * (1 - TOLERANCE_RATIO)) {
      fallbackReason = `Highest ${legCount}-leg ${hitLabel} ${selectedMarket === 'all' ? 'combo' : marketLabel} reaches ${extremes.maxDecimal.toFixed(2)}x — below your ${safeTarget.toFixed(2)}x target.`;
    } else {
      fallbackReason = `Closest ${legCount}-leg ${hitLabel} combo is ${outcome.combinedDecimal.toFixed(2)}x (outside ±15% of ${safeTarget.toFixed(2)}x).`;
    }

    // One-click fallback #1: relax hit rate to 4/5+
    if (hitRateFilter === '5/5' || hitRateFilter === '8/10+') {
      const relaxedPool = getCandidatePoolForFilters(candidates, '4/5+', selectedGames, selectedMarket);
      const relaxedOutcome = searchBestCombination({
        pool: relaxedPool,
        lockedLegs: clampedLocked,
        legCount,
        targetMultiplier: safeTarget,
        singleGameMode,
      });
      if (
        relaxedOutcome.legs.length === legCount &&
        (relaxedOutcome.withinTolerance ||
          relaxedOutcome.relativeError < outcome.relativeError - 0.05 ||
          outcome.legs.length < legCount)
      ) {
        fallbackActions.push({
          type: 'relax_hit_rate',
          label: `Relax to 4+ of 5 (${relaxedOutcome.combinedDecimal.toFixed(2)}x)`,
          nextHitRate: '4/5+',
          projectedMultiplier: relaxedOutcome.combinedDecimal,
        });
      }
    }

    // One-click fallback #2: adjust leg count to best matching count
    let bestAltLegCount: { count: number; outcome: SearchOutcome } | null = null;
    for (const count of LEG_COUNT_OPTIONS) {
      if (count === legCount || count < clampedLocked.length) continue;
      const altOutcome = searchBestCombination({
        pool,
        lockedLegs: clampedLocked,
        legCount: count,
        targetMultiplier: safeTarget,
        singleGameMode,
      });
      if (altOutcome.legs.length !== count) continue;
      if (
        !bestAltLegCount ||
        (altOutcome.withinTolerance && !bestAltLegCount.outcome.withinTolerance) ||
        (altOutcome.withinTolerance === bestAltLegCount.outcome.withinTolerance &&
          altOutcome.relativeError < bestAltLegCount.outcome.relativeError)
      ) {
        bestAltLegCount = { count, outcome: altOutcome };
      }
    }

    if (
      bestAltLegCount &&
      (bestAltLegCount.outcome.withinTolerance ||
        outcome.legs.length < legCount ||
        bestAltLegCount.outcome.relativeError < outcome.relativeError - 0.05)
    ) {
      fallbackActions.push({
        type: 'adjust_legs',
        label: `Switch to ${bestAltLegCount.count} legs (${bestAltLegCount.outcome.combinedDecimal.toFixed(2)}x)`,
        nextLegCount: bestAltLegCount.count,
        projectedMultiplier: bestAltLegCount.outcome.combinedDecimal,
      });
    }
  }

  return {
    legs: outcome.legs,
    combinedDecimal: outcome.combinedDecimal,
    combinedAmerican: decimalToAmerican(outcome.combinedDecimal),
    withinTolerance: outcome.withinTolerance,
    relativeError: outcome.relativeError,
    fallbackReason,
    fallbackActions,
    candidateCount: pool.length,
    distinctGameCount: distinctGames.size,
    singleGameMode,
    autoRelaxedSameGame,
  };
}

/**
 * Find the best single-leg replacement for `legToSwap` while keeping all other legs fixed.
 */
export function swapSingleLeg({
  candidates,
  currentLegs,
  legIndex,
  targetMultiplier,
  hitRateFilter,
  selectedGames,
  selectedMarket,
  recentlySeenIds,
  allowSameGame = false,
}: {
  candidates: ParlayCandidate[];
  currentLegs: ParlayCandidate[];
  legIndex: number;
  targetMultiplier: number;
  hitRateFilter: HitRateFilter;
  selectedGames: string[];
  selectedMarket: MarketFilter;
  recentlySeenIds?: Set<string>;
  allowSameGame?: boolean;
}): ParlayCandidate | null {
  const legToSwap = currentLegs[legIndex];
  if (!legToSwap) return null;

  const otherLegs = currentLegs.filter((_, idx) => idx !== legIndex);
  const pool = getCandidatePoolForFilters(candidates, hitRateFilter, selectedGames, selectedMarket);
  const distinctGames = new Set(pool.map(c => c.gameId));
  const singleGameMode =
    allowSameGame ||
    selectedGames.length === 1 ||
    (distinctGames.size > 0 && distinctGames.size < currentLegs.length);

  const otherDecimal = otherLegs.reduce((acc, l) => acc * l.decimalOdds, 1);
  const idealDecimal = Math.max(1.05, targetMultiplier / Math.max(1, otherDecimal));
  const idealLog = Math.log(idealDecimal);

  const valid = pool.filter(c => c.id !== legToSwap.id && isCompatibleLeg(c, otherLegs, singleGameMode));
  if (valid.length === 0) return null;

  const ranked = valid
    .map(c => {
      const err = Math.abs(Math.log(c.decimalOdds) - idealLog);
      const seenPenalty = recentlySeenIds?.has(c.id) ? 0.5 : 0;
      return { c, err, score: err + seenPenalty - c.hitRateScore * 0.05 };
    })
    .sort((a, b) => a.score - b.score);

  return ranked[0].c;
}
