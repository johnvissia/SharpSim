export interface ModelVariable {
    name: string;
    desc: string;
    benchmark?: string;
}

export interface ModelSection {
    id: string;
    title: string;
    category: string;
    human: {
        summary: string;
        howItWorks: string;
        example: string;
        bettorTakeaway: string;
    };
    code: {
        formula: string;
        language: 'typescript' | 'python';
        snippet: string;
        variables: ModelVariable[];
    };
}

export interface SportModelFormula {
    id: string;
    name: string;
    subtitle: string;
    engineBadge: string;
    overview: {
        human: string;
        math: string;
    };
    sections: ModelSection[];
}

export const MODEL_FORMULAS: Record<string, SportModelFormula> = {
    NFL: {
        id: 'NFL',
        name: 'NFL (National Football League)',
        subtitle: 'Opponent-Adjusted EPA, Personnel Downgrades & Monte Carlo Simulation',
        engineBadge: 'EPA & Monte Carlo Engine',
        overview: {
            human: 'The NFL model evaluates football games play-by-play using Expected Points Added (EPA). It determines how efficiently each offense moves the ball against the opponent’s pass defense and run defense, adjusts for missing quarterbacks and offensive linemen, and applies real-time weather and travel fatigue to project the true point spread.',
            math: 'Calculates blended Net EPA per snap regressed against league baselines (+0.05 pass, -0.02 rush), scales across 63.5 plays/game, injects dynamic HFA (1.65 + fatigue/altitude), and computes Z-score spread edges against normal distribution (σ = 13.8).'
        },
        sections: [
            {
                id: 'nfl-epa',
                title: '1. Opponent-Adjusted EPA / Play',
                category: 'Efficiency Metrics',
                human: {
                    summary: 'Measures how much each play advances the team toward scoring, adjusted for the strength of the opposing defense.',
                    howItWorks: 'Expected Points Added (EPA) measures if a play helped or hurt the drive relative to historical down, distance, and field position baselines. SharpSim splits offensive production into passing and rushing, compares each against the opponent\'s defensive pass and run EPA allowed, and blends them based on how often the team passes in neutral game states.',
                    example: 'If the Chiefs average +0.22 Pass EPA/play facing a Raiders secondary allowing +0.10 Pass EPA (league avg is +0.05), KC gets an offensive projection of +0.27 Pass EPA/play. Blended with their rush EPA at a 62% pass rate, KC\'s overall offensive projection is +0.19 EPA/play.',
                    bettorTakeaway: 'Pass-heavy offenses matched against bottom-tier secondaries produce the largest positive scoring adjustments in the entire NFL model.'
                },
                code: {
                    formula: 'homeBlendedEPA = (passRate × homePassEPA) + ((1 - passRate) × homeRushEPA)',
                    language: 'typescript',
                    snippet: `// 1. Calculate opponent-adjusted EPA deltas vs league baseline
const LEAGUE_AVG_PASS = 0.05;
const LEAGUE_AVG_RUSH = -0.02;

const homePassEPA = homeOffPassEPA + awayDefPassEPA - LEAGUE_AVG_PASS;
const homeRushEPA = homeOffRushEPA + awayDefRushEPA - LEAGUE_AVG_RUSH;

// 2. Blend based on neutral passing frequency
const homeBlendedEPA = 
  (homeNeutralPassRate * homePassEPA) + 
  ((1 - homeNeutralPassRate) * homeRushEPA);`,
                    variables: [
                        { name: 'homeOffPassEPA', desc: 'Offensive passing EPA per dropback', benchmark: '+0.05 avg' },
                        { name: 'awayDefPassEPA', desc: 'Opponent defensive pass EPA allowed (negative = elite)', benchmark: '+0.05 avg' },
                        { name: 'homeNeutralPassRate', desc: 'Percentage of plays passing in 1-score situations', benchmark: '58% avg' }
                    ]
                }
            },
            {
                id: 'nfl-score',
                title: '2. Expected Points & Projected Spread',
                category: 'Spread & Margin',
                human: {
                    summary: 'Translates efficiency into projected final scores and calculates the true point spread.',
                    howItWorks: 'An average NFL game features roughly 63.5 offensive snaps per team from a scoring baseline of ~21.8 points. Every 0.10 net EPA shift per play translates into ~6.35 points on the scoreboard. By combining expected offensive points with dynamic home field advantage, the model determines the projected margin.',
                    example: 'Team A has +0.14 blended EPA and Team B has -0.06 blended EPA (+0.20 net differential). Over 63.5 plays, Team A gains +12.7 points. Adding 1.65 HFA results in a projected score of 28.5 to 14.1 (Projected Spread: -14.5).',
                    bettorTakeaway: 'SharpSim uses the standard betting convention where a negative spread indicates the favorite (e.g., -6.5 means the home team is favored by 6.5).'
                },
                code: {
                    formula: 'homeExpectedPts = 21.8 + (homeBlendedEPA × 63.5) + (hca × 0.55)',
                    language: 'typescript',
                    snippet: `const BASELINE_POINTS = 21.8;
const AVG_PLAYS_PER_GAME = 63.5;

// Expected points for host and visitor
const homeExpectedPts = BASELINE_POINTS + (homeBlendedEPA * AVG_PLAYS_PER_GAME) + (hca * 0.55);
const awayExpectedPts = BASELINE_POINTS + (awayBlendedEPA * AVG_PLAYS_PER_GAME) - (hca * 0.45);

const projectedMargin = homeExpectedPts - awayExpectedPts;
// Round to half-point spread (negative = home favored)
const projectedSpread = -Math.round(projectedMargin * 2) / 2;
const projectedTotal = Math.round((homeExpectedPts + awayExpectedPts) * 2) / 2;`,
                    variables: [
                        { name: 'BASELINE_POINTS', desc: 'Average points scored per team in modern NFL', benchmark: '21.8 pts' },
                        { name: 'AVG_PLAYS_PER_GAME', desc: 'Average offensive snaps per team per contest', benchmark: '63.5 plays' },
                        { name: 'hca', desc: 'Dynamic home field advantage point adjustment', benchmark: '1.65 pts' }
                    ]
                }
            },
            {
                id: 'nfl-injuries',
                title: '3. Quarterback Value & Offensive Line Downgrades',
                category: 'Personnel Adjustments',
                human: {
                    summary: 'Penalizes team projections when key quarterbacks or offensive line starters are sidelined.',
                    howItWorks: 'Quarterbacks are the single most valuable individuals in professional sports. If a Tier 1 elite starter (Mahomes, Allen, Lamar) sits out, their backup is worth 6.0 to 7.5 fewer points on the spread. Additionally, losing 2 or more starting offensive linemen increases sack and pressure probability, triggering an additional penalty up to -3.0 points.',
                    example: 'If an elite quarterback is ruled out and a bridge backup starts, the team is instantly downgraded by 6.0 points. If their left tackle is also out, the total deduction reaches 7.25 points.',
                    bettorTakeaway: 'Early-week betting value frequently appears immediately after injury reports break, before the sportsbook line fully adjusts to the backup quarterback.'
                },
                code: {
                    formula: 'RosterDeduction = QBDowngrade + min(3.0, missingOLStarters × 1.25)',
                    language: 'typescript',
                    snippet: `const QB_VALUE_TIERS: Record<string, number> = {
  Tier1_Elite: 7.5,     // Mahomes, Allen, Lamar
  Tier2_ProBowl: 4.5,   // Burrow, Stroud, Dak, Purdy
  Tier3_AverageStarter: 3.0,
  Tier4_Backup: 1.5
};

const qbPenalty = starterActive 
  ? 0 
  : (QB_VALUE_TIERS[starterTier] - QB_VALUE_TIERS.Tier4_Backup);

// Offensive line cluster penalty
const olPenalty = missingOLCount >= 2 ? Math.min(3.0, missingOLCount * 1.25) : 0;
const totalPersonnelDeduction = qbPenalty + olPenalty;`,
                    variables: [
                        { name: 'starterTier', desc: 'Quarterback baseline value tier (Tier 1 down to Tier 4)', benchmark: '7.5 to 1.5 pts' },
                        { name: 'missingOLCount', desc: 'Number of starting offensive linemen confirmed out', benchmark: 'Max 3.0 pts penalty' }
                    ]
                }
            },
            {
                id: 'nfl-weather',
                title: '4. Dynamic Home Field Advantage (HFA) & Weather',
                category: 'Environmental Factors',
                human: {
                    summary: 'Accounts for Thursday night short rest, Mile High altitude, sustained wind, and cold weather.',
                    howItWorks: 'Home field advantage is no longer a generic 3.0 points across the board. SharpSim uses a modern baseline of 1.65 points. Short rest on Thursday Night Football gives the home team an extra +0.75 points, and Denver\'s high altitude adds +1.20 points. High wind (15+ mph) suppresses deep passes and field goals, reducing the projected total.',
                    example: 'A Thursday night game in Denver grants the Broncos a massive 1.65 + 0.75 + 1.20 = +3.60 point home advantage. If sustained winds hit 20 mph, the game total is reduced by ~6.7 points.',
                    bettorTakeaway: 'High sustained wind (15+ mph) is the single strongest indicator for betting the Under on game totals.'
                },
                code: {
                    formula: 'HFA = 1.65 + ShortRest(+0.75) + Altitude(+1.20) + TravelDelta',
                    language: 'typescript',
                    snippet: `let hca = 1.65; // Base NFL home field advantage
if (isThursdayNightShortRest) hca += 0.75;
if (isDenverMileHighAltitude) hca += 1.20;

let passEpaWeatherAdj = 0;
let totalWeatherAdj = 0;

if (!isDome && windMph >= 15) {
  passEpaWeatherAdj -= 0.08;
  totalWeatherAdj -= 4.5 + (windMph - 15) * 0.45;
}
if (!isDome && tempFahrenheit < 25) {
  totalWeatherAdj -= 2.0;
}`,
                    variables: [
                        { name: 'Base HFA', desc: 'Empirical modern NFL home field advantage', benchmark: '1.65 pts' },
                        { name: 'windMph', desc: 'Sustained ground wind speed in outdoor stadiums', benchmark: '15+ mph threshold' }
                    ]
                }
            },
            {
                id: 'nfl-zscore',
                title: '5. Z-Score Statistical Edge & Tier Signals',
                category: 'Value & Sizing',
                human: {
                    summary: 'Determines the statistical strength of the edge between the sportsbook line and the model projection.',
                    howItWorks: 'NFL margins have a standard deviation of 13.8 points. SharpSim calculates the point difference (spread edge) and divides it by 13.8 to compute a standardized Z-score. Point edges of 3.0+ earn a STRONG VALUE signal, while edges of 5.5+ earn ELITE VALUE.',
                    example: 'If the sportsbooks set the spread at -3.5 but the model calculates -7.0, the spread edge is +3.5 points on the favorite. This triggers a STRONG VALUE recommendation.',
                    bettorTakeaway: 'Key numbers in football (3, 7, 10) mean that crossing from 2.5 to 3.5 is far more valuable than moving from 11.5 to 12.5.'
                },
                code: {
                    formula: 'Z = |MarketSpread - ProjectedSpread| / 13.8',
                    language: 'typescript',
                    snippet: `const spreadEdge = marketSpread - projectedSpread;
const zScore = Math.abs(spreadEdge) / 13.8;

let betSignal: 'ELITE VALUE' | 'STRONG VALUE' | 'PLAYABLE' | 'No Play' = 'No Play';
let confidence = 'Low';

if (Math.abs(spreadEdge) >= 5.5) {
  betSignal = 'ELITE VALUE';
  confidence = 'High';
} else if (Math.abs(spreadEdge) >= 3.0) {
  betSignal = 'STRONG VALUE';
  confidence = 'High';
} else if (Math.abs(spreadEdge) >= 1.5) {
  betSignal = 'PLAYABLE';
  confidence = 'Moderate';
}`,
                    variables: [
                        { name: 'spreadEdge', desc: 'Difference between market spread and model spread', benchmark: 'Points scale' },
                        { name: '13.8', desc: 'Historical standard deviation of NFL game margins', benchmark: 'σ = 13.8 pts' }
                    ]
                }
            }
        ]
    },

    NBA: {
        id: 'NBA',
        name: 'NBA (National Basketball Association)',
        subtitle: 'Pace-Scaled True Power Ratings, RAPM Player Impact & Schedule Fatigue',
        engineBadge: 'Pace & RAPM Engine',
        overview: {
            human: 'The NBA model evaluates teams on a per-100 possessions efficiency scale (True Power Rating). It dynamically adjusts for expected game pace, penalizes teams when stars rest or are questionable using advanced plus-minus (RAPM), and factors in schedule fatigue such as back-to-backs and elevation.',
            math: 'Computes Lineup-Adjusted Net Rating per 100 possessions, scales to predicted game tempo ((HomePace + AwayPace)/2), subtracts dynamic HCA (1.50 ± fatigue/altitude), and maps edge to normal distribution (σ = 11.8).'
        },
        sections: [
            {
                id: 'nba-pace',
                title: '1. True Power Rating (TPR) & Pace Scaling',
                category: 'Efficiency Metrics',
                human: {
                    summary: 'Calculates team strength per 100 possessions and scales the margin to the expected speed of the game.',
                    howItWorks: 'Every team has an offensive and defensive rating per 100 possessions. SharpSim averages the two teams\' typical tempos to project the game\'s total possessions. Faster matchups provide more opportunities, widening the projected point margin between mismatched teams.',
                    example: 'Boston (+8.5 Net Rating) plays Indiana (-1.5 Net Rating) in a game projected at 102 possessions. The efficiency gap is +10.0 points per 100 possessions. Over 102 possessions, the expected margin is 10.2 points before home court.',
                    bettorTakeaway: 'Fast pace amplifies efficiency gaps between great teams and bad teams; slow games keep underdogs closer.'
                },
                code: {
                    formula: 'Projected Spread = AwayNetPerGame - HomeNetPerGame - DynamicHCA',
                    language: 'typescript',
                    snippet: `// 1. Predict game pace
const predictedPace = (homePace * 0.5) + (awayPace * 0.5);

// 2. Scale net rating to expected game possessions
const homeNetPerGame = (homeTPR / 100) * predictedPace;
const awayNetPerGame = (awayTPR / 100) * predictedPace;

// 3. Projected spread (negative = home favored)
const projectedSpread = awayNetPerGame - homeNetPerGame - dynamicHCA;`,
                    variables: [
                        { name: 'predictedPace', desc: 'Projected possessions per 48 minutes', benchmark: '99.0 possessions avg' },
                        { name: 'homeTPR', desc: 'Lineup-adjusted net rating per 100 possessions', benchmark: 'Points/100 scale' }
                    ]
                }
            },
            {
                id: 'nba-injuries',
                title: '2. Player Impact & Injury Value (RAPM / VORP)',
                category: 'Personnel Adjustments',
                human: {
                    summary: 'Calculates the exact point value of injured or resting players based on plus-minus impact and minutes.',
                    howItWorks: 'Instead of assigning subjective point values, SharpSim evaluates Regularized Adjusted Plus-Minus (RAPM), On/Off court differential, and usage rate. If an MVP-level player (e.g., Jokic) sits, the team loses up to 8.0 points. Questionable players receive an expected-value probability discount (55% chance of being out).',
                    example: 'An All-Star player with a +5.5 point impact is listed Questionable. The model applies a 55% probability weight: -5.5 × 0.55 = -3.0 points deducted from the team rating.',
                    bettorTakeaway: 'Betting ahead of confirmed injury reports on Questionable status frequently locks in substantial market value.'
                },
                code: {
                    formula: 'Penalty = -(RAPM_z + 0.5 × OnOff_z + 0.3 × Usage_z) × 2.5 × (Mins/48) × Prob',
                    language: 'typescript',
                    snippet: `// Calculate Net Rating impact per 48 minutes
const zSum = rapm_z + (0.5 * onOff_z) + (0.3 * usage_z);
const rawImpact = (zSum > 0 ? zSum * 2.5 : playerBPM);
const playerImpact = rawImpact * (expectedMinutes / 48.0);

// Status probability weights
const weights: Record<string, number> = {
  OUT: 1.00,
  DOUBTFUL: 0.80,
  QUESTIONABLE: 0.55,
  GTD: 0.40
};

const availabilityWeight = weights[status.toUpperCase()] || 0;
// Team adaptation discount if player has missed many recent games
const adaptationFactor = 1.0 - Math.min(0.6, gamesMissedLast25 / 25.0);

const injuryPenalty = -playerImpact * availabilityWeight * adaptationFactor;`,
                    variables: [
                        { name: 'playerImpact', desc: 'Points per game contributed above replacement', benchmark: 'Star: 5.5 to 8.0 pts' },
                        { name: 'availabilityWeight', desc: 'Probability multiplier for injury designations', benchmark: 'Q: 0.55, Out: 1.0' }
                    ]
                }
            },
            {
                id: 'nba-fatigue',
                title: '3. Dynamic Home Court Advantage (Fatigue & Altitude)',
                category: 'Environmental Factors',
                human: {
                    summary: 'Adjusts home court advantage based on back-to-back rest disadvantages and high elevation.',
                    howItWorks: 'NBA home court averages 1.5 points. However, playing the second night of a back-to-back costs a team roughly 0.8 points due to fatigue. If the away team is on a back-to-back and traveling to Denver or Utah (elevation > 1200m), home court advantage expands to nearly 3.0 points.',
                    example: 'Visiting team on 0 days rest playing in Denver: Base (1.5) + Road Fatigue (+0.8) + Altitude (+0.5) = +2.8 points for the Nuggets.',
                    bettorTakeaway: 'Back-to-backs with travel are the most consistent fatigue factor in professional basketball handicapping.'
                },
                code: {
                    formula: 'DynamicHCA = BaseHCA (1.5) + RestFatigue + AltitudeBonus',
                    language: 'typescript',
                    snippet: `let hca = 1.5; // Base NBA HCA

if (homeRest.isBackToBack) hca -= 0.8;
if (awayRest.isBackToBack) hca += 0.8;

// Elevation advantage for Denver & Utah (>1200 meters)
if (context.elevationMeters > 1200) {
  hca += 0.5;
}`,
                    variables: [
                        { name: 'Base HCA', desc: 'Standard NBA regular season home court baseline', benchmark: '1.5 pts' },
                        { name: 'Fatigue Delta', desc: 'Penalty applied when playing on zero days of rest', benchmark: '±0.8 pts' }
                    ]
                }
            },
            {
                id: 'nba-zscore',
                title: '4. Z-Score Edge & Steam Movement',
                category: 'Value & Sizing',
                human: {
                    summary: 'Measures point spread value against NBA variance and checks whether sharp betting moves confirm the pick.',
                    howItWorks: 'The difference between the sportsbook spread and model spread is divided by NBA standard deviation (11.8 points). The model also tracks line movement ("steam") from market open to current line to confirm that sharp syndicates are backing the same side.',
                    example: 'Market line is -4.5, model projects -8.0. Edge = 3.5 points. Z = 3.5 / 11.8 = 0.30. If the line opened at -4.0 and moved to -4.5 toward our pick, steam confirms the bet.',
                    bettorTakeaway: 'When model edge and market steam align, historical hit rates improve significantly.'
                },
                code: {
                    formula: 'Z = (MarketSpread - ProjectedSpread) / 11.8',
                    language: 'typescript',
                    snippet: `const MODEL_STD_DEV = 11.8;
const edge = marketSpread - projectedSpread;
const zScore = edge / MODEL_STD_DEV;

// Check if market movement confirms the model
const modelFavorsHome = projectedSpread < marketCurrent;
const isConfirmedBySteam = modelFavorsHome 
  ? (marketCurrent < marketOpen) 
  : (marketCurrent > marketOpen);`,
                    variables: [
                        { name: 'MODEL_STD_DEV', desc: 'Historical standard deviation of NBA game margins', benchmark: '11.8 pts' },
                        { name: 'isConfirmedBySteam', desc: 'Boolean indicating whether sharp market movement agrees', benchmark: 'True / False' }
                    ]
                }
            }
        ]
    },

    MLB: {
        id: 'MLB',
        name: 'MLB (Major League Baseball)',
        subtitle: 'Starting Pitcher Run Expectancy, Dynamic Pythagorean & Moneyline Value',
        engineBadge: 'Pythagenpat & SP Model',
        overview: {
            human: 'The MLB model focuses on starting pitcher quality, team offensive run creation (wRC+), and bullpen regression. It translates projected runs into win probabilities using Bill James\' dynamic Pythagorean theorem, and tests for positive expected value (+EV) against sportsbook moneylines and runlines.',
            math: 'Suppresses league run baseline (4.50) via Starting Pitcher FIP/ERA delta against benchmark (4.20), computes win expectation via Pythagenpat exponent (k = (RunsH + RunsA)^0.287), and evaluates spread Z-score (σ = 4.0).'
        },
        sections: [
            {
                id: 'mlb-pitcher',
                title: '1. Starting Pitcher Run Expectancy Adjustment',
                category: 'Pitching Matchup',
                human: {
                    summary: 'Adjusts expected runs scored based on the starting pitcher\'s skill compared to an average starter (4.20 ERA).',
                    howItWorks: 'Starting pitchers account for roughly 60% of total run prevention. An elite starter with a 2.80 ERA suppresses ~0.84 runs per 9 innings compared to league average. SharpSim docks the opponent\'s run expectancy directly before factoring in bullpen relief and home field advantage.',
                    example: 'Facing an ace starter (3.00 SP rating), the opponent\'s baseline expectation of 4.50 runs is adjusted by (4.20 - 3.00) × 0.60 = -0.72 runs, reducing their expected scoring to 3.78 runs.',
                    bettorTakeaway: 'Starting pitching is the largest single-variable driver in daily baseball betting odds.'
                },
                code: {
                    formula: 'ExpectedRuns = 4.50 × (OffenseRating / DefenseRating) + PitcherRunAdjustment',
                    language: 'typescript',
                    snippet: `const LEAGUE_AVERAGE_RUNS = 4.50;
const BENCHMARK_SP = 4.20;

// Pitcher run adjustment: 1.0 difference in starter rating = ~0.60 runs
const homePitcherRunAdjustment = homePitcher ? (BENCHMARK_SP - homePitcher.sp) * 0.60 : 0;
const awayPitcherRunAdjustment = awayPitcher ? (BENCHMARK_SP - awayPitcher.sp) * 0.60 : 0;

let expectedRunsHome = LEAGUE_AVERAGE_RUNS * (homeOR / awayDR) + awayPitcherRunAdjustment;
let expectedRunsAway = LEAGUE_AVERAGE_RUNS * (awayOR / homeDR) + homePitcherRunAdjustment;

expectedRunsHome = Math.max(1.0, expectedRunsHome);
expectedRunsAway = Math.max(1.0, expectedRunsAway);`,
                    variables: [
                        { name: 'BENCHMARK_SP', desc: 'League average starting pitcher benchmark rating', benchmark: '4.20 ERA/FIP' },
                        { name: '0.60', desc: 'Empirical run suppression weight per point of pitcher rating', benchmark: '0.60 runs/pt' }
                    ]
                }
            },
            {
                id: 'mlb-pythag',
                title: '2. Dynamic Pythagorean Win Expectancy',
                category: 'Win Probability',
                human: {
                    summary: 'Converts expected runs into an exact win probability using a dynamic scoring exponent.',
                    howItWorks: 'In baseball, a 3-2 game has much higher variance than an 8-4 game. Instead of a fixed exponent (like 2.0), SharpSim uses the Pythagenpat exponent: k = (HomeRuns + AwayRuns)^0.287. Low-scoring games bring probabilities closer to 50/50, while high-scoring games reward the stronger offense.',
                    example: 'Home team projected for 5.2 runs, Away team projected for 3.4 runs. Total = 8.6 runs. Exponent = 8.6^0.287 = 1.85. Home win probability = (5.2^1.85) / (5.2^1.85 + 3.4^1.85) = 67.2%.',
                    bettorTakeaway: 'In low-scoring projected pitcher duels, taking the underdog on the +1.5 runline provides exceptional value.'
                },
                code: {
                    formula: 'P(Home) = HomeRuns^k / (HomeRuns^k + AwayRuns^k), where k = (TotalRuns)^0.287',
                    language: 'typescript',
                    snippet: `// Dynamic Pythagenpat exponent
const pythagExp = Math.pow(expectedRunsHome + expectedRunsAway, 0.287);

const pythagHomeWinProb = Math.pow(expectedRunsHome, pythagExp) / 
  (Math.pow(expectedRunsHome, pythagExp) + Math.pow(expectedRunsAway, pythagExp));

const homeWinProbPct = pythagHomeWinProb * 100;
const awayWinProbPct = (1 - pythagHomeWinProb) * 100;

const projectedRunDiff = expectedRunsHome - expectedRunsAway;
const projectedSpread = -projectedRunDiff;`,
                    variables: [
                        { name: 'pythagExp', desc: 'Dynamic exponent based on combined projected scoring', benchmark: 'Usually 1.70 to 1.95' },
                        { name: 'homeWinProbPct', desc: 'Calculated true win probability for the home side', benchmark: '0% to 100%' }
                    ]
                }
            },
            {
                id: 'mlb-edge',
                title: '3. Runline (-1.5) & Moneyline Value Edge',
                category: 'Value & Sizing',
                human: {
                    summary: 'Compares the model\'s win probability against the sportsbook\'s odds to pinpoint positive expected value (+EV).',
                    howItWorks: 'Sportsbook moneylines are converted into implied break-even probabilities. If SharpSim\'s model calculates a 62% win chance for a team whose market odds imply only 55%, the difference is a +7.0% mathematical edge.',
                    example: 'Bookmaker offers -125 (55.6% implied win probability). Model projects true win probability at 61.5%. Edge = +5.9%, triggering an ELITE VALUE recommendation.',
                    bettorTakeaway: 'Over a 162-game season, consistently capturing 3% to 6% edges on baseball moneylines overcomes bookmaker juice and yields strong profits.'
                },
                code: {
                    formula: 'Edge% = ModelWinProbability% - MarketImpliedProbability%',
                    language: 'typescript',
                    snippet: `// Convert American moneyline to implied probability
const marketImpliedProb = moneyline < 0 
  ? Math.abs(moneyline) / (Math.abs(moneyline) + 100) 
  : 100 / (moneyline + 100);

const edgePct = homeWinProbPct - (marketImpliedProb * 100);
const zScore = (marketSpread - projectedSpread) / 4.0;

let betSignal = 'No Play';
if (edgePct >= 6.0) betSignal = 'ELITE VALUE';
else if (edgePct >= 4.0) betSignal = 'STRONG VALUE';
else if (edgePct >= 2.5) betSignal = 'PLAYABLE';`,
                    variables: [
                        { name: 'marketImpliedProb', desc: 'Vig-inclusive implied probability from bookmaker odds', benchmark: 'Decimal %' },
                        { name: '4.0', desc: 'Standard deviation divisor for MLB runline margin', benchmark: 'σ = 4.0 runs' }
                    ]
                }
            }
        ]
    },

    NCAAM: {
        id: 'NCAAM',
        name: 'NCAAM (Men\'s College Basketball)',
        subtitle: 'Tempo-Adjusted Net Ratings, Box Plus/Minus & College HCA',
        engineBadge: 'Tempo & BPM Engine',
        overview: {
            human: 'The NCAAM model accounts for the massive diversity of play styles in college basketball, where team tempos range from 60 to 78 possessions per game. It scales efficiency differentials to predicted game tempo, incorporates substantial college home court advantage (3.0 pts), and evaluates player absences using Box Plus/Minus.',
            math: 'Projects spread as -((NetRatingDiff + HCA) / 100) × PredictedPace, docks absences against replacement baseline (-2.0 BPM), and evaluates edge against normal distribution (σ = 12.0).'
        },
        sections: [
            {
                id: 'ncaam-tempo',
                title: '1. Tempo-Adjusted Net Rating & Projected Spread',
                category: 'Spread & Margin',
                human: {
                    summary: 'Calculates point spreads based on efficiency per 100 possessions scaled by the predicted pace and college home court.',
                    howItWorks: 'College basketball teams play at wildly different speeds (e.g., Virginia plays ~60 possessions while Alabama plays ~76). SharpSim blends both teams\' average pace, calculates the net efficiency differential, adds 3.0 points for college home court advantage, and scales the result to the predicted pace.',
                    example: 'Home team has a +10.0 net rating, Away has +2.0. The net gap is +8.0. Adding +3.0 home court gives +11.0. If predicted game pace is 70 possessions, projected spread is -((11.0 / 100) × 70) = -7.7 points.',
                    bettorTakeaway: 'Pace mismatches create significant betting opportunities on both spreads and totals before market consensus adjusts.'
                },
                code: {
                    formula: 'ProjectedSpread = -((NetGap / 100) × PredictedPace)',
                    language: 'typescript',
                    snippet: `const HCA_NET = 3.0; // College basketball home court advantage

// 1. Predicted game tempo
const hp = homeStats.powerRatings.avgPace || 70;
const ap = awayStats.powerRatings.avgPace || 70;
const predictedPace = (hp * 0.5) + (ap * 0.5);

// 2. Efficiency gap with home court
const homeAdj = homeBaseline - homeInj.adj;
const awayAdj = awayBaseline - awayInj.adj;
const gapNet = homeAdj - awayAdj + HCA_NET;

// 3. Projected spread (negative = home favored)
const projectedSpread = -((gapNet / 100) * predictedPace);`,
                    variables: [
                        { name: 'HCA_NET', desc: 'Substantial collegiate home court advantage', benchmark: '3.0 pts' },
                        { name: 'predictedPace', desc: 'Combined possessions per 40-minute contest', benchmark: '70.0 avg' }
                    ]
                }
            },
            {
                id: 'ncaam-bpm',
                title: '2. College Box Plus/Minus (BPM) Injury Penalty',
                category: 'Personnel Adjustments',
                human: {
                    summary: 'Quantifies player absences against a replacement-level bench baseline (-2.0 BPM).',
                    howItWorks: 'College benches are significantly shallower than the NBA. When a 30-minute starter with a +4.0 BPM misses a game, the replacement player is typically -2.0 BPM. The lost productivity over their minutes share deducts points directly from the team\'s power rating.',
                    example: 'A star guard (+5.0 BPM, 32 mpg) is ruled out. The penalty is (5.0 - (-2.0)) × (32 / 40) = 5.6 points subtracted from the team\'s rating.',
                    bettorTakeaway: 'College basketball injury reports are released closer to tip-off; reacting quickly to injury news offers substantial edges.'
                },
                code: {
                    formula: 'Penalty = -(PlayerBPM - ReplacementBPM) × (MinutesPerGame / 40)',
                    language: 'typescript',
                    snippet: `const REPLACEMENT_BPM = -2.0;

function calculateCollegeInjAdjustment(injuries: any[]) {
  let adj = 0;
  for (const inj of injuries) {
    const status = inj.status || '';
    if (status.includes('Out') || status.includes('Suspended')) {
      const bpm = inj.bpm || 2.0;
      const mpg = inj.mpg || 30;
      const impact = (bpm - REPLACEMENT_BPM) * (mpg / 40.0);
      adj += impact;
    }
  }
  return adj;
}`,
                    variables: [
                        { name: 'REPLACEMENT_BPM', desc: 'Baseline quality of an average collegiate bench substitute', benchmark: '-2.0 BPM' },
                        { name: 'mpg / 40.0', desc: 'Share of total game minutes played by the missing player', benchmark: 'Max 1.0 (40 mins)' }
                    ]
                }
            },
            {
                id: 'ncaam-zscore',
                title: '3. Z-Score & Statistical Value Tiers',
                category: 'Value & Sizing',
                human: {
                    summary: 'Tests the point difference against college basketball\'s higher variance (12.0 point standard deviation).',
                    howItWorks: 'College basketball games have wider outcome distributions and more frequent blowout margins. To filter out noise, SharpSim requires at least a 1.5 to 3.0 point discrepancy before issuing actionable bet signals.',
                    example: 'Market spread is -4.5, model spread is -8.5. Spread edge = 4.0 points. |Z| = 4.0 / 12.0 = 0.33, triggering a STRONG VALUE signal.',
                    bettorTakeaway: 'Avoid placing bets on thin college margins (<1.5 points); target games where the model spots significant market discrepancies.'
                },
                code: {
                    formula: 'Z = (MarketSpread - ProjectedSpread) / 12.0',
                    language: 'typescript',
                    snippet: `const BASE_STD_DEV = 12.0;
const zScore = (marketSpread - projectedSpread) / BASE_STD_DEV;
const absZ = Math.abs(zScore);

let betSignal = 'No Play';
if (absZ >= 1.0) betSignal = 'ELITE VALUE';      // 3.5+ pt edge
else if (absZ >= 0.75) betSignal = 'STRONG VALUE'; // 2.5+ pt edge
else if (absZ >= 0.55) betSignal = 'PLAYABLE';     // 1.5+ pt edge`,
                    variables: [
                        { name: 'BASE_STD_DEV', desc: 'Standard deviation of college basketball point margins', benchmark: '12.0 pts' },
                        { name: 'absZ', desc: 'Standardized absolute Z-score of the betting edge', benchmark: '≥0.75 for Strong' }
                    ]
                }
            }
        ]
    },

    UCL: {
        id: 'UCL',
        name: 'UCL (UEFA Champions League)',
        subtitle: 'Dixon-Coles Bivariate Poisson, Cross-League Normalization & Tau Dependency',
        engineBadge: 'Dixon-Coles Bivariate Model',
        overview: {
            human: 'The Champions League model uses a Dixon-Coles bivariate Poisson distribution to forecast exact scoreline probabilities. It factors in club attacking power, defensive resistance, European home ground advantage (+0.26 goals), cross-league coefficient adjustments (normalizing Premier League vs La Liga vs Bundesliga), and a correlation parameter for low-scoring matches.',
            math: 'Generates goal expectancies λ_home = exp(α_h + β_a + γ + Δκ) and λ_away = exp(α_a + β_h - Δκ), applies tau parameter (ρ = -0.05) to (0,0), (1,0), (0,1), (1,1) scores, and integrates over a 7x7 score matrix.'
        },
        sections: [
            {
                id: 'ucl-poisson',
                title: '1. Dixon-Coles Bivariate Poisson Goal Expectancy',
                category: 'Goal Expectancy',
                human: {
                    summary: 'Projects expected goals for both European soccer clubs based on attack, defense, and continental home advantage.',
                    howItWorks: 'Soccer goals follow a Poisson distribution. The expected goals for the home club (λ_home) and away club (λ_away) depend on the home attack rating (α), the away defensive vulnerability (β), European home advantage (+0.26 goals), and cross-league quality coefficients.',
                    example: 'Real Madrid (attack +0.56) hosting Dortmund (defense -0.22) with +0.26 UCL home advantage projects Madrid at exp(0.56 + (-0.22) + 0.26) = exp(0.60) = 1.82 expected goals.',
                    bettorTakeaway: 'Goal expectancies translate directly into true fair prices for Over/Under 2.5 goals and Both Teams to Score.'
                },
                code: {
                    formula: 'λ_home = exp(α_home + β_away + γ_ucl + (κ_home - κ_away))',
                    language: 'typescript',
                    snippet: `const UCL_HOME_ADV = 0.26; // European tournament home advantage

// λ (expected goals) bounded within realistic soccer parameters
const lambdaHome = Math.max(0.4, Math.min(4.5, 
  Math.exp(homeRatings.att + awayRatings.def + UCL_HOME_ADV + leagueDelta)));

const lambdaAway = Math.max(0.2, Math.min(3.8, 
  Math.exp(awayRatings.att + homeRatings.def - leagueDelta)));`,
                    variables: [
                        { name: 'UCL_HOME_ADV', desc: 'European continental home field boost in expected goals', benchmark: '+0.26 goals' },
                        { name: 'lambdaHome', desc: 'Expected goals scored by the host club', benchmark: 'Typically 1.20 to 2.40' }
                    ]
                }
            },
            {
                id: 'ucl-coeff',
                title: '2. Cross-League Quality Coefficients (κ)',
                category: 'League Normalization',
                human: {
                    summary: 'Normalizes domestic league dominance across different European competitions.',
                    howItWorks: 'A dominant club in Portugal or the Netherlands might score 3 goals a game domestically, but that does not equal 3 goals in the Premier League. SharpSim applies calibrated UEFA league strength coefficients to adjust ratings before calculating match expectancies.',
                    example: 'Premier League coefficient is 1.000, while Liga Portugal is 0.780. A Portuguese champion playing an English side has their attack regressed by the delta, preventing false edges on domestic juggernauts.',
                    bettorTakeaway: 'Never bet international club tournaments without cross-league normalization; domestic stats alone are misleading.'
                },
                code: {
                    formula: 'Δκ = κ_HomeLeague - κ_AwayLeague',
                    language: 'typescript',
                    snippet: `const LEAGUE_COEFFICIENTS: Record<string, number> = {
  'Premier League': 1.000,
  'La Liga': 0.952,
  'Bundesliga': 0.914,
  'Serie A': 0.902,
  'Ligue 1': 0.850,
  'Eredivisie / Liga Portugal': 0.780
};

const leagueDelta = 
  LEAGUE_COEFFICIENTS[homeLeague] - LEAGUE_COEFFICIENTS[awayLeague];`,
                    variables: [
                        { name: 'LEAGUE_COEFFICIENTS', desc: 'Empirical competitive strength multipliers by league', benchmark: '0.78 to 1.00' }
                    ]
                }
            },
            {
                id: 'ucl-tau',
                title: '3. Low-Score Tau Dependency Correction',
                category: 'Distribution Correction',
                human: {
                    summary: 'Corrects standard Poisson independence errors for low scores (0-0, 1-0, 0-1, 1-1) in knockout soccer.',
                    howItWorks: 'Standard Poisson models assume home goals and away goals are completely independent. In reality, once a team takes a 1-0 lead, tactical gameplay changes toward defensive containment, producing more 0-0 draws and 1-0 games than independent math predicts. The Dixon-Coles tau factor (ρ = -0.05) adjusts low score probabilities.',
                    example: 'A pure Poisson calculation might give a 0-0 draw a 7.5% chance; the Dixon-Coles tau correction inflates it to 9.2%, matching historical Champions League knockout data.',
                    bettorTakeaway: 'This correction is essential for accurately pricing Under 2.5 goals and draw props in high-stakes elimination fixtures.'
                },
                code: {
                    formula: 'P_tau(x, y) = P_poisson(x) × P_poisson(y) × τ(x, y, λ_h, λ_a, ρ)',
                    language: 'typescript',
                    snippet: `const rho = -0.05; // Dixon-Coles correlation parameter
let prob = poissonProb(h, lambdaHome) * poissonProb(a, lambdaAway);

// Apply Dixon-Coles tau adjustment
if (h === 0 && a === 0) prob *= (1.0 - lambdaHome * lambdaAway * rho);
else if (h === 1 && a === 0) prob *= (1.0 + lambdaAway * rho);
else if (h === 0 && a === 1) prob *= (1.0 + lambdaHome * rho);
else if (h === 1 && a === 1) prob *= (1.0 - rho);`,
                    variables: [
                        { name: 'rho (ρ)', desc: 'Empirical low-score correlation parameter', benchmark: '-0.05' },
                        { name: 'poissonProb', desc: 'Standard univariate Poisson probability function', benchmark: '(λ^k × e^-λ) / k!' }
                    ]
                }
            },
            {
                id: 'ucl-3way',
                title: '4. 3-Way Match Outcome Probabilities (Home / Draw / Away)',
                category: 'Win Probability',
                human: {
                    summary: 'Sums the 7x7 scoreline probability grid into exact percentages for Home Win, Draw, and Away Win.',
                    howItWorks: 'The model calculates every possible score from 0-0 up to 6-6. Summing all score combinations where home goals exceed away goals gives Home Win %, equal scores give Draw %, and away leads give Away Win %.',
                    example: 'Summing the matrix yields: Home Win 52%, Draw 26%, Away Win 22%.',
                    bettorTakeaway: 'Use these probabilities to identify mispriced Draw (+260 or better) and Underdog opportunities in European matches.'
                },
                code: {
                    formula: 'P(Home) = Σ P(h, a) [h > a] | P(Draw) = Σ P(h, h) | P(Away) = Σ P(h, a) [h < a]',
                    language: 'typescript',
                    snippet: `let pHome = 0, pDraw = 0, pAway = 0;

for (let h = 0; h <= 6; h++) {
  for (let a = 0; a <= 6; a++) {
    const prob = computeAdjustedProb(h, a, lambdaHome, lambdaAway);
    if (h > a) pHome += prob;
    else if (h === a) pDraw += prob;
    else pAway += prob;
  }
}

const total = pHome + pDraw + pAway || 1;
const winHome = Math.round((pHome / total) * 100);
const draw = Math.round((pDraw / total) * 100);
const winAway = Math.round((pAway / total) * 100);`,
                    variables: [
                        { name: 'winHome / draw / winAway', desc: 'Normalized 3-way moneyline outcome probabilities', benchmark: 'Sum = 100%' }
                    ]
                }
            }
        ]
    },

    EPL: {
        id: 'EPL',
        name: 'EPL (English Premier League)',
        subtitle: 'Rolling Non-Penalty xG, Exponential Form Decay & Asian Handicap Lines',
        engineBadge: 'Rolling xG & Asian Handicap',
        overview: {
            human: 'The English Premier League model strips away lucky finishing and penalty kicks by evaluating non-penalty Expected Goals (npxG) and non-penalty Expected Goals Against (npxGA). It applies an exponential time-decay factor to weigh recent form, adds English home ground advantage (+0.30 goals), and maps edges to Asian Handicap lines.',
            math: 'Computes club attack/defense ratings from 10-match rolling npxG relative to league benchmark (1.35), applies exponential decay (w = exp(-0.0065 × daysAgo)), and computes goal margins against normal spread (σ = 1.15).'
        },
        sections: [
            {
                id: 'epl-xg',
                title: '1. Rolling Non-Penalty xG / xGA Power Ratings',
                category: 'Efficiency Metrics',
                human: {
                    summary: 'Evaluates Premier League clubs using expected goals generated from open play and set pieces, ignoring lucky deflections and penalty kicks.',
                    howItWorks: 'A team might win 2-0 with only 0.40 xG while conceding 2.20 xGA. Over time, lucky teams regress. SharpSim uses a 10-match rolling average of non-penalty expected goals (npxG) and expected goals against (npxGA) compared to the Premier League average of 1.35 goals per match.',
                    example: 'Arsenal generates 2.10 npxG per match while conceding 0.85 npxGA. Their attack power is +0.55 and defense resistance is -0.37, ranking them among the top 2 teams in the league.',
                    bettorTakeaway: 'Teams with lucky records driven by penalty kicks are prime fade targets when facing high-caliber xG squads.'
                },
                code: {
                    formula: 'AttackPower = (RollingNPxG - 1.35) / 1.35 | DefensePower = (RollingNPxGA - 1.35) / 1.35',
                    language: 'typescript',
                    snippet: `const EPL_BENCHMARK_XG = 1.35; // League average xG per team per 90 min

const rollingNPxG = last10Matches.reduce((sum, m) => sum + m.npxG, 0) / 10;
const rollingNPxGA = last10Matches.reduce((sum, m) => sum + m.npxGA, 0) / 10;

const attackPower = (rollingNPxG - EPL_BENCHMARK_XG) / EPL_BENCHMARK_XG;
const defensePower = (rollingNPxGA - EPL_BENCHMARK_XG) / EPL_BENCHMARK_XG;`,
                    variables: [
                        { name: 'EPL_BENCHMARK_XG', desc: 'Average non-penalty expected goals in Premier League', benchmark: '1.35 xG / 90 min' },
                        { name: 'attackPower', desc: 'Standardized attacking offensive surplus', benchmark: '+0.50 elite, -0.25 weak' }
                    ]
                }
            },
            {
                id: 'epl-decay',
                title: '2. Time-Decay Form Weighting Factor',
                category: 'Recency Weighting',
                human: {
                    summary: 'Uses exponential decay to prioritize recent form while maintaining a reliable full-season baseline.',
                    howItWorks: 'Recent matches are far more predictive than games played 4 months ago under different tactical setups or before the transfer window. SharpSim applies an exponential half-life decay formula (~30-day half-life), ensuring recent fixtures carry 2x to 3x the weight of early-season games.',
                    example: 'A match played 10 days ago carries a 93% weighting, whereas a match played 70 days ago carries only 63% weighting.',
                    bettorTakeaway: 'Time-decay captures managerial changes and new tactical systems much faster than standard season-long tables.'
                },
                code: {
                    formula: 'Weight = exp(-0.0065 × DaysAgo)',
                    language: 'typescript',
                    snippet: `function calculateMatchWeight(matchDate: Date): number {
  const diffMs = Math.abs(Date.now() - matchDate.getTime());
  const daysAgo = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  
  // Exponential decay with ~30 day half-life
  return Math.exp(-0.0065 * daysAgo);
}`,
                    variables: [
                        { name: '0.0065', desc: 'Calibrated decay rate coefficient', benchmark: '~30-day half-life' },
                        { name: 'daysAgo', desc: 'Elapsed calendar days since the historical fixture', benchmark: '0 to 180 days' }
                    ]
                }
            },
            {
                id: 'epl-handicap',
                title: '3. Home Expectancy Boost & Asian Handicap Spreads',
                category: 'Spread & Margin',
                human: {
                    summary: 'Applies Premier League home advantage (+0.30 goals) and converts expected margins into Asian Handicap picks (-0.5, -1.0, etc.).',
                    howItWorks: 'Home pitch grants an average boost of +0.30 expected goals in the Premier League. The difference between projected home goals and away goals gives the expected goal margin, which is tested against the sportsbook\'s Asian Handicap line.',
                    example: 'Model projects Man City 2.45 goals vs West Ham 0.85 goals (projected margin +1.60 goals). If the market Asian Handicap is only -1.25, the model identifies significant value on Man City -1.25.',
                    bettorTakeaway: 'Asian Handicap eliminates the draw outcome (or refunds pushes), making it the preferred market for quantitative bettors.'
                },
                code: {
                    formula: 'ProjectedGoalMargin = λ_home - λ_away | Z = Margin / 1.15',
                    language: 'typescript',
                    snippet: `const EPL_HOME_ADVANTAGE = 0.30;

const lambdaHome = Math.exp(homeRatings.att + awayRatings.def + EPL_HOME_ADVANTAGE);
const lambdaAway = Math.exp(awayRatings.att + homeRatings.def);

const projectedGoalMargin = parseFloat((lambdaHome - lambdaAway).toFixed(2));
const zScore = parseFloat((projectedGoalMargin / 1.15).toFixed(2));

let betSignal = 'No Play';
if (Math.abs(zScore) >= 1.0) betSignal = 'ELITE VALUE';
else if (Math.abs(zScore) >= 0.70) betSignal = 'STRONG VALUE';
else if (Math.abs(zScore) >= 0.40) betSignal = 'PLAYABLE';`,
                    variables: [
                        { name: 'EPL_HOME_ADVANTAGE', desc: 'Expected goals added by playing at home in England', benchmark: '+0.30 goals' },
                        { name: '1.15', desc: 'Standard deviation of Premier League goal differentials', benchmark: 'σ = 1.15 goals' }
                    ]
                }
            }
        ]
    },

    NHL: {
        id: 'NHL',
        name: 'NHL (National Hockey League)',
        subtitle: '5v5 vs Power Play xGF/60, Starting Goalie GSAx & Regulation vs OT',
        engineBadge: 'xGF/60 & Goalie GSAx Engine',
        overview: {
            human: 'The NHL model breaks hockey scoring down into 5-on-5 even strength and special teams power plays evaluated by high-danger shot zones. It incorporates starting goalie Goals Saved Above Expected (GSAx), adjusts for backup goalies, and accounts for the 23.5% overtime coin-flip distribution to price 60-minute regulation lines and pucklines (-1.5).',
            math: 'Weights 5v5 xGF/60 (75%) and PP xGF/60 (25%) regressed against opponent xGA, adjusts starting goalie GSAx delta vs backup benchmark (-0.15), and models 60-minute tie probability (~23.5%) to split 3-way regulation and OT equity.'
        },
        sections: [
            {
                id: 'nhl-xg',
                title: '1. 5v5 Even-Strength vs Power Play Expected Goals (xGF/60)',
                category: 'Efficiency Metrics',
                human: {
                    summary: 'Splits scoring into 5-on-5 even strength (75% of game time) and special teams power plays (25% of game time) based on shot quality.',
                    howItWorks: 'A shot from the slot (high danger) has a ~15% chance of resulting in a goal, while a blue-line shot has under 2%. SharpSim evaluates each team\'s expected goals generated per 60 minutes (xGF/60) at 5v5 and on the power play, weighting them against the opponent\'s defensive suppression rates.',
                    example: 'A team generating 2.80 5v5 xGF/60 with a lethal power play (8.5 PP xGF/60) facing a heavily penalized opponent is projected for a total offensive expectation of 3.45 goals.',
                    bettorTakeaway: 'Teams that rely on unsustainable shooting percentages will regress; teams driving high-danger shot volume at 5v5 are reliable long-term investments.'
                },
                code: {
                    formula: 'TeamxGF60 = (5v5_xGF60 × 0.75) + (PP_xGF60 × 0.25)',
                    language: 'typescript',
                    snippet: `// 1. Calculate blended offensive and defensive rates per 60 minutes
const teamxGF60 = (evenStrength_xGF60 * 0.75) + (powerPlay_xGF60 * 0.25);
const opponentxGA60 = (oppEvenStrength_xGA60 * 0.75) + (oppPenaltyKill_xGA60 * 0.25);

// 2. Regress against NHL scoring baseline (3.05 goals/team)
const LEAGUE_AVG_NHL_XG = 3.05;
const expectedTeamGoals = (teamxGF60 / LEAGUE_AVG_NHL_XG) * opponentxGA60;`,
                    variables: [
                        { name: '0.75 / 0.25', desc: 'Game time weighting between 5v5 and special teams', benchmark: '75% Even / 25% PP' },
                        { name: 'LEAGUE_AVG_NHL_XG', desc: 'Average NHL goals scored per team per 60 minutes', benchmark: '3.05 goals' }
                    ]
                }
            },
            {
                id: 'nhl-goalie',
                title: '2. Goalie GSAx (Goals Saved Above Expected)',
                category: 'Goaltender Impact',
                human: {
                    summary: 'Evaluates the starting goaltender based on Goals Saved Above Expected (GSAx) per 60 minutes.',
                    howItWorks: 'Save percentage is misleading because bad defenses give up more high-danger chances. GSAx isolates the goalie: how many goals did they stop compared to what an average goalie would allow on those exact same shots? Replacing an elite starter (+0.35 GSAx/60) with a backup (-0.15 GSAx/60) shifts the game line by half a goal.',
                    example: 'Elite goalie (+0.38 GSAx/60) is rested and the backup starts. Opponent expected goals increase from 2.50 to 3.03, shifting the favorite line from -165 to -115.',
                    bettorTakeaway: 'Goalie confirmation is the single biggest catalyst for NHL line movement; never bet a hockey game before starting netminders are confirmed.'
                },
                code: {
                    formula: 'GoalieAdjustment = ConfirmedStarterGSAx60 - BackupBaseline (-0.15)',
                    language: 'typescript',
                    snippet: `const BACKUP_BASELINE_GSAX = -0.15; // Average backup baseline per 60 min
const starterGSAx60 = confirmedStarter.gsax_per_60; // e.g., +0.38 for elite goalie

// If backup is confirmed, downgrade team defense
const goalieAdjustment = isConfirmedBackup 
  ? (BACKUP_BASELINE_GSAX - starterGSAx60) 
  : 0;

const finalOpponentExpectedGoals = baseOpponentExpectedGoals - goalieAdjustment;`,
                    variables: [
                        { name: 'BACKUP_BASELINE_GSAX', desc: 'Expected performance level of an average backup netminder', benchmark: '-0.15 GSAx/60' },
                        { name: 'starterGSAx60', desc: 'Starter goals saved above expected per 60 minutes', benchmark: '+0.30 to +0.45 elite' }
                    ]
                }
            },
            {
                id: 'nhl-ot',
                title: '3. Regulation 60-Minute vs Overtime / Shootout Distribution',
                category: 'Outcome Modeling',
                human: {
                    summary: 'Accounts for the 23.5% probability that regular season games end tied in regulation and proceed to 3-on-3 overtime or shootouts.',
                    howItWorks: 'In the NHL, ties after 60 minutes go to sudden-death 3-on-3 overtime and shootouts, which are near coin-flips. SharpSim calculates regulation 3-way probabilities (Home, Draw, Away) and distributes overtime equity based on 3-on-3 possession stats.',
                    example: 'A heavy favorite with a 65% total win chance has only ~51% chance to win in regulation. Betting the "60-Minute Line" (regulation win only) pays substantially higher odds (e.g., -115 instead of -180).',
                    bettorTakeaway: 'Betting heavy favorites on the "60-Minute Regulation Moneyline" avoids overtime variance and delivers much better pricing.'
                },
                code: {
                    formula: 'P(TotalWin) = P(RegWin) + [P(Tie60Min) × P(HomeOTWin)]',
                    language: 'typescript',
                    snippet: `// Probability of tie after 60 minutes (sum of equal scorelines)
const pTied60Min = calculateTiedScoreProbability(lambdaHome, lambdaAway); // ~23.5%

// 3-on-3 overtime skill share
const home3v3Share = homeTeam.otRating / (homeTeam.otRating + awayTeam.otRating);
const pHomeOTWin = pTied60Min * home3v3Share;

const totalHomeWinProb = pHomeRegulationWin + pHomeOTWin;

// Puckline (-1.5 / +1.5) expectation
const projectedGoalSpread = lambdaHome - lambdaAway;
const pucklineEdge = (marketPuckline - projectedGoalSpread) / 1.45;`,
                    variables: [
                        { name: 'pTied60Min', desc: 'Empirical probability of NHL regular season 60-min tie', benchmark: '~23.5%' },
                        { name: '1.45', desc: 'Standard deviation of NHL goal differentials', benchmark: 'σ = 1.45 goals' }
                    ]
                }
            }
        ]
    }
};
