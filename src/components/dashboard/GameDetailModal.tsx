'use client';

import { useState, useEffect } from 'react';
import type { Game, UserProfile, Team } from '@/lib/types';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Heart, Loader2 } from 'lucide-react';
import Image from 'next/image';
import { sportIconMap } from '@/lib/team-logos';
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

function TeamLastFiveColumn({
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
  const hasLine = typeof totalLine === 'number' && totalLine > 0;
  const overCount = hasLine ? combinedTotals.filter(t => t > totalLine!).length : 0;

  return (
    <div className="space-y-3 min-w-0">
      {/* Team Name + L5 Record + Form Strip */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {team.logo ? (
            <Image src={team.logo} alt={team.name} width={20} height={20} className="w-5 h-5 object-contain shrink-0" />
          ) : (
            <FallbackIcon className="w-4 h-4 text-slate-500 shrink-0" />
          )}
          <span className="text-sm font-medium text-slate-100 truncate">{team.name}</span>
        </div>

        {games.length > 0 && (
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {wins}-{losses}
            </span>
            <div className="flex items-center gap-1">
              {games.map(g => (
                <span
                  key={g.id}
                  className={cn(
                    'w-4 h-4 rounded text-[9px] font-bold flex items-center justify-center',
                    g.result === 'W'
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-rose-500/15 text-rose-400'
                  )}
                >
                  {g.result}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Over/Under vs Today's Line & Avg Total */}
      {games.length > 0 && (
        <div className="flex items-center justify-between gap-2 text-xs pb-1">
          {hasLine ? (
            <span className="text-slate-400 tabular-nums">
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
            <span className="text-slate-500">Last {games.length}</span>
          )}
          {avgTotal !== null && (
            <span className="text-slate-400 tabular-nums">
              Avg Total:{' '}
              <span className="font-mono font-semibold text-white">{avgTotal.toFixed(1)}</span>
            </span>
          )}
        </div>
      )}

      {/* Compact 5-Row Game Log (no nested boxes, 1px dividers) */}
      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>Loading L5...</span>
        </div>
      ) : games.length === 0 ? (
        <div className="py-5 text-xs text-slate-500">No recent games found.</div>
      ) : (
        <div className="divide-y divide-slate-800/70 border-t border-slate-800/70">
          {[...games].reverse().map(g => {
            const combined = g.teamScore + g.oppScore;
            const ouStatus = !hasLine ? null : combined > totalLine! ? 'O' : combined < totalLine! ? 'U' : 'P';

            return (
              <div
                key={g.id}
                className="flex items-center justify-between gap-2 py-2 text-xs"
              >
                <span className="text-slate-300 font-medium truncate min-w-[68px]">
                  {g.opponent}
                </span>

                <div className="flex items-center gap-2 shrink-0 tabular-nums">
                  <span
                    className={cn(
                      'text-[10px] font-semibold w-3 text-center',
                      g.result === 'W' ? 'text-emerald-400' : 'text-rose-400'
                    )}
                  >
                    {g.result}
                  </span>
                  <span className="font-mono text-slate-200 w-[56px] text-right">
                    {g.teamScore}-{g.oppScore}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 tabular-nums min-w-[54px] justify-end">
                  <span className="font-mono text-slate-400">{combined}</span>
                  {ouStatus && (
                    <span
                      className={cn(
                        'w-4 h-4 rounded text-[9px] font-bold flex items-center justify-center',
                        ouStatus === 'O'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : ouStatus === 'U'
                            ? 'bg-rose-500/15 text-rose-400'
                            : 'bg-slate-800 text-slate-400'
                      )}
                    >
                      {ouStatus}
                    </span>
                  )}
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

  const gameTimeOrStatus =
    isLive || isFinal
      ? game.statusDetail
      : isToday
        ? gameDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        : gameDate.toLocaleString([], {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          });

  const FallbackIcon = sportIconMap[game.sport] || sportIconMap.Default;
  const totalLine = game.odds?.total?.points;
  const isAwayFav = favoriteTeams.includes(game.awayTeam.name);
  const isHomeFav = favoriteTeams.includes(game.homeTeam.name);

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="w-full max-w-3xl max-h-[88vh] flex flex-col p-0 gap-0 bg-[#0f121b] border border-slate-800/90 text-slate-100 overflow-hidden">
        <DialogTitle className="sr-only">
          {game.awayTeam.name} @ {game.homeTeam.name}
        </DialogTitle>
        <DialogDescription className="sr-only">
          Game lines and last 5 games trends for this matchup.
        </DialogDescription>

        {/* Compact Horizontal Header Row */}
        <div className="px-5 pt-4 pb-3.5 pr-12 border-b border-slate-800/80 space-y-1">
          <div className="flex items-center flex-wrap gap-x-2 gap-y-1">
            <div className="flex items-center gap-2 min-w-0">
              {game.awayTeam.logo ? (
                <Image src={game.awayTeam.logo} alt={game.awayTeam.name} width={22} height={22} className="w-5 h-5 object-contain shrink-0" />
              ) : (
                <FallbackIcon className="w-4 h-4 text-slate-500 shrink-0" />
              )}
              <span className="text-base font-semibold text-white truncate">
                {game.awayTeam.name}
              </span>
              <button
                type="button"
                disabled={isUpdatingFavorite}
                onClick={() => handleToggleFavorite(game.awayTeam.name)}
                aria-label={isAwayFav ? `Remove ${game.awayTeam.name} from favorites` : `Favorite ${game.awayTeam.name}`}
                className="p-0.5 text-slate-600 hover:text-rose-400 transition-colors shrink-0"
              >
                <Heart className={cn('w-3.5 h-3.5', isAwayFav && 'text-rose-500 fill-rose-500')} />
              </button>
            </div>

            <span className="text-sm text-slate-500 font-normal">@</span>

            <div className="flex items-center gap-2 min-w-0">
              {game.homeTeam.logo ? (
                <Image src={game.homeTeam.logo} alt={game.homeTeam.name} width={22} height={22} className="w-5 h-5 object-contain shrink-0" />
              ) : (
                <FallbackIcon className="w-4 h-4 text-slate-500 shrink-0" />
              )}
              <span className="text-base font-semibold text-white truncate">
                {game.homeTeam.name}
              </span>
              <button
                type="button"
                disabled={isUpdatingFavorite}
                onClick={() => handleToggleFavorite(game.homeTeam.name)}
                aria-label={isHomeFav ? `Remove ${game.homeTeam.name} from favorites` : `Favorite ${game.homeTeam.name}`}
                className="p-0.5 text-slate-600 hover:text-rose-400 transition-colors shrink-0"
              >
                <Heart className={cn('w-3.5 h-3.5', isHomeFav && 'text-rose-500 fill-rose-500')} />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2.5 text-xs text-slate-400 tabular-nums">
            <span>{gameTimeOrStatus}</span>
            {(isLive || isFinal) && game.liveScore && (
              <>
                <span className="text-slate-700">•</span>
                <span className={cn('font-mono font-semibold', isLive ? 'text-rose-400' : 'text-slate-200')}>
                  {game.liveScore.away} - {game.liveScore.home}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Scrollable Content: Compact Game Lines + Last 5 & Line Trends */}
        <div className="overflow-y-auto px-5 py-4 space-y-5">
          <MainLinesView game={game} />

          <div className="border-t border-slate-800/80 pt-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Last 5 &amp; Line Trends
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              <TeamLastFiveColumn
                team={game.awayTeam}
                sport={game.sport}
                totalLine={totalLine}
              />
              <TeamLastFiveColumn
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
