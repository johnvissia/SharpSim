'use client';

import { useState, useEffect } from 'react';
import type { Game, UserProfile, Team } from '@/lib/types';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Heart, Loader2 } from 'lucide-react';
import Image from 'next/image';
import { sportIconMap } from '@/lib/team-logos';
import { nbaTeamNameToAbbreviation } from '@/lib/nba-data';
import { MainLinesView } from './MainLinesView';
import { useUser, useFirestore, useDoc, useMemoFirebase } from '@/firebase';
import { doc, updateDoc, arrayUnion, arrayRemove } from 'firebase/firestore';
import { cn } from '@/lib/utils';

interface GameDetailModalProps {
  game: Game | null;
  isOpen: boolean;
  onClose: () => void;
}

interface TrendGame {
  id: string;
  date: string;
  opponent: string;
  teamScore: number;
  oppScore: number;
  result: 'W' | 'L';
}

const TEAM_TRENDS_CACHE = new Map<string, TrendGame[]>();

function getShortTeamCode(name: string): string {
  if (!name) return '';
  if (nbaTeamNameToAbbreviation[name]) return nbaTeamNameToAbbreviation[name];
  if (name === 'LA Clippers') return 'LAC';
  const words = name.trim().split(/\s+/);
  const last = words[words.length - 1] || name;
  return last.length <= 4 ? last.toUpperCase() : last.slice(0, 3).toUpperCase();
}

function normTeam(s: string): string {
  return (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function formatSpreadLabel(pts: number): string {
  if (pts === 0) return 'PK';
  return pts > 0 ? `+${pts}` : `${pts}`;
}

function americanToImpliedProb(odds?: number): number | null {
  if (!odds || !Number.isFinite(odds)) return null;
  if (odds < 0) return Math.abs(odds) / (Math.abs(odds) + 100);
  return 100 / (odds + 100);
}

function ModelProjectionStrip({ game }: { game: Game }) {
  const pred = game.modelPrediction;
  if (!pred || game.sport === 'NHL') return null;

  const projSpread =
    typeof pred.projectedSpread === 'number' && Number.isFinite(pred.projectedSpread)
      ? pred.projectedSpread
      : undefined;
  const totalPts =
    typeof game.odds?.total?.points === 'number' && game.odds.total.points > 0
      ? game.odds.total.points
      : undefined;
  const marketSpread =
    typeof game.odds?.spread?.points === 'number' && Number.isFinite(game.odds.spread.points)
      ? game.odds.spread.points
      : undefined;

  if (projSpread === undefined && !pred.recommendedSide) return null;

  const awayCode = getShortTeamCode(game.awayTeam.name);
  const homeCode = getShortTeamCode(game.homeTeam.name);

  // Derive projected score directly from model spread + market total
  const projHomeScore =
    projSpread !== undefined && totalPts !== undefined ? (totalPts - projSpread) / 2 : null;
  const projAwayScore =
    projSpread !== undefined && totalPts !== undefined ? (totalPts + projSpread) / 2 : null;

  // Logistic spread-to-win-probability conversion (calibrated per sport margin scale)
  const scale = game.sport === 'NFL' ? 6.5 : game.sport === 'MLB' ? 1.8 : 6.0;
  const homeWinProb =
    projSpread !== undefined ? 1 / (1 + Math.exp(projSpread / scale)) : null;
  const favIsHome = homeWinProb !== null ? homeWinProb >= 0.5 : true;
  const favCode = favIsHome ? homeCode : awayCode;
  const favWinPct =
    homeWinProb !== null ? Math.round((favIsHome ? homeWinProb : 1 - homeWinProb) * 100) : null;

  // Determine recommended side label + edge
  let pickLabel = '';
  let pickIsHome = false;
  if (pred.recommendedSide) {
    const recN = normTeam(pred.recommendedSide);
    const homeN = normTeam(game.homeTeam.name);
    const awayN = normTeam(game.awayTeam.name);
    if (recN && (recN.includes(homeN) || homeN.includes(recN))) {
      pickIsHome = true;
      pickLabel =
        marketSpread !== undefined
          ? `${homeCode} ${formatSpreadLabel(marketSpread)}`
          : homeCode;
    } else if (recN && (recN.includes(awayN) || awayN.includes(recN))) {
      pickIsHome = false;
      pickLabel =
        marketSpread !== undefined
          ? `${awayCode} ${formatSpreadLabel(-marketSpread)}`
          : awayCode;
    }
  } else if (projSpread !== undefined && marketSpread !== undefined) {
    pickIsHome = projSpread < marketSpread;
    pickLabel = pickIsHome
      ? `${homeCode} ${formatSpreadLabel(marketSpread)}`
      : `${awayCode} ${formatSpreadLabel(-marketSpread)}`;
  }

  let edgeText = '';
  if (homeWinProb !== null && pickLabel) {
    const marketOdds = pickIsHome ? game.odds?.spread?.home : game.odds?.spread?.away;
    const marketProb = americanToImpliedProb(marketOdds) ?? 0.5238; // standard -110 fallback
    const modelSideProb = pickIsHome ? homeWinProb : 1 - homeWinProb;
    const diffPct = (modelSideProb - marketProb) * 100;
    if (Number.isFinite(diffPct) && diffPct > 0.1) {
      edgeText = `+${diffPct.toFixed(1)}% Edge`;
    } else if (projSpread !== undefined && marketSpread !== undefined) {
      const ptEdge = Math.abs(marketSpread - projSpread);
      if (ptEdge >= 0.2) edgeText = `${ptEdge.toFixed(1)} pt edge`;
    }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-white/10 bg-white/[0.03] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
        {projAwayScore !== null && projHomeScore !== null && (
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
              Projected
            </span>
            <span className="font-mono font-semibold text-slate-100 tabular-nums">
              {awayCode} {projAwayScore.toFixed(1)} – {projHomeScore.toFixed(1)} {homeCode}
            </span>
          </div>
        )}

        {favWinPct !== null && (
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
              Win Prob
            </span>
            <span className="font-mono font-semibold text-slate-100 tabular-nums">
              {favCode} {favWinPct}%
            </span>
          </div>
        )}
      </div>

      {pickLabel && (
        <span className="inline-flex w-fit items-center gap-1.5 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300 tabular-nums shrink-0">
          <span>Model Pick:</span>
          <span className="font-semibold text-emerald-200">{pickLabel}</span>
          {edgeText && <span className="text-emerald-400/90">({edgeText})</span>}
        </span>
      )}
    </div>
  );
}

function TeamLastFiveCard({
  team,
  sport,
  totalLine,
}: {
  team: Team;
  sport: string;
  totalLine?: number;
}) {
  const cacheKey = `${sport}:${team.id || team.name}`;
  const [games, setGames] = useState<TrendGame[]>(() => TEAM_TRENDS_CACHE.get(cacheKey) || []);
  const [loading, setLoading] = useState<boolean>(() => !TEAM_TRENDS_CACHE.has(cacheKey));

  useEffect(() => {
    if (TEAM_TRENDS_CACHE.has(cacheKey)) {
      setGames(TEAM_TRENDS_CACHE.get(cacheKey)!);
      setLoading(false);
      return;
    }

    let isMounted = true;
    setLoading(true);
    const params = new URLSearchParams({ sport });
    if (team.id && /^\d+$/.test(String(team.id))) {
      params.set('teamId', String(team.id));
    } else {
      params.set('teamName', team.name);
    }

    fetch(`/api/team-trends?${params.toString()}`)
      .then(res => res.json())
      .then(data => {
        if (isMounted && data.success && Array.isArray(data.games)) {
          const last5: TrendGame[] = data.games.slice(-5).map((g: any) => ({
            id: String(g.id || Math.random()),
            date: g.date || '',
            opponent: g.opponent || '',
            teamScore: Number(g.teamScore) || 0,
            oppScore: Number(g.oppScore) || 0,
            result: g.result === 'W' ? 'W' : 'L',
          }));
          TEAM_TRENDS_CACHE.set(cacheKey, last5);
          setGames(last5);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [cacheKey, sport, team.id, team.name]);

  const FallbackIcon = sportIconMap[sport] || sportIconMap.Default;

  const wins = games.filter(g => g.result === 'W').length;
  const losses = games.length - wins;
  const combinedTotals = games.map(g => g.teamScore + g.oppScore);
  const avgTotal =
    combinedTotals.length > 0
      ? combinedTotals.reduce((a, b) => a + b, 0) / combinedTotals.length
      : null;
  const avgPts =
    games.length > 0 ? games.reduce((a, b) => a + b.teamScore, 0) / games.length : null;
  const hasLine = typeof totalLine === 'number' && totalLine > 0;
  const overCount = hasLine ? combinedTotals.filter(t => t > totalLine!).length : 0;

  return (
    <div className="flex flex-col rounded-lg border border-white/10 bg-white/[0.02] p-4 min-w-0">
      {/* Card Header: Team Name + L5 Record + W/L Dots */}
      <div className="flex items-center justify-between gap-2 pb-2.5">
        <div className="flex items-center gap-2 min-w-0">
          {team.logo ? (
            <Image
              src={team.logo}
              alt={team.name}
              width={20}
              height={20}
              className="h-5 w-5 object-contain shrink-0"
            />
          ) : (
            <FallbackIcon className="h-4 w-4 text-slate-500 shrink-0" />
          )}
          <span className="truncate text-sm font-semibold text-slate-100">{team.name}</span>
          {games.length > 0 && (
            <span className="shrink-0 font-mono text-xs text-slate-400 tabular-nums">
              {wins}-{losses}
            </span>
          )}
        </div>

        {games.length > 0 && (
          <div className="flex items-center gap-1 shrink-0">
            {games.map(g => (
              <span
                key={g.id}
                className={cn(
                  'flex h-4 w-4 items-center justify-center rounded text-[9px] font-bold',
                  g.result === 'W'
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-rose-500/15 text-rose-400'
                )}
              >
                {g.result}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Summary Stats Bar */}
      {games.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-white/5 py-2 text-[11px] tabular-nums">
          {hasLine ? (
            <span className="text-slate-400">
              Over {totalLine}:{' '}
              <span
                className={cn(
                  'font-mono font-semibold',
                  overCount >= Math.ceil(games.length / 2) ? 'text-emerald-400' : 'text-rose-400'
                )}
              >
                {overCount}/{games.length}
              </span>
            </span>
          ) : (
            <span className="text-slate-500">Last {games.length} games</span>
          )}
          <div className="flex items-center gap-3">
            {avgPts !== null && (
              <span className="text-slate-400">
                Avg Pts:{' '}
                <span className="font-mono font-semibold text-slate-200">
                  {avgPts.toFixed(1)}
                </span>
              </span>
            )}
            {avgTotal !== null && (
              <span className="text-slate-400">
                Avg Total:{' '}
                <span className="font-mono font-semibold text-slate-100">
                  {avgTotal.toFixed(1)}
                </span>
              </span>
            )}
          </div>
        </div>
      )}

      {/* Aligned 5-Row Game Log */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Loading last 5...</span>
        </div>
      ) : games.length === 0 ? (
        <div className="py-5 text-xs text-slate-500">No recent games found.</div>
      ) : (
        <div className="divide-y divide-white/5 border-t border-white/10">
          {[...games].reverse().map(g => {
            const combined = g.teamScore + g.oppScore;
            const ouStatus = !hasLine
              ? null
              : combined > totalLine!
                ? 'O'
                : combined < totalLine!
                  ? 'U'
                  : 'P';

            return (
              <div
                key={g.id}
                className="grid grid-cols-[minmax(0,1fr)_18px_58px_36px_20px] items-center gap-2 py-1.5 text-xs tabular-nums"
              >
                <span className="truncate font-medium text-slate-300">{g.opponent}</span>

                <span
                  className={cn(
                    'text-center text-[10px] font-bold',
                    g.result === 'W' ? 'text-emerald-400' : 'text-rose-400'
                  )}
                >
                  {g.result}
                </span>

                <span className="text-right font-mono text-slate-200">
                  {g.teamScore}-{g.oppScore}
                </span>

                <span className="text-right font-mono text-slate-400">{combined}</span>

                <div className="flex justify-end">
                  {ouStatus ? (
                    <span
                      className={cn(
                        'flex h-4 w-4 items-center justify-center rounded text-[9px] font-bold',
                        ouStatus === 'O'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : ouStatus === 'U'
                            ? 'bg-rose-500/15 text-rose-400'
                            : 'bg-white/10 text-slate-400'
                      )}
                    >
                      {ouStatus}
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function GameDetailModal({ game, isOpen, onClose }: GameDetailModalProps) {
  const [isUpdatingFavorite, setIsUpdatingFavorite] = useState(false);
  const { user } = useUser();
  const firestore = useFirestore();

  const userProfileRef = useMemoFirebase(
    () => (user && firestore ? doc(firestore, 'users', user.uid) : null),
    [user, firestore]
  );
  const { data: userProfile } = useDoc<UserProfile>(userProfileRef);
  const favoriteTeams = userProfile?.favoriteTeams || [];

  const handleToggleFavorite = async (teamName: string) => {
    if (!userProfileRef) return;
    setIsUpdatingFavorite(true);
    const isCurrentlyFavorite = favoriteTeams.includes(teamName);
    try {
      await updateDoc(userProfileRef, {
        favoriteTeams: isCurrentlyFavorite ? arrayRemove(teamName) : arrayUnion(teamName),
      });
    } catch (error) {
      console.error('Failed to update favorites:', error);
    } finally {
      setIsUpdatingFavorite(false);
    }
  };

  if (!game) return null;

  const gameDate = new Date(game.startTime);
  const now = new Date();
  const isLive = game.statusState === 'in';
  const isFinal = game.statusState === 'post';
  const isToday =
    now.getFullYear() === gameDate.getFullYear() &&
    now.getMonth() === gameDate.getMonth() &&
    now.getDate() === gameDate.getDate();

  const shortDate = gameDate.toLocaleDateString([], { month: 'short', day: 'numeric' });
  const gameTimeOrStatus =
    isLive || isFinal
      ? game.statusDetail
      : isToday
        ? `Today, ${gameDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
        : `${shortDate}, ${gameDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;

  const FallbackIcon = sportIconMap[game.sport] || sportIconMap.Default;
  const totalLine = game.odds?.total?.points;
  const isAwayFav = favoriteTeams.includes(game.awayTeam.name);
  const isHomeFav = favoriteTeams.includes(game.homeTeam.name);

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="w-full max-w-3xl max-h-[85vh] flex flex-col p-0 gap-0 bg-[#0d111a] border border-white/10 text-slate-100 overflow-hidden"
      >
        <DialogTitle className="sr-only">
          {game.awayTeam.name} @ {game.homeTeam.name}
        </DialogTitle>
        <DialogDescription className="sr-only">
          Game lines, model projection, and last 5 games trends for this matchup.
        </DialogDescription>

        {/* Clean Single-Row Header */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-white/10 px-6 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              {game.awayTeam.logo ? (
                <Image
                  src={game.awayTeam.logo}
                  alt={game.awayTeam.name}
                  width={22}
                  height={22}
                  className="h-5 w-5 object-contain shrink-0"
                />
              ) : (
                <FallbackIcon className="h-4 w-4 text-slate-500 shrink-0" />
              )}
              <span className="truncate text-base font-semibold text-white">
                {game.awayTeam.name}
              </span>
              <button
                type="button"
                disabled={isUpdatingFavorite}
                onClick={() => handleToggleFavorite(game.awayTeam.name)}
                aria-label={
                  isAwayFav
                    ? `Remove ${game.awayTeam.name} from favorites`
                    : `Favorite ${game.awayTeam.name}`
                }
                className="shrink-0 rounded p-0.5 text-slate-600 transition-colors hover:text-rose-400 focus:outline-none focus-visible:ring-1 focus-visible:ring-white/30"
              >
                <Heart
                  className={cn('h-3.5 w-3.5', isAwayFav && 'fill-rose-500 text-rose-500')}
                />
              </button>
            </div>

            <span className="text-sm font-normal text-slate-500">@</span>

            <div className="flex items-center gap-2 min-w-0">
              {game.homeTeam.logo ? (
                <Image
                  src={game.homeTeam.logo}
                  alt={game.homeTeam.name}
                  width={22}
                  height={22}
                  className="h-5 w-5 object-contain shrink-0"
                />
              ) : (
                <FallbackIcon className="h-4 w-4 text-slate-500 shrink-0" />
              )}
              <span className="truncate text-base font-semibold text-white">
                {game.homeTeam.name}
              </span>
              <button
                type="button"
                disabled={isUpdatingFavorite}
                onClick={() => handleToggleFavorite(game.homeTeam.name)}
                aria-label={
                  isHomeFav
                    ? `Remove ${game.homeTeam.name} from favorites`
                    : `Favorite ${game.homeTeam.name}`
                }
                className="shrink-0 rounded p-0.5 text-slate-600 transition-colors hover:text-rose-400 focus:outline-none focus-visible:ring-1 focus-visible:ring-white/30"
              >
                <Heart
                  className={cn('h-3.5 w-3.5', isHomeFav && 'fill-rose-500 text-rose-500')}
                />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-400 tabular-nums shrink-0">
            <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-300">
              {game.sport}
            </span>
            <span>{gameTimeOrStatus}</span>
            {(isLive || isFinal) && game.liveScore && (
              <>
                <span className="text-slate-700">•</span>
                <span
                  className={cn(
                    'font-mono font-semibold',
                    isLive ? 'text-rose-400' : 'text-slate-200'
                  )}
                >
                  {game.liveScore.away} – {game.liveScore.home}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto p-6 space-y-5">
          <MainLinesView game={game} />

          <ModelProjectionStrip game={game} />

          <div className="space-y-3 border-t border-white/10 pt-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Last 5 &amp; Line Trends
            </h3>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <TeamLastFiveCard
                team={game.awayTeam}
                sport={game.sport}
                totalLine={totalLine}
              />
              <TeamLastFiveCard
                team={game.homeTeam}
                sport={game.sport}
                totalLine={totalLine}
              />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
