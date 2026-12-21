'use client';

import { useMemo, useState, useEffect } from 'react';
import { collection, query } from 'firebase/firestore';
import { useUser, useFirestore, useCollection, useMemoFirebase } from '@/firebase';
import { useAppMode } from '@/context/AppModeContext';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import type { UserBet } from '@/lib/types';
import { isRealMoneyBet, canDeleteSimBet } from '@/lib/bet-utils';
import { Ticket, ChevronLeft, ChevronRight, Loader } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { format, isSameDay, addDays, subDays } from 'date-fns';
import { BetTicket } from '@/components/bets/bet-ticket';
import { useToast } from '@/hooks/use-toast';

import { cn } from '@/lib/utils';
import { useRouter } from 'next/navigation';


export default function MyPicksPage() {
  const { user, isUserLoading } = useUser();
  const { isRealMoneyMode } = useAppMode();
  const firestore = useFirestore();
  const router = useRouter();
  const { toast } = useToast();
  const [selectedDate, setSelectedDate] = useState<Date>();
  const [deletingBetId, setDeletingBetId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Periodically refresh current time so the delete button disappears automatically at kickoff/tipoff
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const handleDeleteBet = async (bet: UserBet) => {
    if (!user) return;
    setDeletingBetId(bet.id);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/user/delete-bet', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ betId: bet.id }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Could not delete pick.');
      }
      toast({
        title: bet.betType === 'parlay' ? 'Parlay Deleted' : 'Pick Deleted',
        description: `Refunded ${Number(data.refunded ?? bet.stake).toFixed(2)} coins to your simulation balance.`,
      });
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Delete Failed',
        description: err?.message || 'Could not delete this pick.',
      });
    } finally {
      setDeletingBetId(null);
    }
  };

  // Grading is handled automatically by the daily automated cron job
  useEffect(() => {
    // Set the date only on the client-side to prevent hydration mismatch
    setSelectedDate(new Date());
  }, []);
  
  useEffect(() => {
    if (!isUserLoading && !user) {
        router.push('/login');
    }
  }, [user, isUserLoading, router]);

  const betsQuery = useMemoFirebase(() => {
    if (!user || !firestore) return null;
    return query(collection(firestore, 'users', user.uid, 'bets'));
  }, [user, firestore]);

  const { data: bets, isLoading: isLoadingBets } = useCollection<UserBet>(betsQuery);
  
  const loading = isUserLoading || isLoadingBets;



  const modeBets = useMemo(() => {
    if (!bets) return [];
    return bets.filter(bet => isRealMoneyBet(bet) === isRealMoneyMode);
  }, [bets, isRealMoneyMode]);

  const filteredBets = useMemo(() => {
    if (!selectedDate) return [];
    
    const isViewingToday = isSameDay(selectedDate, new Date());

    let betsToShow: UserBet[];

    if (isViewingToday) {
      // On today's view, show pending bets FOR TODAY'S GAMES + settled bets placed today.
      const isGameToday = (bet: UserBet) => {
        if (bet.betType === 'parlay' && bet.legs) {
          // A parlay is for "today" if at least one of its legs starts today.
          return bet.legs.some(leg => isSameDay(new Date(leg.commenceTime), selectedDate));
        }
        // For single bets, check the main commenceTime.
        return bet.commenceTime ? isSameDay(new Date(bet.commenceTime), selectedDate) : false;
      };

      const pendingBetsForToday = modeBets.filter(bet => 
        bet.status === 'pending' && isGameToday(bet)
      );
      
      const settledBetsForToday = modeBets.filter(bet => 
        bet.status !== 'pending' && isSameDay(new Date(bet.placedAt), selectedDate)
      );
      
      // Combine them, ensuring no duplicates.
      const betMap = new Map<string, UserBet>();
      settledBetsForToday.forEach(b => betMap.set(b.id, b));
      pendingBetsForToday.forEach(b => betMap.set(b.id, b));
      betsToShow = Array.from(betMap.values());

    } else {
      // On a past day's view, show ONLY bets placed on that day.
      betsToShow = modeBets.filter(bet => isSameDay(new Date(bet.placedAt), selectedDate));
    }
    
    // Sort whatever list we ended up with.
    betsToShow.sort((a, b) => {
        const aIsPending = a.status === 'pending';
        const bIsPending = b.status === 'pending';

        // Pending bets always go to the top
        if (aIsPending && !bIsPending) return -1;
        if (!aIsPending && bIsPending) return 1;

        // Otherwise, sort by most recent placedAt time
        return new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime();
    });

    return betsToShow;
  }, [modeBets, selectedDate]);

  const dailyNet = useMemo(() => {
    if (!selectedDate) return 0;
    const betsForDate = modeBets.filter(bet => isSameDay(new Date(bet.placedAt), selectedDate));
    
    return betsForDate.reduce((acc, bet) => {
      if (bet.status === 'won') {
        return acc + (bet.potentialWinnings - bet.stake);
      }
      if (bet.status === 'lost') {
        return acc - bet.stake;
      }
      return acc;
    }, 0);
  }, [modeBets, selectedDate]);


  if (isUserLoading || !user) {
    return (
        <div className="flex flex-col items-center justify-center gap-4 text-center h-64">
            <Loader className="h-12 w-12 animate-spin text-primary" />
            <h2 className="text-xl font-semibold text-foreground">
                Loading...
            </h2>
            <p className="text-muted-foreground">
                Authenticating and fetching your picks.
            </p>
        </div>
    );
  }
  
  if (loading || !selectedDate) {
    return (
      <div className="p-4 md:p-8">
        <header className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <Ticket className="h-8 w-8 text-primary"/> My Picks
          </h1>
          <p className="text-muted-foreground">
            Track your active and settled bets here.
          </p>
        </header>
        <div className="flex items-center justify-center gap-4 mb-8">
            <Skeleton className="h-10 w-10" />
            <div className="w-48 text-center">
              <Skeleton className="h-8 w-3/4 mx-auto" />
              <Skeleton className="h-4 w-1/2 mx-auto mt-2" />
            </div>
            <Skeleton className="h-10 w-10" />
        </div>
        <div className="space-y-4">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8">
      <header className="mb-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-foreground flex items-center gap-2">
              <Ticket className="h-8 w-8 text-primary"/> My Picks
          </h1>
          <p className="text-muted-foreground">
            Track your active and settled bets here. Picks are graded automatically by the daily system engine.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex items-center bg-[#0f121b] border border-slate-800 rounded-lg p-0.5">
            <Link
              href="/my-picks"
              className="px-3 py-1 rounded-md text-xs font-semibold bg-indigo-600 text-white"
            >
              Picks
            </Link>
            <Link
              href="/stats"
              className="px-3 py-1 rounded-md text-xs font-medium text-slate-400 hover:text-white transition-colors"
            >
              Stats
            </Link>
          </div>
          <span
            className={cn(
              "text-xs inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-medium",
              isRealMoneyMode
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
                : "bg-indigo-500/10 border-indigo-500/30 text-indigo-300"
            )}
          >
            <span
              className={cn(
                "w-2 h-2 rounded-full",
                isRealMoneyMode ? "bg-emerald-400" : "bg-indigo-400"
              )}
            />
            {isRealMoneyMode ? 'Live Mode' : 'Simulation Mode'}
          </span>
        </div>
      </header>

       <div className="flex items-center justify-center gap-4 mb-8">
        <Button variant="outline" size="icon" onClick={() => setSelectedDate(subDays(selectedDate, 1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="text-center w-48">
            <h2 className="text-xl font-semibold">
              {format(selectedDate, 'MMM d, yyyy')}
            </h2>
            <p className={cn(
                "font-semibold text-sm tabular-nums",
                dailyNet > 0 ? "text-green-500" : dailyNet < 0 ? "text-destructive" : "text-muted-foreground"
            )}>
                {dailyNet > 0 ? '+' : ''}
                {isRealMoneyMode
                  ? `${dailyNet < 0 ? '-' : ''}$${Math.abs(dailyNet).toFixed(2)}`
                  : `${dailyNet.toFixed(2)} Coins`}
            </p>
        </div>
        <Button variant="outline" size="icon" onClick={() => setSelectedDate(addDays(selectedDate, 1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filteredBets.length === 0 ? (
            <Card className="col-span-full">
                <CardContent className="p-6 text-center text-muted-foreground">
                    {isRealMoneyMode
                      ? 'No live real-money picks logged for this date.'
                      : 'No simulation picks or slips for this date.'}
                </CardContent>
            </Card>
        ) : (
            filteredBets.map(bet => (
                <BetTicket
                  key={bet.id}
                  bet={bet}
                  isRealMoneyMode={isRealMoneyMode}
                  canDelete={!isRealMoneyMode && canDeleteSimBet(bet, nowMs)}
                  isDeleting={deletingBetId === bet.id}
                  onDelete={handleDeleteBet}
                />
            ))
        )}
      </div>
    </div>
  );
}
