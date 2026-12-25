export type ActivePropSport = 'NBA' | 'NFL' | 'EPL';

export const ACTIVE_PROP_SPORTS: ActivePropSport[] = ['NBA', 'NFL', 'EPL'];

export const SPORT_KEY_TO_ACTIVE_SPORT: Record<string, ActivePropSport> = {
  basketball_nba: 'NBA',
  americanfootball_nfl: 'NFL',
  soccer_epl: 'EPL',
};

export const ONE_SIDED_PROP_KEYS = new Set([
  'player_anytime_td',
  'anytime_td',
  'player_goal_scorer_anytime',
  'goal_scorer_anytime',
]);

export function isOneSidedMarket(marketKey: string): boolean {
  const k = (marketKey || '').toLowerCase();
  return ONE_SIDED_PROP_KEYS.has(k) || k.includes('anytime_td') || k.includes('goal_scorer_anytime');
}

/**
 * Convert American odds (e.g. -140, +250) to implied probability [0, 1].
 */
export function americanToImpliedProb(odds: number | null | undefined): number {
  if (odds === null || odds === undefined || !Number.isFinite(odds) || odds === 0) {
    return 0;
  }
  return odds < 0 ? -odds / (-odds + 100) : 100 / (odds + 100);
}

/**
 * Format American odds with leading "+" for positive prices.
 */
export function formatAmericanOdds(odds: number): string {
  return odds > 0 ? `+${odds}` : `${odds}`;
}

/**
 * Sort props inside a single market so the most likely / highest-expectation players appear first.
 * - One-sided "Yes" markets (Anytime TD, Anytime Goal Scorer): highest implied probability first
 *   (e.g. Haaland -140 ahead of a defender +1200).
 * - Two-sided O/U markets (Points, Assists, Shots, Pass Yds, etc.): highest line first,
 *   breaking ties by highest Over implied probability (e.g. 1.5 ahead of 0.5, and 0.5 -140 ahead of 0.5 +350).
 */
export function sortPropsByLikelihood<
  T extends { line: number; overOdds: number; underOdds?: number | null; playerName: string }
>(props: T[], marketKey: string): T[] {
  const oneSided = isOneSidedMarket(marketKey);
  return [...props].sort((a, b) => {
    const probA = americanToImpliedProb(a.overOdds);
    const probB = americanToImpliedProb(b.overOdds);

    if (oneSided) {
      if (probB !== probA) return probB - probA;
      return a.playerName.localeCompare(b.playerName);
    }

    if (b.line !== a.line) return b.line - a.line;
    if (probB !== probA) return probB - probA;
    return a.playerName.localeCompare(b.playerName);
  });
}

export function normalizePlayerName(name: string): string {
  return (name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

export const PROP_MARKET_LABELS: Record<string, { label: string; short: string; icon: string }> = {
  // NBA
  points: { label: 'Points', short: 'PTS', icon: '🏀' },
  rebounds: { label: 'Rebounds', short: 'REB', icon: '🛡️' },
  assists: { label: 'Assists', short: 'AST', icon: '🤝' },
  threes: { label: '3-Pointers', short: '3PT', icon: '🎯' },
  blocks: { label: 'Blocks', short: 'BLK', icon: '🧱' },
  steals: { label: 'Steals', short: 'STL', icon: '✋' },
  turnovers: { label: 'Turnovers', short: 'TO', icon: '🔄' },
  points_rebounds_assists: { label: 'Pts + Reb + Ast', short: 'PRA', icon: '✨' },
  // NFL
  pass_yds: { label: 'Passing Yards', short: 'PYD', icon: '🏈' },
  rush_yds: { label: 'Rushing Yards', short: 'RYD', icon: '🏃' },
  reception_yds: { label: 'Receiving Yards', short: 'RECY', icon: '🙌' },
  receptions: { label: 'Receptions', short: 'REC', icon: '🧤' },
  pass_tds: { label: 'Passing TDs', short: 'PTD', icon: '🔥' },
  anytime_td: { label: 'Touchdowns', short: 'TD', icon: '⚡' },
  // EPL
  goal_scorer_anytime: { label: 'Goalscorer', short: 'GOAL', icon: '⚽' },
  shots_on_target: { label: 'Shots on Target', short: 'SOT', icon: '🥅' },
  shots: { label: 'Total Shots', short: 'SHOT', icon: '👟' },
};

export function normalizeMarketKey(raw: string): string {
  return (raw || '').toLowerCase().replace(/^player_/, '').trim();
}

export function getMarketMeta(marketKey: string): { label: string; short: string; icon: string } {
  const k = normalizeMarketKey(marketKey);
  if (PROP_MARKET_LABELS[k]) return PROP_MARKET_LABELS[k];
  const label = k
    .split('_')
    .filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return { label: label || marketKey, short: k.slice(0, 4).toUpperCase(), icon: '📈' };
}

export function getMarketPriority(sport: ActivePropSport): string[] {
  if (sport === 'EPL') return ['goal_scorer_anytime', 'shots_on_target', 'shots', 'assists'];
  if (sport === 'NFL') return ['anytime_td', 'pass_yds', 'rush_yds', 'reception_yds', 'receptions', 'pass_tds'];
  return ['points', 'rebounds', 'assists', 'threes', 'points_rebounds_assists'];
}

/**
 * Filter alternate yardage/stat lines into clean, human-friendly FanDuel milestone steps
 * and deduplicate noisy 1-yard cross-book duplicates.
 * - pass_yds: clean 25-yard steps (150+, 175+, 200+, 225+, 250+, 275+, 300+, 325+, 350+, 375+, 400+)
 * - rush_yds / reception_yds: clean 10-yard steps up to 100+, then 25-yard steps (125+, 150+)
 * - anytime_td: exact 1+ TD, 2+ TDs, 3+ TDs
 */
export function selectCleanAltMilestones<T extends { line: number; overOdds: number }>(
  altLines: T[],
  marketKey: string,
  sport?: ActivePropSport
): Array<{ item: T; label: string; milestoneValue: number }> {
  const mk = normalizeMarketKey(marketKey);

  if (mk === 'anytime_td') {
    const out: Array<{ item: T; label: string; milestoneValue: number }> = [];
    const seen = new Set<number>();
    for (const item of [...altLines].sort((a, b) => a.line - b.line)) {
      const n = Math.ceil(item.line); // 0.5 -> 1, 1.5 -> 2, 2.5 -> 3
      if (n < 1 || n > 5 || seen.has(n)) continue;
      seen.add(n);
      out.push({ item, label: n === 1 ? '1+ TD' : `${n}+ TDs`, milestoneValue: n });
    }
    return out;
  }

  let targets: number[] | null = null;
  let maxDelta = 6;

  if (mk === 'pass_yds') {
    targets = [150, 175, 200, 225, 250, 275, 300, 325, 350, 375, 400];
    maxDelta = 8; // match 149.5->150, 199.5->200, 224.5->225, etc.
  } else if (mk === 'rush_yds' || mk === 'reception_yds') {
    targets = [20, 30, 40, 50, 60, 70, 80, 90, 100, 125, 150, 175, 200];
    maxDelta = 4.5; // match 19.5->20, 29.5->30, 49.5->50, etc.
  } else if (mk === 'points') {
    targets = [10, 15, 20, 25, 30, 35, 40, 45, 50];
    maxDelta = 2; // match 9.5->10, 14.5->15, 19.5->20, etc.
  } else if (mk === 'rebounds') {
    targets = [2, 4, 6, 8, 10, 12, 14, 16, 18];
    maxDelta = 0.75; // match 3.5->4, 5.5->6, 7.5->8, etc.
  } else if (mk === 'assists' && sport === 'NBA') {
    targets = [1, 2, 3, 4, 6, 8, 10, 12, 14];
    maxDelta = 0.6; // match 0.5->1, 1.5->2, 2.5->3, 3.5->4, 5.5->6, etc.
  } else if (mk === 'threes') {
    targets = [1, 2, 3, 4, 5, 6, 7];
    maxDelta = 0.6; // match 0.5->1, 1.5->2, 2.5->3, etc.
  }

  if (targets) {
    const results: Array<{ item: T; label: string; milestoneValue: number }> = [];
    const usedItems = new Set<T>();
    for (const target of targets) {
      let best: T | null = null;
      let bestDist = Infinity;
      for (const item of altLines) {
        if (usedItems.has(item)) continue;
        // Only apply +0.5 shift to half-point lines (e.g. DraftKings 2.5 -> 3+, 19.5 -> 20+).
        // Integer milestone lines (e.g. PropLine 3 -> 3+) match directly so they never double-match target+1.
        const isHalfPoint = Math.abs(item.line - Math.floor(item.line) - 0.5) < 0.01;
        const normalizedLine = isHalfPoint ? item.line + 0.5 : item.line;
        const d = Math.abs(normalizedLine - target);
        if (d <= maxDelta && d < bestDist) {
          bestDist = d;
          best = item;
        }
      }
      if (best) {
        usedItems.add(best);
        results.push({ item: best, label: `${target}+`, milestoneValue: target });
      }
    }
    return results;
  }

  // Generic milestones (shots, assists, receptions, points): dedupe by ceil integer
  const seen = new Set<number>();
  const out: Array<{ item: T; label: string; milestoneValue: number }> = [];
  for (const item of [...altLines].sort((a, b) => a.line - b.line)) {
    const n = Number.isInteger(item.line) ? item.line : Math.ceil(item.line);
    if (seen.has(n)) continue;
    seen.add(n);
    out.push({ item, label: `${n}+`, milestoneValue: n });
  }
  return out;
}
