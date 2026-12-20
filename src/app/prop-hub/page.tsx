'use client';

import { useState, useMemo, useEffect } from 'react';
import type { PlayerProp } from '@/lib/types';
import { Skeleton } from '@/components/ui/skeleton';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { User, Loader2, RefreshCw, AlertCircle, Search, Sparkles, BarChart3, TrendingUp, TrendingDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { useCollection, useMemoFirebase, useFirestore } from '@/firebase';
import { collection, query, orderBy } from 'firebase/firestore';
import { useBetSlip } from '@/context/BetSlipContext';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { sortPropsByLikelihood } from '@/lib/prop-utils';

type ActivePropSport = 'NBA' | 'NFL' | 'EPL';

interface UIMarketProp {
    propId: string;
    playerName: string;
    playerId: string;
    line: number;
    overOdds: number;
    underOdds: number | null;
}

interface UIMarket {
    marketKey: string;
    marketName: string;
    props: UIMarketProp[];
}

interface UIGame {
    gameId: string;
    matchup: string;
    gameTime: string;
    sport: ActivePropSport;
    markets: UIMarket[];
}

const ACTIVE_PROP_SPORTS: ActivePropSport[] = ['NBA', 'NFL', 'EPL'];

const MARKET_NAMES: Record<string, string> = {
    // NBA
    player_points: 'Player Points',
    player_rebounds: 'Player Rebounds',
    player_assists: 'Player Assists',
    player_threes: 'Player Threes',
    player_blocks: 'Player Blocks',
    player_steals: 'Player Steals',
    player_turnovers: 'Player Turnovers',
    player_points_rebounds_assists: 'Pts + Reb + Ast',
    player_blocks_steals: 'Blocks + Steals',
    // NFL
    player_pass_yds: 'Passing Yards',
    player_rush_yds: 'Rushing Yards',
    player_reception_yds: 'Receiving Yards',
    player_pass_tds: 'Passing TDs',
    player_receptions: 'Receptions',
    player_anytime_td: 'Anytime TD',
    // EPL
    player_goal_scorer_anytime: 'Anytime Goal Scorer',
    player_shots_on_target: 'Shots on Target',
    player_shots: 'Total Shots',
};

const GAMELOG_CACHE = new Map<string, any[]>();

function getTrendStatValue(game: any, marketKey: string): number {
    const m = (marketKey || '').toLowerCase().replace(/^player_/, '').replace(/[^a-z_]/g, '');
    if (m in game && typeof game[m] === 'number') return game[m];
    if (m.includes('pass') && m.includes('td')) return game.pass_tds ?? 0;
    if (m.includes('pass') && m.includes('yd')) return game.pass_yds ?? 0;
    if (m.includes('rush') && m.includes('yd')) return game.rush_yds ?? 0;
    if (m.includes('reception') && m.includes('yd')) return game.reception_yds ?? 0;
    if (m.includes('receptions')) return game.receptions ?? 0;
    if (m.includes('anytime') && m.includes('td')) return game.anytime_td ?? 0;
    if (m.includes('goal')) return game.goal_scorer_anytime ?? game.goals ?? 0;
    if (m.includes('shots_on_target') || (m.includes('shot') && m.includes('target'))) return game.shots_on_target ?? 0;
    if (m.includes('shot')) return game.shots ?? 0;
    if (m.includes('point') && m.includes('rebound') && m.includes('assist')) return game.points_rebounds_assists ?? 0;
    if (m.includes('point')) return game.points ?? 0;
    if (m.includes('rebound')) return game.rebounds ?? 0;
    if (m.includes('assist')) return game.assists ?? 0;
    if (m.includes('three')) return game.threes ?? 0;
    return 0;
}

const getMarketDisplayName = (marketKey: string) => {
    if (MARKET_NAMES[marketKey]) return MARKET_NAMES[marketKey];
    return marketKey
        .replace(/^player_/, '')
        .split('_')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
};

const getMarketIcon = (marketKey: string) => {
    // NFL
    if (marketKey.includes('pass_yds')) return '🏈';
    if (marketKey.includes('rush_yds')) return '🏃';
    if (marketKey.includes('reception')) return '🙌';
    if (marketKey.includes('pass_td') || marketKey.includes('anytime_td')) return '🔥';
    // EPL
    if (marketKey.includes('goal')) return '⚽';
    if (marketKey.includes('shot')) return '🥅';
    // NBA
    if (marketKey.includes('point')) return '🏀';
    if (marketKey.includes('rebound')) return '🛡️';
    if (marketKey.includes('assist')) return '🤝';
    if (marketKey.includes('three')) return '🎯';
    return '📈';
};

const SportBadge = ({ sport }: { sport: ActivePropSport }) => {
    if (sport === 'NBA') {
        return (
            <Badge className="bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 font-black tracking-wider uppercase text-[10px] rounded-md px-2 py-0.5">
                🏀 NBA
            </Badge>
        );
    }
    if (sport === 'NFL') {
        return (
            <Badge className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-black tracking-wider uppercase text-[10px] rounded-md px-2 py-0.5">
                🏈 NFL
            </Badge>
        );
    }
    return (
        <Badge className="bg-sky-500/10 text-sky-400 border border-sky-500/20 font-black tracking-wider uppercase text-[10px] rounded-md px-2 py-0.5">
            ⚽ EPL
        </Badge>
    );
};

const InlinePlayerTrendChart = ({
    playerName,
    matchup,
    sport,
    marketKey,
    line,
}: {
    playerName: string;
    matchup: string;
    sport: ActivePropSport;
    marketKey: string;
    line: number;
}) => {
    const cacheKey = `${sport}:${playerName.toLowerCase()}`;
    const [games, setGames] = useState<any[]>(() => GAMELOG_CACHE.get(cacheKey) || []);
    const [loading, setLoading] = useState<boolean>(() => !GAMELOG_CACHE.has(cacheKey));
    const [gameCount, setGameCount] = useState<5 | 10>(5);

    useEffect(() => {
        if (GAMELOG_CACHE.has(cacheKey)) {
            setGames(GAMELOG_CACHE.get(cacheKey)!);
            setLoading(false);
            return;
        }
        let isMounted = true;
        setLoading(true);
        const params = new URLSearchParams({ sport, playerName, matchup });
        fetch(`/api/player-gamelog?${params.toString()}`)
            .then(r => r.json())
            .then(data => {
                if (isMounted && data.success && Array.isArray(data.games)) {
                    GAMELOG_CACHE.set(cacheKey, data.games);
                    setGames(data.games);
                }
            })
            .catch(() => {})
            .finally(() => {
                if (isMounted) setLoading(false);
            });
        return () => { isMounted = false; };
    }, [cacheKey, sport, playerName, matchup]);

    if (loading) {
        return (
            <div className="mt-2 py-4 flex items-center justify-center gap-2 text-xs text-slate-400 bg-slate-900/50 rounded-lg border border-slate-800/80">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                <span>Loading recent game trend...</span>
            </div>
        );
    }

    if (games.length === 0) {
        return (
            <div className="mt-2 py-3 px-3 text-center text-[11px] text-slate-500 bg-slate-900/40 rounded-lg border border-slate-800/80">
                No recent ESPN gamelog available for {playerName}.
            </div>
        );
    }

    const displayed = games.slice(-gameCount);
    const values = displayed.map(g => getTrendStatValue(g, marketKey));
    const maxVal = Math.max(...values, line, 1) * 1.3;
    const lineBottomPct = Math.min(Math.max((line / maxVal) * 100, 10), 88);
    const overCount = values.filter(v => v > line).length;
    const hitPct = displayed.length > 0 ? Math.round((overCount / displayed.length) * 100) : 0;

    return (
        <div className="mt-2 p-3 bg-slate-950/90 rounded-lg border border-slate-800/90 space-y-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <BarChart3 className="w-3.5 h-3.5 text-indigo-400" />
                    Last {displayed.length} Games • Line {line}
                </span>
                <div className="flex items-center gap-2">
                    <div className="flex items-center gap-0.5 bg-slate-900 p-0.5 rounded border border-slate-800">
                        <button
                            type="button"
                            onClick={() => setGameCount(5)}
                            className={`text-[10px] font-bold px-2 py-0.5 rounded ${gameCount === 5 ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'}`}
                        >
                            5G
                        </button>
                        <button
                            type="button"
                            onClick={() => setGameCount(10)}
                            className={`text-[10px] font-bold px-2 py-0.5 rounded ${gameCount === 10 ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'}`}
                        >
                            10G
                        </button>
                    </div>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border inline-flex items-center gap-1 ${
                        hitPct >= 50
                            ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                            : 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                    }`}>
                        {hitPct >= 50 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                        {overCount}/{displayed.length} Over ({hitPct}%)
                    </span>
                </div>
            </div>
            <div className="relative h-24 pt-4 pb-6 px-2 bg-slate-900/70 rounded border border-slate-800/70 flex items-end justify-around gap-1.5">
                <div
                    className="absolute left-2 right-2 border-t-2 border-dashed border-amber-400/90 z-10 pointer-events-none flex items-center justify-end"
                    style={{ bottom: `${lineBottomPct}%` }}
                >
                    <span className="text-[9px] font-mono font-bold text-amber-300 bg-slate-950 px-1 rounded -translate-y-1/2 border border-amber-400/50">
                        {line}
                    </span>
                </div>
                {displayed.map((g, idx) => {
                    const val = values[idx];
                    const isOver = val > line;
                    const isPush = val === line;
                    const heightPct = Math.max((val / maxVal) * 100, 8);
                    return (
                        <div key={idx} className="flex-1 flex flex-col items-center h-full justify-end relative z-20">
                            <span className={`text-[10px] font-bold font-mono mb-0.5 ${isOver ? 'text-emerald-400' : isPush ? 'text-slate-400' : 'text-rose-400'}`}>
                                {val}
                            </span>
                            <div
                                style={{ height: `${heightPct}%` }}
                                className={`w-full ${gameCount === 10 ? 'max-w-[18px]' : 'max-w-[26px]'} rounded-t ${
                                    isOver ? 'bg-emerald-500' : isPush ? 'bg-slate-500' : 'bg-rose-500'
                                }`}
                            />
                            <span className="absolute -bottom-5 text-[8px] sm:text-[9px] text-slate-400 whitespace-nowrap">
                                {g.opponent}
                            </span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

const PlayerPropRow = ({ prop, game, marketKey, marketName }: { prop: UIMarketProp, game: UIGame, marketKey: string, marketName: string }) => {
    const { addPick, picks } = useBetSlip();
    const [showTrend, setShowTrend] = useState(false);

    const isOneSided = prop.underOdds === null || prop.underOdds === undefined;

    const handlePick = (pickType: 'over' | 'under') => {
        const odds = pickType === 'over' ? prop.overOdds : prop.underOdds;
        if (odds === null || odds === undefined) return;

        const teams = game.matchup.includes(' @ ') ? game.matchup.split(' @ ') : game.matchup.split(' vs ');
        const awayName = teams[0] || 'Away';
        const homeName = teams[1] || 'Home';

        const gameForSlip = {
            id: game.gameId,
            sport: game.sport,
            startTime: game.gameTime,
            homeTeam: { id: '', name: homeName, logo: '', players: []},
            awayTeam: { id: '', name: awayName, logo: '', players: []},
        };

        const pickString = isOneSided
            ? 'Anytime (Yes)'
            : `${pickType.charAt(0).toUpperCase() + pickType.slice(1)} ${prop.line}`;

        addPick({
            game: gameForSlip,
            pick: `${prop.playerName} - ${pickString} (${marketName})`,
            odds: odds,
            betType: 'player_prop',
            marketId: `${prop.propId}`, 
            playerId: prop.playerId,
            market: marketName,
            line: prop.line,
        });
    };

    const getSelectedPickType = () => {
        const found = picks.find(p => p.marketId === prop.propId);
        if (!found) return null;
        return found.pick.includes('Under') ? 'under' : 'over';
    };

    const formatOdds = (odds: number) => {
        return odds > 0 ? `+${odds}` : `${odds}`;
    };

    const activeSelection = getSelectedPickType();

    return (
        <div className="py-3 px-4 rounded-xl bg-slate-950/60 border border-slate-900/60 hover:border-slate-800/80 transition-all">
            <div className="grid grid-cols-1 sm:grid-cols-12 items-center gap-3">
                <div className="sm:col-span-5 flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-slate-900 border border-slate-800 overflow-hidden flex items-center justify-center flex-shrink-0">
                        <img 
                            src={`https://api.dicebear.com/7.x/notionists/svg?seed=${encodeURIComponent(prop.playerName)}&backgroundColor=b6e3f4,c0aede,d1d4f9,ffdfbf,ffd5dc`} 
                            alt={prop.playerName} 
                            className="w-full h-full object-cover"
                            loading="lazy"
                        />
                    </div>
                    <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-200 truncate">{prop.playerName}</p>
                        <button
                            type="button"
                            onClick={() => setShowTrend(v => !v)}
                            className="text-[11px] font-semibold text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1 mt-0.5"
                        >
                            <BarChart3 className="w-3 h-3" />
                            <span>{showTrend ? 'Hide Trend' : 'View Trend'}</span>
                        </button>
                    </div>
                </div>
                <div className="sm:col-span-2 text-center sm:text-right pr-2">
                    <p className="text-[10px] font-black uppercase text-slate-500 tracking-wider">Line</p>
                    <p className="text-base font-black text-indigo-400 font-mono leading-none mt-0.5">{prop.line}</p>
                </div>
                <div className={`sm:col-span-5 grid gap-2 ${isOneSided ? 'grid-cols-1' : 'grid-cols-2'}`}>
                    <Button 
                        variant="outline"
                        onClick={() => handlePick('over')}
                        className={`flex justify-between items-center px-3 py-2 h-9 rounded-lg border font-bold text-xs transition-all ${
                            activeSelection === 'over' 
                            ? 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-500 shadow-lg shadow-indigo-500/10' 
                            : 'bg-slate-900/80 hover:bg-slate-900 text-slate-300 border-slate-800/80 hover:border-slate-700'
                        }`}
                    >
                        <span className="uppercase tracking-wide font-black">{isOneSided ? 'Yes / Anytime' : 'Over'}</span>
                        <span className="font-mono text-xs">{formatOdds(prop.overOdds)}</span>
                    </Button>
                    {!isOneSided && prop.underOdds !== null && (
                        <Button
                            variant="outline"
                            onClick={() => handlePick('under')}
                            className={`flex justify-between items-center px-3 py-2 h-9 rounded-lg border font-bold text-xs transition-all ${
                                activeSelection === 'under' 
                                ? 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-500 shadow-lg shadow-indigo-500/10' 
                                : 'bg-slate-900/80 hover:bg-slate-900 text-slate-300 border-slate-800/80 hover:border-slate-700'
                            }`}
                        >
                            <span className="uppercase tracking-wide font-black">Under</span>
                            <span className="font-mono text-xs">{formatOdds(prop.underOdds)}</span>
                        </Button>
                    )}
                </div>
            </div>
            {showTrend && (
                <InlinePlayerTrendChart
                    playerName={prop.playerName}
                    matchup={game.matchup}
                    sport={game.sport}
                    marketKey={marketKey}
                    line={prop.line}
                />
            )}
        </div>
    );
};

const MarketAccordion = ({ market, game }: { market: UIMarket, game: UIGame }) => {
    return (
        <AccordionItem value={market.marketKey} className="border border-slate-800/60 bg-slate-900/10 rounded-xl overflow-hidden mb-3">
            <AccordionTrigger className="text-sm font-bold hover:no-underline rounded-xl px-5 py-3.5 bg-slate-900/40 hover:bg-slate-900/80 transition-all flex items-center justify-between">
                <div className="flex items-center gap-3">
                    <span className="text-base">{getMarketIcon(market.marketKey)}</span>
                    <span className="text-slate-200 font-bold tracking-tight">{market.marketName}</span>
                </div>
                <Badge variant="secondary" className="bg-slate-800 text-slate-400 border border-slate-700/50 text-[10px] uppercase font-bold tracking-wider rounded-md px-2 py-0.5">
                    {market.props.length} {market.props.length === 1 ? 'Player' : 'Players'}
                </Badge>
            </AccordionTrigger>
            <AccordionContent className="p-4 space-y-2 bg-slate-950/20 border-t border-slate-900">
                {market.props.map(prop => (
                    <PlayerPropRow key={prop.propId} prop={prop} game={game} marketKey={market.marketKey} marketName={market.marketName} />
                ))}
            </AccordionContent>
        </AccordionItem>
    );
};

const GameAccordion = ({ game }: { game: UIGame }) => {
    const formattedDate = new Date(game.gameTime).toLocaleString([], { 
        month: 'short', 
        day: 'numeric', 
        hour: '2-digit', 
        minute: '2-digit',
        hour12: true
    });

    return (
        <AccordionItem value={game.gameId} className="border border-slate-800/80 bg-slate-900/20 backdrop-blur-md rounded-2xl overflow-hidden mb-4 shadow-xl hover:border-slate-700/80 transition-all duration-300">
            <AccordionTrigger className="hover:no-underline px-6 py-5 bg-slate-900/50 hover:bg-slate-900/80 transition-all flex items-center justify-between gap-4">
                <div className="flex items-center gap-4 flex-wrap text-left">
                    <div className="space-y-1">
                        <h3 className="text-lg font-black tracking-tight text-white uppercase italic">{game.matchup}</h3>
                        <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">{formattedDate}</p>
                    </div>
                    <SportBadge sport={game.sport} />
                </div>
                <div className="flex items-center gap-3 pr-2">
                    <Badge variant="outline" className="bg-indigo-500/10 text-indigo-400 border-indigo-500/20 font-bold uppercase tracking-wider text-[10px] px-2 py-0.5 rounded-md">
                        {game.markets.length} {game.markets.length === 1 ? 'Market' : 'Markets'}
                    </Badge>
                </div>
            </AccordionTrigger>
            <AccordionContent className="p-4 sm:p-6 border-t border-slate-800/60 bg-slate-950/40">
                {game.markets.length === 0 ? (
                    <p className="text-sm text-slate-500 text-center py-4">No active markets found for this game.</p>
                ) : (
                    <Accordion type="multiple" className="w-full">
                        {game.markets.map(market => (
                            <MarketAccordion key={market.marketKey} market={market} game={game} />
                        ))}
                    </Accordion>
                )}
            </AccordionContent>
        </AccordionItem>
    );
};

export default function PropHubPage() {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const { toast } = useToast();
    const firestore = useFirestore();

    const [selectedSport, setSelectedSport] = useState<'ALL' | ActivePropSport>('ALL');
    const [searchQuery, setSearchQuery] = useState('');

    const propsQuery = useMemoFirebase(() => {
        if (!firestore) return null;
        return query(collection(firestore, 'player_props'), orderBy('commenceTime'));
    }, [firestore]);

    const { data: playerProps, isLoading: isLoadingProps } = useCollection<PlayerProp>(propsQuery);

    const games = useMemo(() => {
        if (!playerProps) return [];
        
        const gamesMap = new Map<string, {
            gameId: string;
            matchup: string;
            gameTime: string;
            sport: ActivePropSport;
            markets: Map<string, UIMarket>;
        }>();

        playerProps.forEach(prop => {
            const rawSport = ((prop.sport as string) || 'NBA').toUpperCase();
            if (!ACTIVE_PROP_SPORTS.includes(rawSport as ActivePropSport)) return;
            const propSport = rawSport as ActivePropSport;
            if (!gamesMap.has(prop.gameId)) {
                gamesMap.set(prop.gameId, {
                    gameId: prop.gameId,
                    matchup: prop.matchup,
                    gameTime: prop.commenceTime,
                    sport: propSport,
                    markets: new Map()
                });
            }
            const game = gamesMap.get(prop.gameId)!;

            const marketKey = prop.marketKey || prop.market;
            const marketName = getMarketDisplayName(marketKey);

            if (!game.markets.has(marketKey)) {
                game.markets.set(marketKey, {
                    marketKey,
                    marketName,
                    props: []
                });
            }
            const market = game.markets.get(marketKey)!;

            const pId = prop.playerId || prop.playerName.replace(/\s+/g, '_');
            market.props.push({
                propId: prop.id,
                playerName: prop.playerName,
                playerId: pId,
                line: prop.line,
                overOdds: prop.overOdds,
                underOdds: prop.underOdds
            });
        });

        return Array.from(gamesMap.values()).map(game => {
            const marketsArray = Array.from(game.markets.values()).map(market => {
                const sortedProps = sortPropsByLikelihood(market.props, market.marketKey);
                return {
                    ...market,
                    props: sortedProps
                };
            });

            const marketPriority = [
                // NBA
                'player_points',
                'player_rebounds',
                'player_assists',
                'player_threes',
                // NFL
                'player_pass_yds',
                'player_rush_yds',
                'player_reception_yds',
                'player_receptions',
                'player_pass_tds',
                'player_anytime_td',
                // EPL
                'player_goal_scorer_anytime',
                'player_shots_on_target',
                'player_shots',
            ];
            
            const sortedMarkets = [...marketsArray].sort((a, b) => {
                const indexA = marketPriority.indexOf(a.marketKey);
                const indexB = marketPriority.indexOf(b.marketKey);
                if (indexA !== -1 && indexB !== -1) return indexA - indexB;
                if (indexA !== -1) return -1;
                if (indexB !== -1) return 1;
                return a.marketName.localeCompare(b.marketName);
            });

            return {
                ...game,
                markets: sortedMarkets
            };
        });

    }, [playerProps]);

    const filteredGames = useMemo(() => {
        let result = games;
        
        // Filter by sport
        if (selectedSport !== 'ALL') {
            result = result.filter(g => g.sport === selectedSport);
        }
        
        // Filter by search query (checks matchup, market name, and player names)
        if (searchQuery.trim() !== '') {
            const queryLower = searchQuery.toLowerCase();
            result = result
                .map(g => {
                    // If the game matchup name matches the query, we keep the game with all its markets
                    if (g.matchup.toLowerCase().includes(queryLower)) {
                        return g;
                    }

                    // Otherwise, we filter the markets within the game
                    const filteredMarkets = g.markets
                        .map(m => {
                            // If the market name matches the query, we keep the market with all its players
                            if (m.marketName.toLowerCase().includes(queryLower)) {
                                return m;
                            }

                            // Otherwise, we filter the players (props) inside the market
                            const filteredProps = m.props.filter(p => 
                                p.playerName.toLowerCase().includes(queryLower)
                            );

                            return {
                                ...m,
                                props: filteredProps
                            };
                        })
                        .filter(m => m.props.length > 0);

                    return {
                        ...g,
                        markets: filteredMarkets
                    };
                })
                .filter(g => g.markets.length > 0);
        }
        
        return result;
    }, [games, selectedSport, searchQuery]);

    const handleSyncProps = async () => {
        setLoading(true);
        setError(null);
        try {
            const sportsToSync = selectedSport === 'ALL' ? ACTIVE_PROP_SPORTS : [selectedSport];
            let totalSynced = 0;

            for (const s of sportsToSync) {
                toast({
                    title: `Syncing ${s} Player Props`,
                    description: `Fetching latest lines from the-odds-api...`
                });

                const response = await fetch(`/api/sync-player-props?sport=${s.toLowerCase()}`, { method: 'POST' });
                const result = await response.json();
                if (!response.ok) {
                    throw new Error(result.error || `Failed to sync ${s} props.`);
                }
                totalSynced += result.count || 0;
            }

            toast({
                title: 'Sync Complete',
                description: `Successfully synced a total of ${totalSynced} player props.`,
            });
        } catch (err: any) {
            setError(err.message || "Failed to fetch player props. The API might be unavailable.");
            toast({
                title: 'Sync Failed',
                description: err.message,
                variant: 'destructive'
            });
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="container mx-auto p-4 md:p-8 max-w-7xl space-y-8">
            <header className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-6 pb-6 border-b border-slate-800/80">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                    <Sparkles className="h-6 w-6 text-indigo-400" />
                    <h1 className="text-4xl font-black tracking-tighter text-white uppercase italic leading-none">
                        Player Prop Hub
                    </h1>
                </div>
                <p className="text-slate-400 text-sm font-medium">
                  Add high-value Player Props to your bet slip directly from top sportsbooks.
                </p>
              </div>
              <div className="flex items-center gap-3 w-full lg:w-auto">
                  <span className="text-xs text-slate-400 inline-flex items-center gap-1.5 bg-slate-900/80 px-4 py-2.5 rounded-xl border border-slate-800">
                      <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
                      Props Auto-Synced Daily
                  </span>
              </div>
            </header>

            {/* Filter and Search Bar */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-2 bg-slate-900/20 border border-slate-800/40 rounded-2xl backdrop-blur-md">
                <Tabs value={selectedSport} onValueChange={(v) => setSelectedSport(v as any)} className="w-full md:w-auto">
                    <TabsList className="bg-slate-950/80 p-1 border border-slate-900 rounded-xl w-full sm:w-auto">
                        <TabsTrigger 
                            value="ALL" 
                            className="text-xs uppercase font-black px-4 py-2 rounded-lg data-[state=active]:bg-indigo-600 data-[state=active]:text-white transition-all"
                        >
                            🌍 All Sports
                        </TabsTrigger>
                        <TabsTrigger 
                            value="NBA" 
                            className="text-xs uppercase font-black px-4 py-2 rounded-lg data-[state=active]:bg-indigo-600 data-[state=active]:text-white transition-all"
                        >
                            🏀 NBA
                        </TabsTrigger>
                        <TabsTrigger 
                            value="NFL" 
                            className="text-xs uppercase font-black px-4 py-2 rounded-lg data-[state=active]:bg-indigo-600 data-[state=active]:text-white transition-all"
                        >
                            🏈 NFL
                        </TabsTrigger>
                        <TabsTrigger 
                            value="EPL" 
                            className="text-xs uppercase font-black px-4 py-2 rounded-lg data-[state=active]:bg-indigo-600 data-[state=active]:text-white transition-all"
                        >
                            ⚽ EPL
                        </TabsTrigger>
                    </TabsList>
                </Tabs>

                <div className="relative w-full md:max-w-md">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
                    <Input
                        type="text"
                        placeholder="Search player, matchup, or market..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="pl-10 pr-4 py-5 bg-slate-950/50 border-slate-800 hover:border-slate-700 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 rounded-xl text-slate-200 placeholder-slate-500 font-medium text-sm transition-all"
                    />
                </div>
            </div>

            {/* Loading Skeleton */}
            {isLoadingProps && (
                 <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {[1, 2, 3, 4].map(n => (
                        <Card key={n} className="border-slate-800 bg-slate-900/10 rounded-2xl overflow-hidden p-6 space-y-4">
                            <div className="flex justify-between items-center">
                                <Skeleton className="h-6 w-48 bg-slate-800" />
                                <Skeleton className="h-5 w-16 bg-slate-800" />
                            </div>
                            <div className="space-y-2 pt-2">
                                <Skeleton className="h-10 w-full bg-slate-800" />
                                <Skeleton className="h-10 w-full bg-slate-800" />
                            </div>
                        </Card>
                    ))}
                </div>
            )}
            
            {/* Error Message */}
            {error && !loading && (
                 <Card className="bg-red-500/10 border border-red-500/20 p-5 rounded-2xl flex items-start gap-4">
                    <AlertCircle className="h-5 w-5 text-red-400 mt-0.5 flex-shrink-0" />
                    <div className="space-y-1">
                        <h4 className="font-bold text-red-400">Sync Error</h4>
                        <p className="text-sm text-red-200/70">{error}</p>
                    </div>
                </Card>
            )}
            
            {/* No Active Props State */}
            {!isLoadingProps && !loading && filteredGames.length === 0 && (
                <Card className="border-slate-800/80 bg-slate-950/20 backdrop-blur-md rounded-2xl shadow-xl">
                    <CardContent className="p-12 text-center flex flex-col items-center justify-center gap-4">
                        <div className="w-16 h-16 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center text-slate-500 text-2xl">
                            🔎
                        </div>
                        <div className="space-y-1">
                            <h3 className="text-lg font-bold text-slate-300">No Player Props Available</h3>
                            <p className="text-sm text-slate-500 max-w-sm">
                                {searchQuery 
                                    ? "No matches found for your search query. Try typing another player, team, or prop market." 
                                    : "No player props are currently loaded for upcoming NBA, NFL, or EPL games. Open a game on the Dashboard or click Sync to load props."}
                            </p>
                        </div>
                    </CardContent>
                </Card>
            )}

            {/* Games and Props Accordions */}
            {!isLoadingProps && !loading && filteredGames.length > 0 && (
                <Accordion type="multiple" className="w-full space-y-4">
                    {filteredGames.map(game => (
                        <GameAccordion key={game.gameId} game={game} />
                    ))}
                </Accordion>
            )}
        </div>
    );
}
