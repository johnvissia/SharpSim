'use client';

import type { UserBet, ParlayLeg } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';
import { CheckCircle2, XCircle, Clock, MinusCircle, Trash2, Loader2 } from 'lucide-react';
import { useMemo } from 'react';

const SHORT_MARKET_MAP: Record<string, string> = {
  'passing yards': 'Pass Yds',
  pass_yds: 'Pass Yds',
  'rushing yards': 'Rush Yds',
  rush_yds: 'Rush Yds',
  'receiving yards': 'Rec Yds',
  reception_yds: 'Rec Yds',
  receptions: 'Rec',
  'passing tds': 'Pass TDs',
  pass_tds: 'Pass TDs',
  touchdowns: 'TD',
  anytime_td: 'TD',
  'anytime td': 'TD',
  goalscorer: 'Goal',
  goal_scorer_anytime: 'Goal',
  'anytime goal scorer': 'Goal',
  'shots on target': 'SOT',
  shots_on_target: 'SOT',
  'total shots': 'Shots',
  shots: 'Shots',
  points: 'Pts',
  rebounds: 'Reb',
  assists: 'Ast',
  '3-pointers': '3PT',
  threes: '3PT',
  'pts + reb + ast': 'PRA',
  points_rebounds_assists: 'PRA',
  blocks: 'Blk',
  steals: 'Stl',
  turnovers: 'TO',
};

function abbreviatePlayerName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return fullName.trim();
  const firstInitial = parts[0].replace(/[^A-Za-z]/g, '')[0];
  if (!firstInitial) return fullName.trim();
  return `${firstInitial.toUpperCase()}. ${parts.slice(1).join(' ')}`;
}

function shortenMarketLabel(rawMarket: string): string {
  const cleaned = rawMarket.toLowerCase().trim().replace(/^player_/, '').replace(/_alternate$/, '');
  return SHORT_MARKET_MAP[cleaned] || rawMarket.trim();
}

function formatCompactTicketPick(leg: ParlayLeg): string {
  if (leg.betType !== 'player_prop') return leg.pick;

  const rawPick = (leg.pick || '').trim();
  const lower = rawPick.toLowerCase();

  // Derive player name cleanly from leg metadata or pick string
  let playerName = leg.playerName || '';
  if (!playerName && leg.playerId && !/^\d+$/.test(leg.playerId)) {
    playerName = leg.playerId.replace(/_/g, ' ');
  }
  if (!playerName) {
    const beforeDash = rawPick.split(' - ')[0] || rawPick;
    const beforeOU = beforeDash.replace(/\s+(over|under)\s+.*$/i, '').trim();
    if (leg.market) {
      playerName = beforeOU
        .replace(new RegExp(`\\s+${leg.market.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '')
        .trim();
    } else {
      playerName = beforeOU;
    }
  }

  const shortName = abbreviatePlayerName(playerName);
  const shortMarket = leg.market ? shortenMarketLabel(leg.market) : '';

  // Extract line value from leg.line or pick string
  let line = typeof leg.line === 'number' && Number.isFinite(leg.line) ? leg.line : NaN;
  if (!Number.isFinite(line)) {
    const m = rawPick.match(/(\d+(?:\.\d+)?)/);
    if (m) line = parseFloat(m[1]);
  }

  // One-sided TD / Goalscorer markets
  if (lower.includes('anytime') || lower.includes('(yes)') || shortMarket === 'TD' || shortMarket === 'Goal') {
    const multiTdMatch = rawPick.match(/(\d+)\+\s*tds?/i);
    if (multiTdMatch) return `${shortName} ${multiTdMatch[1]}+ TDs`;
    if (shortMarket === 'Goal' || lower.includes('goal')) return `${shortName} Anytime Goal`;
    return `${shortName} Anytime TD`;
  }

  // Under picks
  if (lower.includes('under') && Number.isFinite(line)) {
    return `${shortName} U ${line}${shortMarket ? ` ${shortMarket}` : ''}`;
  }

  // Over / milestone picks -> crisp fan-friendly "30+ Rec Yds" / "2+ Shots"
  if (Number.isFinite(line)) {
    const threshold = Number.isInteger(line) ? line : Math.ceil(line);
    const lineDisplay = lower.includes('over') && Number.isInteger(line) ? `O ${line}` : `${threshold}+`;
    return `${shortName} ${lineDisplay}${shortMarket ? ` ${shortMarket}` : ''}`;
  }

  return `${shortName}${shortMarket ? ` ${shortMarket}` : ''}`.trim() || rawPick;
}

const getBetStatusBadge = (status: UserBet['status']) => {
  if (status === 'pending') return <Badge variant="secondary">Pending</Badge>;
  if (status === 'won') return <Badge className="bg-green-500 text-white hover:bg-green-500/90">Won</Badge>;
  if (status === 'lost') return <Badge variant="destructive">Lost</Badge>;
  if (status === 'push') return <Badge>Push</Badge>;
  return <Badge variant="outline">{status}</Badge>;
};

const LegProgressBadge = ({ legs }: { legs: ParlayLeg[] }) => {
  const totalLegs = legs.length;
  const wonLegs = legs.filter(leg => leg.status === 'won').length;

  const isPerfect = wonLegs === totalLegs;
  const isHeartbreaker = wonLegs === totalLegs - 1 && totalLegs > 1;

  let badgeClass = "bg-secondary text-secondary-foreground hover:bg-secondary/80"; // Gray/Neutral

  if (isPerfect && totalLegs > 0) {
    badgeClass = "bg-yellow-400 text-black hover:bg-yellow-400/80"; // Gold
  } else if (isHeartbreaker) {
    badgeClass = "bg-orange-500 text-white hover:bg-orange-500/80"; // Orange
  }

  return (
    <Badge className={cn("border-transparent", badgeClass)}>
      {wonLegs}/{totalLegs} Hit
    </Badge>
  );
};


export function BetTicket({
  bet,
  canDelete = false,
  isDeleting = false,
  isRealMoneyMode = false,
  onDelete,
}: {
  bet: UserBet;
  canDelete?: boolean;
  isDeleting?: boolean;
  isRealMoneyMode?: boolean;
  onDelete?: (bet: UserBet) => void;
}) {
  const isParlay = bet.betType === 'parlay';

  // The odds for the ticket are locked in when the bet is placed and stored in the `bet` object.
  // This `useMemo` ensures we are always using the original odds from the database.
  const ticketOdds = useMemo(() => bet.odds, [bet.odds]);

  // Create a unified list of legs to render. For single bets, this creates a synthetic leg.
  // The odds for each leg are the ones snapshotted at placement time.
  const legs = useMemo((): ParlayLeg[] => {
    if (isParlay && bet.legs) {
      return bet.legs;
    }
    // For single bets, create a synthetic leg using the locked-in bet data.
    return [
      {
        gameId: bet.gameId,
        matchup: bet.matchup || 'N/A',
        commenceTime: bet.commenceTime || new Date().toISOString(),
        pick: bet.pick,
        betType: bet.betType as 'moneyline' | 'spread' | 'total' | 'player_prop',
        odds: bet.odds, // The odds for this single leg are the overall ticket odds.
        status: bet.status,
        sport: bet.sport,
        playerId: bet.playerId,
        playerName: bet.playerName,
        market: bet.market,
        line: bet.line,
      },
    ];
  }, [bet, isParlay]);

  const ticketLabel = isParlay ? bet.pick : 'Single Bet';

  const toWinLabel = useMemo(() => {
    switch (bet.status) {
      case 'won':
        return 'Payout';
      case 'lost':
        return 'Payout';
      case 'push':
        return 'Refund';
      case 'pending':
      default:
        return 'To Win';
    }
  }, [bet.status]);

  const toWinAmount = useMemo(() => {
    switch (bet.status) {
      case 'won':
        return bet.potentialWinnings;
      case 'lost':
        return 0;
      case 'push':
        return bet.stake;
      case 'pending':
        return bet.potentialWinnings;
      default:
        return 0;
    }
  }, [bet.status, bet.potentialWinnings, bet.stake]);

  return (
    <Card className={cn(
      "relative overflow-hidden transition-colors border-slate-800 bg-slate-900/90 shadow-xl rounded-2xl",
      { 'bg-green-500/10 border-green-500/30': bet.status === 'won' },
      { 'bg-red-500/10 border-red-500/30': bet.status === 'lost' }
    )}>
      <CardContent className="!p-0">
        <div className="p-5 space-y-3">
          {legs.map((leg, index) => {
            const getLegIconDetails = (status: ParlayLeg['status']) => {
              switch (status) {
                case 'won':
                  return { Icon: CheckCircle2, color: 'text-green-500' };
                case 'lost':
                  return { Icon: XCircle, color: 'text-red-500' };
                case 'push':
                  return { Icon: MinusCircle, color: 'text-gray-500' };
                default: // pending
                  return { Icon: Clock, color: 'text-muted-foreground' };
              }
            };

            const { Icon, color: iconColor } = getLegIconDetails(leg.status);
            const gameDate = new Date(leg.commenceTime);
            const gameTime = gameDate.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

            return (
              <div key={index}>
                <div className="flex items-start gap-3">
                  <Icon className={cn("h-5 w-5 flex-shrink-0 mt-0.5", iconColor)} />
                  <div className="flex-grow min-w-0">
                    <div className="flex justify-between items-start">
                      <p
                        title={leg.pick}
                        className="text-base font-black truncate pr-2 leading-tight uppercase tracking-tight text-white"
                      >
                        {formatCompactTicketPick(leg)}
                      </p>
                      <p className="font-mono tabular-nums text-sm font-black text-white pl-2 shrink-0">
                        {leg.odds > 0 ? `+${leg.odds}` : leg.odds}
                      </p>
                    </div>
                    <div className="flex items-center gap-x-1.5 flex-wrap text-[10px] text-slate-500 font-bold uppercase tracking-wider mt-0.5">
                      <span className="truncate max-w-[140px]">{leg.matchup}</span>
                      <span className="text-slate-700">•</span>
                      <span>{gameTime}</span>
                    </div>
                  </div>
                </div>
                {index < legs.length - 1 && <Separator className="my-3 bg-slate-800/50" />}
              </div>
            );
          })}
        </div>

        {/* Ticket Perforation & Notch Circles */}
        <div className="relative py-1">
          <div className="border-t border-dashed border-slate-700/60 mx-6" />
          <div className="absolute -left-3 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-slate-950 border-r border-slate-800/40" />
          <div className="absolute -right-3 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-slate-950 border-l border-slate-800/40" />
        </div>

        <div className="p-5 bg-slate-950/40">
          <div className="flex justify-between items-center font-black text-sm uppercase tracking-wider text-slate-400">
            <div className="flex items-center gap-2 min-w-0">
              <p className="truncate">{ticketLabel}</p>
              {isRealMoneyMode && bet.sportsbook && (
                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 normal-case tracking-normal shrink-0">
                  {bet.sportsbook}
                </span>
              )}
              {isRealMoneyMode && bet.profitBoostPercent && bet.profitBoostPercent > 0 && (
                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded border border-emerald-500/35 bg-emerald-500/15 text-emerald-300 normal-case tracking-normal tabular-nums shrink-0">
                  +{bet.profitBoostPercent}% Boost
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <p className="font-black font-mono tabular-nums text-slate-200">{ticketOdds > 0 ? `+${ticketOdds}` : ticketOdds}</p>
              <div className="flex items-center gap-2">
                {isParlay && bet.status !== 'pending' && <LegProgressBadge legs={legs} />}
                {getBetStatusBadge(bet.status)}
                {canDelete && onDelete && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <button
                        type="button"
                        disabled={isDeleting}
                        aria-label={`Delete ${isParlay ? 'parlay' : 'pick'} and refund ${bet.stake.toFixed(2)} coins`}
                        title="Delete pick & refund coins"
                        className="h-6 w-6 rounded-md border border-slate-700/70 bg-slate-900/90 text-slate-400 hover:text-rose-400 hover:border-rose-500/50 hover:bg-rose-500/10 inline-flex items-center justify-center transition-colors disabled:opacity-50"
                      >
                        {isDeleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </AlertDialogTrigger>
                    <AlertDialogContent className="bg-[#0f121b] border-slate-800 text-slate-200">
                      <AlertDialogHeader>
                        <AlertDialogTitle className="text-white">
                          Delete this {isParlay ? 'parlay' : 'pick'}?
                        </AlertDialogTitle>
                        <AlertDialogDescription className="text-slate-400">
                          {isParlay ? 'None of the games have started yet.' : 'This game has not started yet.'}{' '}
                          Deleting this ticket will refund{' '}
                          <span className="font-mono font-semibold text-white tabular-nums">
                            {bet.stake.toFixed(2)} coins
                          </span>{' '}
                          back to your simulation balance.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel className="bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800 hover:text-white">
                          Keep {isParlay ? 'Parlay' : 'Pick'}
                        </AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => onDelete(bet)}
                          className="bg-rose-600 hover:bg-rose-500 text-white"
                        >
                          Delete &amp; Refund {bet.stake.toFixed(2)}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </div>
            </div>
          </div>
          <div className="flex justify-between items-end mt-4 pt-4 border-t border-slate-800/50">
            <div className="flex flex-col">
              <span className="text-[10px] text-slate-500 uppercase font-black tracking-[0.2em]">Risk</span>
              <span className="text-base font-black text-white font-mono tabular-nums drop-shadow-sm">
                {isRealMoneyMode ? `$${bet.stake.toFixed(2)}` : `${bet.stake.toFixed(2)} coins`}
              </span>
            </div>

            <div className="text-right flex flex-col">
              <span className="text-[10px] text-slate-500 uppercase font-black tracking-[0.2em]">{toWinLabel}</span>
              <span className="text-xl font-black text-emerald-400 drop-shadow-[0_0_10px_rgba(52,211,153,0.2)] font-mono tabular-nums italic">
                {isRealMoneyMode ? `$${toWinAmount.toFixed(2)}` : `${toWinAmount.toFixed(2)} coins`}
              </span>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
