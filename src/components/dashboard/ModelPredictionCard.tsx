'use client';

import { useEffect, useState } from 'react';
import { Game } from '@/lib/types';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Loader2, ChevronRight, Lock, CheckCircle2, AlertCircle } from 'lucide-react';
import { GameDetailSheet } from '@/components/dashboard/GameDetailSheet';
import { useProAccess } from '@/hooks/use-pro-access';

interface PredictionData {
    matchup: string;
    prediction: {
        projectedSpread: number;
        marketSpread: number;
        zScore: number;
        betSignal: string;
        recommendedSide: string | null;
        confidence: string;
    };
    components: {
        home: { baseRating: number; injuryPenalty: number; finalTPR: number };
        away: { baseRating: number; injuryPenalty: number; finalTPR: number };
        hca: { total: number; breakdown: any };
    };
    injuries: {
        home: Array<{ name: string; status: string; impact: string }>;
        away: Array<{ name: string; status: string; impact: string }>;
    };
    trace?: any;
}

export function ModelPredictionCard({
    game,
    compact = false,
    preloadedData,
    rank,
    isLocked,
}: {
    game: Game;
    compact?: boolean;
    preloadedData?: any;
    rank?: number;
    isLocked?: boolean;
}) {
    const { isPro, isLoading: isProLoading, user } = useProAccess();
    const [data, setData] = useState<PredictionData | null>(preloadedData || null);
    const [loading, setLoading] = useState(!preloadedData);
    const [error, setError] = useState<string | null>(null);
    const [showDetail, setShowDetail] = useState(false);

    useEffect(() => {
        if (preloadedData) {
            setData(preloadedData);
            setLoading(false);
            return;
        }
        if (isProLoading) return;
        if (!isPro || !user) {
            setData(null);
            setLoading(false);
            return;
        }

        async function fetchModelData() {
            setLoading(true);
            try {
                let spreadPoints: number | string = 'null';
                const hasValidSpread = game.odds?.spread !== undefined && typeof game.odds?.spread?.points === 'number';

                if (hasValidSpread) {
                    spreadPoints = game.odds?.spread?.points as number;
                    if (Math.abs(spreadPoints) > 50) spreadPoints = 'null';
                }

                const token = await user!.getIdToken().catch(() => null);
                const response = await fetch(
                    `/api/predict-game?home=${encodeURIComponent(game.homeTeam.name)}&away=${encodeURIComponent(game.awayTeam.name)}&marketSpread=${spreadPoints}`,
                    { headers: token ? { Authorization: `Bearer ${token}` } : {} }
                );
                const result = await response.json();

                if (!response.ok) throw new Error(result.error || 'Failed to calculate');

                setData(result);
            } catch (e: any) {
                console.error(e);
                setError(e.message);
            } finally {
                setLoading(false);
            }
        }

        if (game) {
            fetchModelData();
        }
    }, [game, preloadedData, isPro, isProLoading, user]);

    if (loading) {
        return (
            <Card className="bg-slate-900/80 border-slate-800/80 h-56 flex flex-col items-center justify-center rounded-xl animate-pulse">
                <Loader2 className="h-6 w-6 animate-spin text-indigo-400 mb-2" />
                <span className="text-xs text-slate-500 font-medium">Computing ratings & line value...</span>
            </Card>
        );
    }

    if (error || !data || !data.prediction) {
        return (
            <Card className="bg-red-950/20 border-red-900/40 p-4 flex items-center justify-center rounded-xl">
                <span className="text-red-400 text-xs font-medium">Unavailable: {error || "Invalid Data"}</span>
            </Card>
        );
    }

    const { prediction, injuries = { home: [], away: [] } } = data;
    const isHomePick = prediction.recommendedSide === game.homeTeam.name;
    const isAwayPick = prediction.recommendedSide === game.awayTeam.name;
    const hasPick = Boolean(prediction.recommendedSide && (isHomePick || isAwayPick));
    const pickSide = prediction.recommendedSide || "No Play";
    const pickLogo = isHomePick ? game.homeTeam.logo : (isAwayPick ? game.awayTeam.logo : null);

    const marketSpread = prediction.marketSpread;
    const projectedSpread = prediction.projectedSpread;
    const hasMarketSpread = marketSpread !== null && marketSpread !== undefined && !isNaN(marketSpread);

    // Pick spread display: format 'EVEN' instead of 'PK'
    let pickSpreadDisplay = 'No Line';
    if (hasMarketSpread) {
        const spreadOnPick = isHomePick ? marketSpread : -marketSpread;
        if (spreadOnPick === 0) {
            pickSpreadDisplay = 'EVEN';
        } else if (spreadOnPick > 0) {
            pickSpreadDisplay = `+${spreadOnPick}`;
        } else {
            pickSpreadDisplay = `${spreadOnPick}`;
        }
    }

    const projOnPick = isHomePick ? projectedSpread : -projectedSpread;
    const projDisplay = projOnPick === 0 ? 'EVEN' : projOnPick > 0 ? `+${projOnPick.toFixed(1)}` : projOnPick.toFixed(1);

    const pointsEdge = hasMarketSpread ? Math.abs(marketSpread - projectedSpread).toFixed(1) : null;

    // Visual theme per bet signal tier (flat dark UI, no neon glows)
    const isHigh = prediction.betSignal?.includes('ELITE') || prediction.betSignal?.includes('HIGH');
    const isMed = prediction.betSignal?.includes('STRONG') || prediction.betSignal?.includes('PLAYABLE') || prediction.betSignal?.includes('MED');
    const ratingLabel = isHigh ? 'High Edge' : isMed ? 'Med Edge' : 'No Play';

    const cardBorderGlow = 'border-slate-800/90 hover:border-slate-700';

    const heroGradient = isHigh
        ? 'from-emerald-950/25 via-[#0f121b] to-[#0f121b] border-emerald-500/25'
        : isMed
        ? 'from-indigo-950/25 via-[#0f121b] to-[#0f121b] border-indigo-500/25'
        : 'from-[#0b0e17] to-[#0b0e17] border-slate-800/70';

    const realInjuriesHome = (injuries.home || []).filter(
        i => i.status?.toLowerCase() !== 'healthy' && i.impact?.toLowerCase() !== 'starting qb'
    );
    const realInjuriesAway = (injuries.away || []).filter(
        i => i.status?.toLowerCase() !== 'healthy' && i.impact?.toLowerCase() !== 'starting qb'
    );
    const totalInjuries = realInjuriesHome.length + realInjuriesAway.length;

    return (
        <>
            <Card className={`overflow-hidden rounded-xl bg-slate-900/95 transition-all duration-200 border ${cardBorderGlow} flex flex-col justify-between ${compact ? '' : 'h-full'}`}>
                {/* Header */}
                <div className="bg-slate-950/80 px-3.5 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                        {rank !== undefined && (
                            <span className="shrink-0 w-6 h-6 rounded-full bg-indigo-600/30 text-indigo-300 border border-indigo-500/40 text-[11px] font-black flex items-center justify-center">
                                #{rank}
                            </span>
                        )}
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200 truncate">
                            {game.awayTeam.logo && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={game.awayTeam.logo} alt="" className="w-4 h-4 object-contain shrink-0" />
                            )}
                            <span className="truncate">{game.awayTeam.name}</span>
                            <span className="text-slate-500 text-[10px] font-normal shrink-0">@</span>
                            {game.homeTeam.logo && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={game.homeTeam.logo} alt="" className="w-4 h-4 object-contain shrink-0" />
                            )}
                            <span className="truncate">{game.homeTeam.name}</span>
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                        {isLocked && (
                            <Badge variant="outline" className="bg-amber-500/15 text-amber-300 border-amber-500/30 text-[10px] font-bold py-0 px-1.5 flex items-center gap-1">
                                <Lock className="w-2.5 h-2.5" />
                                Locked
                            </Badge>
                        )}
                        {isHigh || isMed ? (
                            <Badge
                                variant="outline"
                                className={`text-[10px] font-semibold py-0 px-2 ${
                                    isHigh
                                        ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
                                        : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/25'
                                }`}
                            >
                                {ratingLabel}
                            </Badge>
                        ) : (
                            <Badge variant="outline" className="bg-slate-800/70 text-slate-400 border-slate-700/70 text-[10px] py-0 px-2 font-medium">
                                No Play
                            </Badge>
                        )}
                    </div>
                </div>

                <CardContent className="p-3.5 space-y-3 flex-1 flex flex-col justify-between">
                    {/* Pick Hero Box */}
                    <div className={`p-3 rounded-lg border bg-gradient-to-r ${heroGradient} relative overflow-hidden`}>
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2.5 min-w-0">
                                {pickLogo ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img src={pickLogo} alt="" className="w-9 h-9 object-contain drop-shadow-md shrink-0" />
                                ) : (
                                    <div className="w-9 h-9 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0">
                                        <AlertCircle className="w-5 h-5 text-slate-500" />
                                    </div>
                                )}
                                <div className="min-w-0">
                                    <div className="text-[10px] uppercase font-bold tracking-wider text-slate-400">
                                        {hasPick ? 'Model Recommendation' : 'Market Signal'}
                                    </div>
                                    <div className="text-base font-extrabold text-white truncate flex items-center gap-1.5">
                                        <span>{pickSide}</span>
                                        {hasPick && hasMarketSpread && (
                                            <span className="text-indigo-300 font-mono text-sm bg-indigo-950/60 border border-indigo-500/30 px-1.5 py-0.2 rounded font-bold">
                                                {pickSpreadDisplay}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            </div>

                            <div className="text-right shrink-0">
                                <div className="text-[9px] uppercase font-bold tracking-wider text-slate-400">Z-Score</div>
                                <div className="text-lg font-black text-white font-mono">
                                    {hasMarketSpread && !isNaN(prediction.zScore) ? (
                                        <span className={prediction.zScore > 0 ? 'text-emerald-400' : 'text-slate-300'}>
                                            {prediction.zScore > 0 ? `+${prediction.zScore.toFixed(2)}` : prediction.zScore.toFixed(2)}
                                        </span>
                                    ) : (
                                        '-.--'
                                    )}
                                </div>
                                {pointsEdge && (
                                    <div className="text-[10px] text-slate-400 font-semibold">
                                        +{pointsEdge} pts edge
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Vegas vs Model Comparison */}
                    <div className="grid grid-cols-2 gap-2 text-xs">
                        <div className="bg-slate-950/50 rounded-lg p-2 border border-slate-800/80">
                            <div className="text-[10px] text-slate-500 uppercase font-bold mb-0.5">Vegas Line</div>
                            <div className="font-mono font-bold text-slate-200 flex items-center justify-between text-xs">
                                <span className="truncate text-slate-400 font-sans text-[11px]">
                                    {hasPick ? pickSide : game.homeTeam.name}
                                </span>
                                <span>{hasMarketSpread ? pickSpreadDisplay : 'No Line'}</span>
                            </div>
                        </div>
                        <div className="bg-indigo-950/20 rounded-lg p-2 border border-indigo-500/25">
                            <div className="text-[10px] text-indigo-400 uppercase font-bold mb-0.5">Model Proj</div>
                            <div className="font-mono font-bold text-indigo-200 flex items-center justify-between text-xs">
                                <span className="truncate text-indigo-300/80 font-sans text-[11px]">
                                    {hasPick ? pickSide : game.homeTeam.name}
                                </span>
                                <span>{projDisplay}</span>
                            </div>
                        </div>
                    </div>

                    {/* Injuries Section (Compact) */}
                    <div>
                        {totalInjuries === 0 ? (
                            <div className="flex items-center gap-1.5 text-[11px] text-emerald-400/90 font-medium bg-emerald-950/20 border border-emerald-900/30 px-2.5 py-1.5 rounded-md">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                <span>Rosters healthy — no key injuries</span>
                            </div>
                        ) : (
                            <div className="bg-slate-950/40 rounded-lg p-2 border border-slate-800/60 space-y-1.5">
                                <div className="text-[10px] text-slate-400 font-bold uppercase tracking-wider flex items-center justify-between">
                                    <span>Injuries ({totalInjuries})</span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {[
                                        ...realInjuriesAway.map(inj => ({ ...inj, team: game.awayTeam.name })),
                                        ...realInjuriesHome.map(inj => ({ ...inj, team: game.homeTeam.name }))
                                    ].slice(0, 3).map((inj, idx) => (
                                        <span
                                            key={idx}
                                            className="text-[10px] px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300 font-medium flex items-center gap-1"
                                        >
                                            <span className="text-slate-500">{inj.team.slice(0, 3).toUpperCase()}:</span>
                                            <span className="truncate max-w-[85px]">{inj.name}</span>
                                            <span className="text-red-400 font-mono text-[9px] font-bold">{inj.impact}</span>
                                        </span>
                                    ))}
                                    {totalInjuries > 3 && (
                                        <span className="text-[10px] text-slate-500 self-center">
                                            +{totalInjuries - 3} more
                                        </span>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Computation Detail Button */}
                    {data.trace && (
                        <button
                            onClick={() => setShowDetail(true)}
                            className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg border border-slate-800 bg-slate-950/50 text-slate-300 hover:text-white hover:bg-slate-800 hover:border-slate-700 text-xs font-semibold transition-all group"
                        >
                            <span>Model Math & Breakdown</span>
                            <ChevronRight className="h-3.5 w-3.5 text-slate-500 group-hover:text-indigo-400 group-hover:translate-x-0.5 transition-all" />
                        </button>
                    )}
                </CardContent>
            </Card>

            {/* Computation Detail Sheet */}
            {data.trace && (
                <GameDetailSheet
                    open={showDetail}
                    onOpenChange={setShowDetail}
                    matchup={data.matchup || `${game.awayTeam.name} @ ${game.homeTeam.name}`}
                    trace={data.trace}
                    homeLogo={game.homeTeam.logo}
                    awayLogo={game.awayTeam.logo}
                />
            )}
        </>
    );
}
