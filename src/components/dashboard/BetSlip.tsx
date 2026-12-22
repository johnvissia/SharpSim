'use client';

import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { useBetSlip } from '@/context/BetSlipContext';
import { useAppMode } from '@/context/AppModeContext';
import { useOddsFormat } from '@/context/OddsFormatContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { X, Ticket, BookOpen, TrendingUp } from 'lucide-react';
import { calculateParlay } from '@/lib/parlay';
import { americanToDecimal } from '@/context/OddsFormatContext';
import { useToast } from '@/hooks/use-toast';
import { useFirestore, useUser, useDoc, useMemoFirebase } from '@/firebase';
import { collection, doc, writeBatch, increment, FieldPath } from 'firebase/firestore';
import type { UserBet, ParlayLeg, SportName, UserProfile } from '@/lib/types';
import { cn } from '@/lib/utils';

export function BetSlip() {
  const { picks, removePick, clearPicks, updatePickOdds } = useBetSlip();
  const { isRealMoneyMode } = useAppMode();
  const { formatOdds } = useOddsFormat();
  const [stake, setStake] = useState('');
  const [sportsbook, setSportsbook] = useState('');
  const [profitBoost, setProfitBoost] = useState('');
  const { toast } = useToast();

  // Clear profit boost if user switches back to Simulation mode
  useEffect(() => {
    if (!isRealMoneyMode && profitBoost) {
      setProfitBoost('');
    }
  }, [isRealMoneyMode, profitBoost]);
  const firestore = useFirestore();
  const { user } = useUser();

  const userProfileRef = useMemoFirebase(
    () => (user && firestore ? doc(firestore, 'users', user.uid) : null),
    [user, firestore]
  );
  const { data: userProfile } = useDoc<UserProfile>(userProfileRef);

  const slipRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });

  // On mount, position the slip at the bottom-right corner.
  useEffect(() => {
    if (slipRef.current) {
      const { innerWidth, innerHeight } = window;
      const { offsetWidth, offsetHeight } = slipRef.current;
      setPosition({
        x: innerWidth - offsetWidth - 20,
        y: innerHeight - offsetHeight - 20,
      });
    }
  }, []);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    // Only allow dragging from the header, not on buttons inside it
    if ((e.target as HTMLElement).closest('button')) {
      return;
    }

    if (slipRef.current) {
      setIsDragging(true);
      setDragStart({
        x: e.clientX - position.x,
        y: e.clientY - position.y,
      });
      document.body.style.userSelect = 'none';
      e.preventDefault();
    }
  };

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (isDragging && slipRef.current) {
      let newX = e.clientX - dragStart.x;
      let newY = e.clientY - dragStart.y;

      const { innerWidth, innerHeight } = window;
      const { offsetWidth, offsetHeight } = slipRef.current;

      newX = Math.max(0, Math.min(newX, innerWidth - offsetWidth));
      newY = Math.max(0, Math.min(newY, innerHeight - offsetHeight));

      setPosition({ x: newX, y: newY });
    }
  }, [isDragging, dragStart]);


  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
    document.body.style.userSelect = '';
    if (slipRef.current) {
      const { innerWidth, innerHeight } = window;
      const { offsetWidth, offsetHeight } = slipRef.current;
      const margin = 20;

      const corners = [
        { x: margin, y: margin }, // Top-left
        { x: innerWidth - offsetWidth - margin, y: margin }, // Top-right
        { x: margin, y: innerHeight - offsetHeight - margin }, // Bottom-left
        { x: innerWidth - offsetWidth - margin, y: innerHeight - offsetHeight - margin } // Bottom-right
      ];

      let closestCorner = corners[0];
      let minDistance = Infinity;

      corners.forEach(corner => {
        const distance = Math.sqrt(Math.pow(position.x - corner.x, 2) + Math.pow(position.y - corner.y, 2));
        if (distance < minDistance) {
          minDistance = distance;
          closestCorner = corner;
        }
      });

      setPosition(closestCorner);
    }
  }, [position.x, position.y]);

  useEffect(() => {
    if (isDragging) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp, { once: true });
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      document.body.style.userSelect = '';
    };
  }, [isDragging, handleMouseMove, handleMouseUp]);


  const activeBoostPercent = useMemo(() => {
    if (!isRealMoneyMode || !profitBoost) return 0;
    const parsed = parseFloat(profitBoost);
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    return Math.min(parsed, 500);
  }, [isRealMoneyMode, profitBoost]);

  const { potentialPayout, combinedOdds, boostedOdds, boostedPayout } = useMemo(() => {
    if (picks.length === 0) {
      return { potentialPayout: 0, combinedOdds: 0, boostedOdds: 0, boostedPayout: 0 };
    }

    const baseDecimal = picks.reduce((acc, p) => acc * americanToDecimal(p.odds), 1);
    const toAmerican = (dec: number) =>
      dec <= 1.0001 ? 0 : dec >= 2 ? Math.round((dec - 1) * 100) : Math.round(-100 / (dec - 1));

    const baseAmerican = picks.length === 1 ? picks[0].odds : toAmerican(baseDecimal);
    const boostMult = 1 + activeBoostPercent / 100;
    const boostedDec = 1 + (baseDecimal - 1) * boostMult;
    const boostedAmerican = activeBoostPercent > 0 ? toAmerican(boostedDec) : baseAmerican;

    const stakeNum = parseFloat(stake || '0');
    if (!Number.isFinite(stakeNum) || stakeNum <= 0) {
      return {
        potentialPayout: 0,
        combinedOdds: baseAmerican,
        boostedOdds: boostedAmerican,
        boostedPayout: 0,
      };
    }

    const basePayout =
      picks.length === 1
        ? stakeNum * baseDecimal
        : calculateParlay(stakeNum, picks.map(p => p.odds)).potentialPayout;
    const baseProfit = basePayout - stakeNum;
    const finalPayout = activeBoostPercent > 0 ? stakeNum + baseProfit * boostMult : basePayout;

    return {
      potentialPayout: basePayout,
      combinedOdds: baseAmerican,
      boostedOdds: boostedAmerican,
      boostedPayout: finalPayout,
    };
  }, [picks, stake, activeBoostPercent]);

  const handlePlaceBet = async () => {
    if (!user || !firestore || !stake) {
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'You must be logged in and enter a stake to place a bet.',
      });
      return;
    }

    const stakeNum = parseFloat(stake);
    if (stakeNum <= 0) {
      toast({
        variant: 'destructive',
        title: 'Invalid Stake',
        description: 'Please enter a wager amount greater than zero.',
      });
      return;
    }

    if (!isRealMoneyMode) {
      const currentBalance = userProfile?.balance ?? 0;
      if (stakeNum > currentBalance) {
        toast({
          variant: 'destructive',
          title: 'Insufficient Balance',
          description: `You only have ${currentBalance.toLocaleString(undefined, { maximumFractionDigits: 0 })} coins. Enter a smaller stake or collect daily coins in the Store.`,
        });
        return;
      }
    }

    if (picks.some(p =>
      (p.betType === 'player_prop' && !p.game.id) ||
      (p.betType !== 'player_prop' && !p.game.oddsApiId)
    )) {
      toast({
        variant: 'destructive',
        title: 'Bet Incomplete',
        description: 'One or more selections on your slip are missing a required game ID for grading. Try syncing game data.',
      });
      return;
    }

    const timeLimitMS = 15 * 60 * 1000;
    const now = new Date().getTime();

    // Check if any game starts in 15 minutes or less
    const invalidPick = picks.find(p => {
      if (!p.game.startTime) return false;
      const gameStart = new Date(p.game.startTime).getTime();
      return now >= gameStart - timeLimitMS;
    });

    if (invalidPick) {
      toast({
        variant: 'destructive',
        title: 'Bet Unavailable',
        description: `The game (${invalidPick.game.awayTeam?.name} @ ${invalidPick.game.homeTeam?.name}) starts in less than 15 minutes. Betting is frozen.`,
      });
      return;
    }

    const userDocRef = doc(firestore, 'users', user.uid);
    const betsCollectionRef = collection(firestore, 'users', user.uid, 'bets');
    const batch = writeBatch(firestore);

    try {
      let newBet: Omit<UserBet, 'id'>;

      if (picks.length === 1) {
        const pick = picks[0];

        let gameIdForGrading: string;
        if (pick.betType === 'player_prop') {
          // Player props are graded against ESPN stats, which use the ESPN game ID.
          gameIdForGrading = pick.game.id!;
        } else {
          // Game lines are graded against Odds API data, which uses the Odds API game ID.
          gameIdForGrading = pick.game.oddsApiId || pick.game.id!;
        }

        const baseBet: Omit<UserBet, 'id'> = {
          gameId: gameIdForGrading,
          userId: user.uid,
          sport: pick.game.sport as SportName,
          betType: pick.betType,
          pick: pick.pick,
          matchup: pick.game.homeTeam && pick.game.awayTeam ? `${pick.game.awayTeam.name} @ ${pick.game.homeTeam.name}` : pick.pick,
          commenceTime: pick.game.startTime,
          stake: stakeNum,
          odds: activeBoostPercent > 0 ? boostedOdds : pick.odds,
          potentialWinnings: activeBoostPercent > 0 ? boostedPayout : potentialPayout,
          status: 'pending' as const,
          placedAt: new Date().toISOString(),
          isRealMoney: isRealMoneyMode,
          ...(isRealMoneyMode && sportsbook ? { sportsbook } : {}),
          ...(activeBoostPercent > 0
            ? { profitBoostPercent: activeBoostPercent, originalOdds: pick.odds }
            : {}),
        };

        if (pick.betType === 'player_prop') {
          newBet = {
            ...baseBet,
            playerId: pick.playerId,
            market: pick.market,
            line: pick.line,
          };
        } else {
          newBet = baseBet;
        }

      } else { // Parlay
        const parlayLegs: ParlayLeg[] = picks.map(p => {

          let gameIdForGrading: string;
          if (p.betType === 'player_prop') {
            // Player props use ESPN game ID for grading
            gameIdForGrading = p.game.id!;
          } else {
            // Other bets use Odds API game ID
            gameIdForGrading = p.game.oddsApiId || p.game.id!;
          }

          const leg: Partial<ParlayLeg> = {
            gameId: gameIdForGrading,
            matchup: p.game.homeTeam && p.game.awayTeam ? `${p.game.awayTeam.name} @ ${p.game.homeTeam.name}` : p.pick,
            commenceTime: p.game.startTime,
            pick: p.pick,
            betType: p.betType,
            odds: p.odds,
            status: 'pending',
            sport: p.game.sport,
          };

          if (p.betType === 'player_prop') {
            leg.playerId = p.playerId;
            leg.market = p.market;
            leg.line = p.line;
          }

          return leg as ParlayLeg;
        });

        newBet = {
          gameId: picks.map(p => {
            if (p.betType === 'player_prop') {
              return p.game.id!;
            }
            return p.game.oddsApiId || p.game.id!;
          }).join(','),
          userId: user.uid,
          sport: picks[0].game.sport!,
          betType: 'parlay',
          pick: `${picks.length}-Leg Parlay`,
          stake: stakeNum,
          odds: activeBoostPercent > 0 ? boostedOdds : combinedOdds,
          potentialWinnings: activeBoostPercent > 0 ? boostedPayout : potentialPayout,
          status: 'pending',
          placedAt: new Date().toISOString(),
          legs: parlayLegs,
          isRealMoney: isRealMoneyMode,
          ...(isRealMoneyMode && sportsbook ? { sportsbook } : {}),
          ...(activeBoostPercent > 0
            ? { profitBoostPercent: activeBoostPercent, originalOdds: combinedOdds }
            : {}),
        };
      }

      const newBetRef = doc(betsCollectionRef);
      batch.set(newBetRef, newBet);
      
      const updateArgs: Array<string | FieldPath | ReturnType<typeof increment>> = [];
      if (!isRealMoneyMode) {
        updateArgs.push('balance', increment(-stakeNum));
      }

      // Accumulate preference counts safely using FieldPath so dots in names
      // (e.g. "J.J. McCarthy", "St. Louis Blues") never create nested Firestore maps.
      const prefCounts = new Map<string, { category: string; key: string; count: number }>();
      const bumpPref = (category: string, rawKey?: string) => {
        const key = (rawKey || '').trim();
        if (!key) return;
        const mapKey = `${category}\u0000${key}`;
        const existing = prefCounts.get(mapKey);
        if (existing) existing.count += 1;
        else prefCounts.set(mapKey, { category, key, count: 1 });
      };

      const extractCleanPlayerName = (pickStr: string, marketStr?: string): string => {
        const beforeDash = (pickStr || '').split(' - ')[0] || pickStr || '';
        const beforeOU = beforeDash.replace(/\s+(Over|Under)\b.*$/i, '').trim();
        if (marketStr) {
          const escaped = marketStr.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (escaped) {
            return beforeOU.replace(new RegExp(`\\s+${escaped}$`, 'i'), '').trim() || beforeOU;
          }
        }
        return beforeOU;
      };

      picks.forEach(p => {
        if (p.game.sport) {
          bumpPref('sports', p.game.sport);
        }
        if (p.betType) {
          bumpPref('betTypes', p.betType);
        }

        if (p.betType === 'player_prop') {
          bumpPref('players', extractCleanPlayerName(p.pick, p.market));
        } else {
          if (p.game.homeTeam && p.pick.includes(p.game.homeTeam.name)) {
            bumpPref('teams', p.game.homeTeam.name);
            if (p.game.sport === 'NCAAM' && p.game.homeTeam.conference) {
              bumpPref('conferences', p.game.homeTeam.conference);
            }
          } else if (p.game.awayTeam && p.pick.includes(p.game.awayTeam.name)) {
            bumpPref('teams', p.game.awayTeam.name);
            if (p.game.sport === 'NCAAM' && p.game.awayTeam.conference) {
              bumpPref('conferences', p.game.awayTeam.conference);
            }
          }
        }
      });

      for (const { category, key, count } of prefCounts.values()) {
        updateArgs.push(new FieldPath('preferences', category, key), increment(count));
      }

      if (updateArgs.length >= 2) {
        const [firstField, firstVal, ...rest] = updateArgs;
        batch.update(userDocRef, firstField as string | FieldPath, firstVal, ...rest);
      }

      await batch.commit();

      toast({
        title: 'Bet Placed!',
        description: isRealMoneyMode
          ? `Logged $${stakeNum.toFixed(2)} live bet${sportsbook ? ` on ${sportsbook}` : ''}${activeBoostPercent > 0 ? ` (+${activeBoostPercent}% boost)` : ''}.`
          : `You wagered ${stakeNum.toFixed(2)} coins. Good luck!`,
      });
      setStake('');
      setSportsbook('');
      setProfitBoost('');
      clearPicks();
    } catch (error: any) {
      console.error('Failed to place bet:', error);
      toast({
        title: 'Bet Failed',
        description: error.message || 'Could not place bet. You may not have enough coins.',
        variant: 'destructive',
      });
    }
  };


  if (picks.length === 0) {
    return null; // Don't show the bet slip if it's empty
  }

  return (
    <Card
      ref={slipRef}
      className={cn(
        "fixed w-80 z-[90]",
        isDragging ? 'shadow-2xl cursor-grabbing' : 'shadow-lg'
      )}
      style={{
        top: `${position.y}px`,
        left: `${position.x}px`,
        transition: isDragging ? 'none' : 'top 0.3s ease-out, left 0.3s ease-out',
      }}
    >
      <CardHeader
        className="flex flex-row items-center justify-between p-4 cursor-grab"
        onMouseDown={handleMouseDown}
      >
        <CardTitle className="text-lg flex items-center gap-2">
          <Ticket className="h-5 w-5" />
          Bet Slip
        </CardTitle>
        <Button variant="ghost" size="sm" onClick={clearPicks}>Clear All</Button>
      </CardHeader>
      <CardContent className="p-4 pt-0">
        <div className="space-y-3 max-h-60 overflow-y-auto pr-2">
          {picks.map(pick => (
            <div key={pick.id} className="text-sm">
              <div className="flex justify-between items-start">
                <div>
                  <p className="font-semibold">{pick.pick}</p>
                  <p className="text-xs text-muted-foreground">{pick.game.awayTeam?.name} @ {pick.game.homeTeam?.name}</p>
                </div>
                <div className="flex items-center gap-2">
                  {isRealMoneyMode ? (
                    <Input
                      type="number"
                      className="h-7 w-[76px] px-2 py-0 text-right font-bold text-sm bg-slate-900 border-slate-700/50 focus-visible:ring-1 focus-visible:ring-emerald-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      defaultValue={pick.odds}
                      onBlur={(e) => {
                        const val = parseInt(e.target.value);
                        if (!isNaN(val) && val !== 0) {
                          updatePickOdds(pick.id, val);
                        } else {
                          e.target.value = pick.odds.toString();
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const val = parseInt((e.target as HTMLInputElement).value);
                          if (!isNaN(val) && val !== 0) {
                            updatePickOdds(pick.id, val);
                            (e.target as HTMLInputElement).blur();
                          }
                        }
                      }}
                    />
                  ) : (
                    <p className="font-bold font-mono tabular-nums">{formatOdds(pick.odds)}</p>
                  )}
                  <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => removePick(pick.id)}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>

        <Separator className="my-4" />

        <div className="space-y-4">
          {picks.length > 1 && (
            <div className="flex justify-between items-center text-sm">
              <span className="text-muted-foreground">{picks.length}-Leg Parlay</span>
              <div className="flex items-center gap-1.5 font-mono tabular-nums">
                {activeBoostPercent > 0 ? (
                  <>
                    <span className="text-xs text-slate-500 line-through">
                      {formatOdds(combinedOdds)}
                    </span>
                    <span className="font-bold text-emerald-400">
                      {formatOdds(boostedOdds)}
                    </span>
                  </>
                ) : (
                  <span className="font-bold">{formatOdds(combinedOdds)}</span>
                )}
              </div>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="stake">Wager</Label>
            <Input
              id="stake"
              type="number"
              placeholder="0.00"
              value={stake}
              onChange={(e) => setStake(e.target.value)}
            />
          </div>
          {isRealMoneyMode && (
            <div className="space-y-2">
              <Label className="flex items-center gap-1.5">
                <BookOpen className="h-3.5 w-3.5 text-emerald-400" />
                Sportsbook
              </Label>
              <Select value={sportsbook} onValueChange={setSportsbook}>
                <SelectTrigger id="sportsbook" className="bg-slate-900 border-slate-700/50 focus:ring-1 focus:ring-emerald-500 text-sm">
                  <SelectValue placeholder="Select a sportsbook…" />
                </SelectTrigger>
                <SelectContent 
                  position="popper" 
                  sideOffset={4} 
                  className="bg-slate-900 border-slate-700 max-h-[200px] overflow-y-auto z-[100]"
                >
                  {[
                    'bet365',
                    'BetMGM',
                    'BetRivers',
                    'Bovada',
                    'Caesars Sportsbook',
                    'DraftKings',
                    'ESPN Bet',
                    'Fanatics Sportsbook',
                    'FanDuel',
                    'Hard Rock Bet',
                    'MyBookie',
                    'PointsBet',
                  ].map(book => (
                    <SelectItem key={book} value={book} className="text-sm cursor-pointer hover:bg-slate-800">
                      {book}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {isRealMoneyMode && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="profit-boost" className="flex items-center gap-1.5">
                  <TrendingUp className="h-3.5 w-3.5 text-emerald-400" />
                  Profit Boost
                </Label>
                {activeBoostPercent > 0 && picks.length === 1 && (
                  <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums">
                    <span className="text-slate-500 line-through">{formatOdds(combinedOdds)}</span>
                    <span className="font-semibold text-emerald-400">{formatOdds(boostedOdds)}</span>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <div className="inline-flex items-center bg-slate-900 border border-slate-700/50 rounded-md p-0.5 flex-1">
                  {[
                    { label: 'Off', value: '' },
                    { label: '25%', value: '25' },
                    { label: '30%', value: '30' },
                    { label: '50%', value: '50' },
                  ].map(opt => {
                    const active = (opt.value === '' && !profitBoost) || profitBoost === opt.value;
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setProfitBoost(opt.value)}
                        className={cn(
                          'flex-1 px-1.5 py-1 rounded text-[11px] font-semibold tabular-nums transition-colors',
                          active
                            ? 'bg-emerald-600 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <div className="relative w-16 shrink-0">
                  <Input
                    id="profit-boost"
                    type="number"
                    min="0"
                    max="500"
                    step="1"
                    placeholder="0"
                    value={profitBoost}
                    onChange={e => setProfitBoost(e.target.value)}
                    className="h-8 pl-2 pr-5 text-right text-xs font-mono tabular-nums bg-slate-900 border-slate-700/50 focus-visible:ring-1 focus-visible:ring-emerald-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                  <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-slate-500">
                    %
                  </span>
                </div>
              </div>
            </div>
          )}
          <div className="flex justify-between items-center text-sm font-semibold">
            <span className="text-muted-foreground">To Win</span>
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              {activeBoostPercent > 0 && potentialPayout > 0 && (
                <span className="text-xs font-normal text-slate-500 line-through">
                  ${potentialPayout.toFixed(2)}
                </span>
              )}
              <span className={cn('font-bold', activeBoostPercent > 0 ? 'text-emerald-400' : 'text-brand-400')}>
                {isRealMoneyMode
                  ? `$${(activeBoostPercent > 0 ? boostedPayout : potentialPayout).toFixed(2)}`
                  : `${potentialPayout.toFixed(2)} coins`}
              </span>
            </div>
          </div>
          <Button
            className="w-full bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={!stake || parseFloat(stake) <= 0 || !user}
            onClick={handlePlaceBet}
          >
            Place Bet
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
