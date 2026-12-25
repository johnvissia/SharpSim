'use client';
import React from 'react';
import type { Game, Team } from '@/lib/types';
import { Card } from '@/components/ui/card';
import { Ticket, Lock } from 'lucide-react';
import { useBetSlip, type BetSlipPick } from '@/context/BetSlipContext';
import { useOddsFormat } from '@/context/OddsFormatContext';
import { useProAccess } from '@/hooks/use-pro-access';
import { sportIconMap } from '@/lib/team-logos';
import Image from 'next/image';

const OddsButton = ({
  onClick,
  children,
  disabled = false,
  isSelected = false,
  isModelPick = false,
}: {
  onClick: (e: React.MouseEvent) => void;
  children: React.ReactNode;
  disabled?: boolean;
  isSelected?: boolean;
  isModelPick?: boolean;
}) => {
  let stateClass =
    'bg-slate-900/70 border-slate-800 text-slate-200 hover:bg-slate-800/80 hover:border-slate-600';

  if (isSelected) {
    // Selected betslip pick: clean indigo border + subtle tinted fill (never solid yellow)
    stateClass = 'bg-indigo-600/20 border-indigo-500 text-white hover:bg-indigo-600/25';
  } else if (isModelPick) {
    // Model pick: crisp emerald border + subtle tinted fill
    stateClass = 'bg-emerald-500/10 border-emerald-500/60 text-emerald-300 hover:bg-emerald-500/15';
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`w-full h-11 rounded-md border flex flex-col items-center justify-center px-1.5 text-xs leading-tight transition-colors disabled:opacity-40 disabled:pointer-events-none ${stateClass}`}
    >
      {children}
    </button>
  );
};

const getAbbreviatedLeague = (game: Game): string => {
  const sport = (game.sport || '').toUpperCase();
  const ctx = (game.leagueContext || '').toLowerCase();

  if (sport === 'NHL' || ctx.includes('hockey')) return 'NHL';
  if (sport === 'NBA' || ctx.includes('basketball association')) return 'NBA';
  if (sport === 'NFL' || ctx.includes('football league')) return 'NFL';
  if (sport === 'MLB' || ctx.includes('baseball')) return 'MLB';
  if (sport === 'NCAAM' || ctx.includes('mens college') || ctx.includes('ncaa')) return 'NCAAM';
  if (sport === 'EPL' || ctx.includes('premier league') || ctx.includes('eng.1')) return 'EPL';
  if (sport === 'MLS' || ctx.includes('major league soccer') || ctx.includes('usa.1')) return 'MLS';
  if (sport === 'UCL' || ctx.includes('champions league') || ctx.includes('uefa')) return 'UCL';
  if (sport === 'WNBA') return 'WNBA';

  if (game.sport) return game.sport.toUpperCase();
  return (game.leagueContext || '').slice(0, 8).toUpperCase();
};

const getMascot = (fullName: string) => {
  if (!fullName) return '';
  if (fullName.includes('Red Sox')) return 'Red Sox';
  if (fullName.includes('White Sox')) return 'White Sox';
  if (fullName.includes('Blue Jays')) return 'Blue Jays';
  if (fullName.includes('Trail Blazers')) return 'Trail Blazers';
  if (fullName.includes('Golden Knights')) return 'Golden Knights';
  if (fullName.includes('Diamondbacks')) return 'D-Backs';
  if (fullName.includes('Demon Deacons')) return 'Demon Deacons';
  if (fullName.includes('Tar Heels')) return 'Tar Heels';
  if (fullName.includes('Blue Devils')) return 'Blue Devils';
  if (fullName.includes('Red Raiders')) return 'Red Raiders';
  if (fullName.includes('Horned Frogs')) return 'Horned Frogs';
  if (fullName.includes('Cornhuskers')) return 'Cornhuskers';

  const parts = fullName.trim().split(' ');
  return parts[parts.length - 1];
};

const getModelPick = (game: Game) => {
  if (game.sport === 'NHL' || getAbbreviatedLeague(game) === 'NHL') {
    return null;
  }

  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const homeNorm = norm(game.homeTeam.name);
  const awayNorm = norm(game.awayTeam.name);

  const homeSpread = typeof game.odds?.spread?.points === 'number' ? game.odds.spread.points : undefined;
  const awaySpread = homeSpread !== undefined ? -homeSpread : undefined;

  const formatPts = (pts?: number) => {
    if (pts === undefined) return '';
    if (pts === 0) return 'PK';
    return pts > 0 ? `+${pts}` : `${pts}`;
  };

  if (game.modelPrediction) {
    const recSide = game.modelPrediction.recommendedSide ? norm(game.modelPrediction.recommendedSide) : '';

    if (recSide) {
      if (recSide.includes(homeNorm) || homeNorm.includes(recSide)) {
        const mascot = getMascot(game.homeTeam.name);
        const spreadText = formatPts(homeSpread);
        return {
          teamName: game.homeTeam.name,
          mascot,
          spreadText,
          text: `${mascot} ${spreadText}`.trim(),
        };
      } else if (recSide.includes(awayNorm) || awayNorm.includes(recSide)) {
        const mascot = getMascot(game.awayTeam.name);
        const spreadText = formatPts(awaySpread);
        return {
          teamName: game.awayTeam.name,
          mascot,
          spreadText,
          text: `${mascot} ${spreadText}`.trim(),
        };
      }
    }

    if (game.modelPrediction.projectedSpread !== undefined && homeSpread !== undefined) {
      const edge = homeSpread - game.modelPrediction.projectedSpread;
      if (edge >= 0.3) {
        const mascot = getMascot(game.homeTeam.name);
        const spreadText = formatPts(homeSpread);
        return {
          teamName: game.homeTeam.name,
          mascot,
          spreadText,
          text: `${mascot} ${spreadText}`.trim(),
        };
      } else if (edge <= -0.3) {
        const mascot = getMascot(game.awayTeam.name);
        const spreadText = formatPts(awaySpread);
        return {
          teamName: game.awayTeam.name,
          mascot,
          spreadText,
          text: `${mascot} ${spreadText}`.trim(),
        };
      }
    }
  }

  return null;
};

const formatSpread = (pts?: number) => {
  if (pts === undefined || pts === null) return '-';
  if (pts === 0) return 'PK';
  return pts > 0 ? `+${pts}` : `${pts}`;
};

export function GameCard({
  game,
  onGameClick,
  hasActiveBet,
}: {
  game: Game;
  onGameClick: (game: Game) => void;
  hasActiveBet: boolean;
}) {
  const { picks, addPick } = useBetSlip();
  const { formatOdds } = useOddsFormat();

  const isLive = game.statusState === 'in';
  const isFinal = game.statusState === 'post';
  const canBet = game.statusState === 'pre';

  const isPickInSlip = (betType: BetSlipPick['betType'], pick: string) => {
    const marketId = `${game.id}-${betType}`;
    const pickId = `${marketId}-${pick.replace(/\s/g, '')}`;
    return picks.some(p => p.id === pickId);
  };

  const gameDate = new Date(game.startTime);
  const now = new Date();
  const isToday = now.toLocaleDateString('en-CA') === gameDate.toLocaleDateString('en-CA');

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

  const handleBetSelection = (
    e: React.MouseEvent,
    pick: string,
    odds: number,
    betType: 'moneyline' | 'spread' | 'total'
  ) => {
    e.stopPropagation();
    addPick({
      pick,
      odds,
      betType,
      game,
      marketId: `${game.id}-${betType}`,
    });
  };

  const { odds, liveScore } = game;
  const { isPro } = useProAccess();
  const homeSpreadPoints = odds?.spread?.points ?? 0;
  const awaySpreadPoints = -homeSpreadPoints;
  const modelPick = isPro ? getModelPick(game) : null;
  const showLockedModelBadge = !isPro && game.sport !== 'NHL';

  const TeamRow = ({
    team,
    score,
    mlOdds,
    spreadPoints,
    spreadOdds,
    totalType,
    totalPoints,
    totalOdds,
  }: {
    team: Team;
    score?: number;
    mlOdds?: number;
    spreadPoints?: number;
    spreadOdds?: number;
    totalType?: 'Over' | 'Under';
    totalPoints?: number;
    totalOdds?: number;
  }) => {
    const FallbackIcon = sportIconMap[game.sport] || sportIconMap.Default;
    const showScore = isLive || isFinal;
    const isSpreadModelPick = Boolean(canBet && modelPick && modelPick.teamName === team.name);

    const spreadPickStr = `${team.name} ${formatSpread(spreadPoints)}`;
    const totalPickStr = `${totalType} ${totalPoints}`;

    return (
      <div className="flex items-center gap-3 w-full">
        {/* Team Identity */}
        <div className="flex-grow flex items-center gap-2.5 min-w-0">
          <div className={`${showScore ? 'w-6 h-6' : 'w-7 h-7'} flex-shrink-0 flex items-center justify-center`}>
            {team.logo ? (
              <Image
                src={team.logo}
                alt={team.name}
                width={showScore ? 24 : 28}
                height={showScore ? 24 : 28}
                className={`${showScore ? 'w-6 h-6' : 'w-7 h-7'} object-contain`}
              />
            ) : (
              <FallbackIcon className={`${showScore ? 'w-4 h-4' : 'w-5 h-5'} text-slate-500`} />
            )}
          </div>
          <div className="flex flex-col min-w-0 flex-shrink">
            <div className="flex items-baseline gap-1.5 min-w-0">
              <span className={`${showScore ? 'text-xs' : 'text-sm'} font-medium text-slate-100 truncate leading-tight`}>
                {team.name}
              </span>
              {team.record && (
                <span className="shrink-0 text-[11px] font-medium text-slate-500 tabular-nums">
                  {team.record}
                </span>
              )}
            </div>
            {game.sport === 'MLB' && canBet && team.startingPitcher && (
              <span className="text-[11px] text-slate-500 truncate">
                {team.startingPitcher.name} ({team.startingPitcher.era} ERA)
              </span>
            )}
          </div>
          {showScore && typeof score === 'number' && (
            <span className="ml-auto text-lg font-semibold text-white tabular-nums pl-2">
              {score}
            </span>
          )}
        </div>

        {/* Odds Columns */}
        {canBet && odds ? (
          <div className="flex gap-2 flex-shrink-0">
            {/* Moneyline */}
            <div className="w-[68px]">
              <OddsButton
                onClick={(e) => handleBetSelection(e, team.name, mlOdds!, 'moneyline')}
                isSelected={isPickInSlip('moneyline', team.name)}
                disabled={mlOdds === undefined || mlOdds === 0}
              >
                <span className="font-mono font-semibold tabular-nums">
                  {formatOdds(mlOdds)}
                </span>
              </OddsButton>
            </div>

            {/* Spread */}
            <div className="w-[78px]">
              <OddsButton
                onClick={(e) => handleBetSelection(e, spreadPickStr, spreadOdds!, 'spread')}
                isSelected={isPickInSlip('spread', spreadPickStr)}
                isModelPick={isSpreadModelPick}
                disabled={spreadOdds === undefined || spreadOdds === 0}
              >
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    isSpreadModelPick && !isPickInSlip('spread', spreadPickStr) ? 'text-emerald-300' : ''
                  }`}
                >
                  {formatSpread(spreadPoints)}
                </span>
                <span className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">
                  {formatOdds(spreadOdds)}
                </span>
              </OddsButton>
            </div>

            {/* Total */}
            <div className="w-[78px]">
              <OddsButton
                onClick={(e) => handleBetSelection(e, totalPickStr, totalOdds!, 'total')}
                isSelected={isPickInSlip('total', totalPickStr)}
                disabled={totalOdds === undefined || totalOdds === 0}
              >
                <span className="font-mono font-semibold tabular-nums">
                  {totalType === 'Over' ? 'O' : 'U'} {totalPoints}
                </span>
                <span className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">
                  {formatOdds(totalOdds)}
                </span>
              </OddsButton>
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <Card
      className={`group relative transition-colors cursor-pointer overflow-hidden rounded-xl border border-slate-800/90 bg-slate-900/40 hover:bg-slate-900/70 hover:border-slate-700 flex flex-col ${
        isLive || isFinal ? 'min-h-[104px]' : 'min-h-[144px]'
      }`}
      onClick={() => onGameClick(game)}
    >
      {/* Minimal Card Header: Start Time + Quiet Model Pick Tag */}
      <div className="px-3.5 py-2 flex justify-between items-center gap-2 border-b border-slate-800/60">
        <div className="flex items-center gap-2 min-w-0">
          {isLive && <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse shrink-0" />}
          <span
            className={`text-[11px] font-medium tabular-nums truncate ${
              isLive ? 'text-rose-400' : 'text-slate-400'
            }`}
          >
            {gameTimeOrStatus}
          </span>
          {hasActiveBet && (
            <Ticket className="h-3 w-3 text-indigo-400 shrink-0" />
          )}
        </div>

        {canBet && modelPick && (
          <span className="text-[11px] font-medium text-emerald-400/90 truncate shrink-0 tabular-nums">
            Model Pick <span className="text-slate-600 mx-0.5">•</span> {modelPick.text}
          </span>
        )}
        {canBet && showLockedModelBadge && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-300/90 truncate shrink-0">
            <Lock className="h-3 w-3 shrink-0" />
            <span>Model Pick</span>
            <span className="rounded bg-indigo-500/20 border border-indigo-500/30 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-indigo-200">
              Pro
            </span>
          </span>
        )}
      </div>

      {/* Body */}
      <div className="px-3.5 py-3 flex flex-col gap-2">
        {canBet && odds && (
          <div className="flex w-full justify-end pb-1">
            <div className="flex gap-2 text-[10px] font-medium text-slate-500 uppercase tracking-wider">
              <span className="w-[68px] text-center">ML</span>
              <span className="w-[78px] text-center">Spread</span>
              <span className="w-[78px] text-center">Total</span>
            </div>
          </div>
        )}

        <div className="space-y-2">
          <TeamRow
            team={game.awayTeam}
            score={liveScore?.away}
            mlOdds={odds?.moneyline?.away}
            spreadPoints={awaySpreadPoints}
            spreadOdds={odds?.spread?.away}
            totalType="Over"
            totalPoints={odds?.total?.points}
            totalOdds={odds?.total?.over}
          />
          <TeamRow
            team={game.homeTeam}
            score={liveScore?.home}
            mlOdds={odds?.moneyline?.home}
            spreadPoints={homeSpreadPoints}
            spreadOdds={odds?.spread?.home}
            totalType="Under"
            totalPoints={odds?.total?.points}
            totalOdds={odds?.total?.under}
          />
        </div>
      </div>
    </Card>
  );
}
