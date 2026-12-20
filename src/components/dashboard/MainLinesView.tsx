'use client';

import type { Game } from '@/lib/types';
import { useBetSlip } from '@/context/BetSlipContext';
import { useOddsFormat } from '@/context/OddsFormatContext';
import { sportIconMap } from '@/lib/team-logos';
import Image from 'next/image';

const OddsButton = ({
  onClick,
  children,
  disabled = false,
  isSelected = false,
}: {
  onClick: (e: React.MouseEvent) => void;
  children: React.ReactNode;
  disabled?: boolean;
  isSelected?: boolean;
}) => (
  <button
    type="button"
    onClick={(e) => {
      e.stopPropagation();
      onClick(e);
    }}
    disabled={disabled}
    className={`w-full h-11 rounded-md border flex flex-col items-center justify-center px-2 text-xs leading-tight transition-colors disabled:opacity-40 disabled:pointer-events-none ${
      isSelected
        ? 'bg-indigo-600/20 border-indigo-500 text-white'
        : 'bg-[#141824] border-slate-800 text-slate-200 hover:border-slate-600 hover:bg-slate-800/70'
    }`}
  >
    {children}
  </button>
);

const formatSpread = (pts?: number) => {
  if (pts === undefined || pts === null) return '-';
  if (pts === 0) return 'PK';
  return pts > 0 ? `+${pts}` : `${pts}`;
};

export function MainLinesView({ game }: { game: Game }) {
  const { addPick, picks } = useBetSlip();
  const { formatOdds } = useOddsFormat();
  const { odds, homeTeam, awayTeam, sport, statusState } = game;
  const canBet = statusState === 'pre';

  if (!odds) {
    return (
      <div className="text-center text-slate-500 text-xs py-6">
        Odds for this game are not available.
      </div>
    );
  }

  const handlePick = (
    pick: string,
    pickOdds: number,
    betType: 'moneyline' | 'spread' | 'total'
  ) => {
    addPick({
      game,
      pick,
      odds: pickOdds,
      betType,
      marketId: `${game.id}-${betType}`,
    });
  };

  const isPickInSlip = (betType: 'moneyline' | 'spread' | 'total', pick: string) => {
    const marketId = `${game.id}-${betType}`;
    const pickId = `${marketId}-${pick.replace(/\s/g, '')}`;
    return picks.some(p => p.id === pickId);
  };

  const homeSpreadPoints = odds.spread?.points ?? 0;
  const awaySpreadPoints = -homeSpreadPoints;
  const awaySpreadLabel = formatSpread(awaySpreadPoints);
  const homeSpreadLabel = formatSpread(homeSpreadPoints);
  const awaySpreadPick = `${awayTeam.name} ${awaySpreadLabel}`;
  const homeSpreadPick = `${homeTeam.name} ${homeSpreadLabel}`;

  const AwayIcon = sportIconMap[sport] || sportIconMap.Default;
  const HomeIcon = sportIconMap[sport] || sportIconMap.Default;
  const isSoccer = sport === 'EPL' || sport === 'UCL' || sport === 'MLS';

  return (
    <div className="space-y-1.5">
      {/* Column Headers */}
      <div className="grid grid-cols-12 items-center text-center text-[10px] text-slate-500 font-medium uppercase tracking-wider px-1 pb-1">
        <div className="col-span-5 text-left" />
        <div className="col-span-2 sm:col-span-2">Spread</div>
        <div className="col-span-3 sm:col-span-3">Total</div>
        <div className="col-span-2 sm:col-span-2">Moneyline</div>
      </div>

      {/* Away Team Row */}
      <div className="grid grid-cols-12 items-center gap-2 px-1 py-1">
        <div className="col-span-5 flex items-center gap-2.5 min-w-0">
          {awayTeam.logo ? (
            <Image src={awayTeam.logo} alt={awayTeam.name} width={22} height={22} className="h-5 w-5 object-contain shrink-0" />
          ) : (
            <AwayIcon className="w-4 h-4 text-slate-500 shrink-0" />
          )}
          <span className="text-sm font-medium text-slate-100 truncate">{awayTeam.name}</span>
        </div>
        <div className="col-span-2">
          {odds.spread && odds.spread.away !== undefined ? (
            <OddsButton
              onClick={() => handlePick(awaySpreadPick, odds.spread.away, 'spread')}
              disabled={!canBet}
              isSelected={isPickInSlip('spread', awaySpreadPick)}
            >
              <span className="font-mono font-semibold tabular-nums">{awaySpreadLabel}</span>
              <span className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">{formatOdds(odds.spread.away)}</span>
            </OddsButton>
          ) : (
            <div className="h-11 flex items-center justify-center text-xs text-slate-600">-</div>
          )}
        </div>
        <div className="col-span-3">
          {odds.total && odds.total.over !== undefined ? (
            <OddsButton
              onClick={() => handlePick(`Over ${odds.total.points}`, odds.total.over, 'total')}
              disabled={!canBet}
              isSelected={isPickInSlip('total', `Over ${odds.total.points}`)}
            >
              <span className="font-mono font-semibold tabular-nums">O {odds.total.points}</span>
              <span className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">{formatOdds(odds.total.over)}</span>
            </OddsButton>
          ) : (
            <div className="h-11 flex items-center justify-center text-xs text-slate-600">-</div>
          )}
        </div>
        <div className="col-span-2">
          {odds.moneyline && odds.moneyline.away !== undefined ? (
            <OddsButton
              onClick={() => handlePick(awayTeam.name, odds.moneyline.away, 'moneyline')}
              disabled={!canBet}
              isSelected={isPickInSlip('moneyline', awayTeam.name)}
            >
              <span className="font-mono font-semibold tabular-nums">{formatOdds(odds.moneyline.away)}</span>
            </OddsButton>
          ) : (
            <div className="h-11 flex items-center justify-center text-xs text-slate-600">-</div>
          )}
        </div>
      </div>

      {/* Draw Row for Soccer 3-Way Markets */}
      {isSoccer && odds.moneyline?.draw !== undefined ? (
        <div className="grid grid-cols-12 items-center gap-2 px-1 py-1">
          <div className="col-span-5 text-sm font-medium text-slate-400 pl-7">Draw</div>
          <div className="col-span-2 text-center text-xs text-slate-600">-</div>
          <div className="col-span-3 text-center text-xs text-slate-600">-</div>
          <div className="col-span-2">
            <OddsButton
              onClick={() => handlePick('Draw', odds.moneyline.draw!, 'moneyline')}
              disabled={!canBet}
              isSelected={isPickInSlip('moneyline', 'Draw')}
            >
              <span className="font-mono font-semibold tabular-nums">{formatOdds(odds.moneyline.draw)}</span>
            </OddsButton>
          </div>
        </div>
      ) : null}

      {/* Home Team Row */}
      <div className="grid grid-cols-12 items-center gap-2 px-1 py-1">
        <div className="col-span-5 flex items-center gap-2.5 min-w-0">
          {homeTeam.logo ? (
            <Image src={homeTeam.logo} alt={homeTeam.name} width={22} height={22} className="h-5 w-5 object-contain shrink-0" />
          ) : (
            <HomeIcon className="w-4 h-4 text-slate-500 shrink-0" />
          )}
          <span className="text-sm font-medium text-slate-100 truncate">{homeTeam.name}</span>
        </div>
        <div className="col-span-2">
          {odds.spread && odds.spread.home !== undefined ? (
            <OddsButton
              onClick={() => handlePick(homeSpreadPick, odds.spread.home, 'spread')}
              disabled={!canBet}
              isSelected={isPickInSlip('spread', homeSpreadPick)}
            >
              <span className="font-mono font-semibold tabular-nums">{homeSpreadLabel}</span>
              <span className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">{formatOdds(odds.spread.home)}</span>
            </OddsButton>
          ) : (
            <div className="h-11 flex items-center justify-center text-xs text-slate-600">-</div>
          )}
        </div>
        <div className="col-span-3">
          {odds.total && odds.total.under !== undefined ? (
            <OddsButton
              onClick={() => handlePick(`Under ${odds.total.points}`, odds.total.under, 'total')}
              disabled={!canBet}
              isSelected={isPickInSlip('total', `Under ${odds.total.points}`)}
            >
              <span className="font-mono font-semibold tabular-nums">U {odds.total.points}</span>
              <span className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">{formatOdds(odds.total.under)}</span>
            </OddsButton>
          ) : (
            <div className="h-11 flex items-center justify-center text-xs text-slate-600">-</div>
          )}
        </div>
        <div className="col-span-2">
          {odds.moneyline && odds.moneyline.home !== undefined ? (
            <OddsButton
              onClick={() => handlePick(homeTeam.name, odds.moneyline.home, 'moneyline')}
              disabled={!canBet}
              isSelected={isPickInSlip('moneyline', homeTeam.name)}
            >
              <span className="font-mono font-semibold tabular-nums">{formatOdds(odds.moneyline.home)}</span>
            </OddsButton>
          ) : (
            <div className="h-11 flex items-center justify-center text-xs text-slate-600">-</div>
          )}
        </div>
      </div>
    </div>
  );
}
