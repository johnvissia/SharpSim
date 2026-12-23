'use client';

import { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDocs, limit, orderBy, query, where } from 'firebase/firestore';
import { useUser, useFirestore, useMemoFirebase, useDoc } from '@/firebase';
import { Skeleton } from '@/components/ui/skeleton';
import type { UserBet, SportName, UserProfile } from '@/lib/types';
import { PerformanceChart } from '@/components/dashboard/PerformanceChart';
import { cn } from '@/lib/utils';
import Link from 'next/link';
import Image from 'next/image';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';

type BreakdownStats = {
  wins: number;
  losses: number;
  pushes: number;
  pending: number;
  betCount: number;
  totalWagered: number;
  netProfit: number;
};

const LEAGUE_LOGOS: Record<string, string> = {
  NBA: 'https://a.espncdn.com/i/teamlogos/leagues/500/nba.png',
  NFL: 'https://a.espncdn.com/i/teamlogos/leagues/500/nfl.png',
  NHL: 'https://a.espncdn.com/i/teamlogos/leagues/500/nhl.png',
  MLB: 'https://a.espncdn.com/i/teamlogos/leagues/500/mlb.png',
  WNBA: 'https://a.espncdn.com/i/teamlogos/leagues/500/wnba.png',
  NCAAM: 'https://a.espncdn.com/redesign/assets/img/icons/NCAASports_MensBasketball.png',
  EPL: 'https://a.espncdn.com/i/leaguelogos/soccer/500-dark/23.png',
  UCL: 'https://a.espncdn.com/i/leaguelogos/soccer/500-dark/2.png',
  MLS: 'https://a.espncdn.com/i/leaguelogos/soccer/500-dark/19.png',
};

function formatCurrency(val: number, showPlus = false): string {
  const abs = Math.abs(val).toFixed(2);
  if (val < 0) return `-$${abs}`;
  if (val > 0 && showPlus) return `+$${abs}`;
  return `$${abs}`;
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

type StatsRange = '30d' | '90d' | 'recent';

const STATS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const STATS_RANGE_CONFIG: Record<StatsRange, { label: string; subtitle: string; days: number | null; maxDocs: number }> = {
  '30d': { label: '30D', subtitle: 'Last 30 days', days: 30, maxDocs: 250 },
  '90d': { label: '90D', subtitle: 'Last 90 days', days: 90, maxDocs: 500 },
  recent: { label: 'Max', subtitle: 'Last 500 bets', days: null, maxDocs: 500 },
};

function readStatsCache(key: string): UserBet[] | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { fetchedAt: number; bets: UserBet[] };
    if (!parsed || !Array.isArray(parsed.bets)) return null;
    if (Date.now() - parsed.fetchedAt > STATS_CACHE_TTL_MS) return null;
    return parsed.bets;
  } catch {
    return null;
  }
}

function writeStatsCache(key: string, bets: UserBet[]): void {
  try {
    sessionStorage.setItem(key, JSON.stringify({ fetchedAt: Date.now(), bets }));
  } catch {
    // Ignore storage quota errors
  }
}

export default function StatsPage() {
  const { user, isUserLoading } = useUser();
  const firestore = useFirestore();
  const [selectedSport, setSelectedSport] = useState<string>('ALL');
  const [range, setRange] = useState<StatsRange>('30d');
  const [bets, setBets] = useState<UserBet[] | null>(null);
  const [isLoadingBets, setIsLoadingBets] = useState(true);

  useEffect(() => {
    if (!user || !firestore) {
      setBets(null);
      setIsLoadingBets(false);
      return;
    }

    let cancelled = false;
    const cacheKey = `statloq:stats:${user.uid}:${range}`;
    const cached = readStatsCache(cacheKey);
    if (cached) {
      setBets(cached);
      setIsLoadingBets(false);
      return;
    }

    const cfg = STATS_RANGE_CONFIG[range];
    setIsLoadingBets(true);

    const betsRef = collection(firestore, 'users', user.uid, 'bets');
    const q = cfg.days !== null
      ? query(
          betsRef,
          where('placedAt', '>=', new Date(Date.now() - cfg.days * 24 * 60 * 60 * 1000).toISOString()),
          orderBy('placedAt', 'desc'),
          limit(cfg.maxDocs)
        )
      : query(betsRef, orderBy('placedAt', 'desc'), limit(cfg.maxDocs));

    getDocs(q)
      .then(snap => {
        if (cancelled) return;
        const rows = snap.docs.map(d => ({ ...(d.data() as UserBet), id: d.id }));
        writeStatsCache(cacheKey, rows);
        setBets(rows);
      })
      .catch(err => {
        console.error('[StatsPage] Failed to load bets:', err);
        if (!cancelled) setBets([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingBets(false);
      });

    return () => {
      cancelled = true;
    };
  }, [user, firestore, range]);

  // Dynamically build sport filter tabs from every sport present in the user's bets
  const availableSports = useMemo(() => {
    if (!bets || bets.length === 0) return [];
    const counts = new Map<string, number>();
    for (const bet of bets) {
      if (bet.betType === 'parlay' && Array.isArray(bet.legs) && bet.legs.length > 0) {
        const seen = new Set<string>();
        for (const leg of bet.legs) {
          const sp = leg.sport?.trim().toUpperCase();
          if (sp && !seen.has(sp)) {
            seen.add(sp);
            counts.set(sp, (counts.get(sp) || 0) + 1);
          }
        }
      } else {
        const sp = bet.sport?.trim().toUpperCase();
        if (sp) counts.set(sp, (counts.get(sp) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([sp]) => sp);
  }, [bets]);

  const activeSportFilter =
    selectedSport === 'ALL' || availableSports.includes(selectedSport) ? selectedSport : 'ALL';

  const displayBets = useMemo(() => {
    if (!bets) return [];
    if (activeSportFilter === 'ALL') return bets;
    return bets.filter(b => {
      if (b.betType === 'parlay') {
        return b.legs?.some(l => l.sport?.toUpperCase() === activeSportFilter);
      }
      return b.sport?.toUpperCase() === activeSportFilter;
    });
  }, [bets, activeSportFilter]);

  const userProfileRef = useMemoFirebase(
    () => (user && firestore ? doc(firestore, 'users', user.uid) : null),
    [user, firestore]
  );
  const { data: userProfile, isLoading: isProfileLoading } = useDoc<UserProfile>(userProfileRef);

  const loading = isUserLoading || isLoadingBets || isProfileLoading;

  const stats = useMemo(() => {
    const initialBreakdownStats = (): BreakdownStats => ({
      wins: 0,
      losses: 0,
      pushes: 0,
      pending: 0,
      betCount: 0,
      totalWagered: 0,
      netProfit: 0,
    });

    const overall = {
      wins: 0,
      losses: 0,
      pushes: 0,
      pending: 0,
      totalBets: 0,
      totalWagered: 0,
      netProfit: 0,
      activeStake: 0,
    };
    const breakdown: Record<string, BreakdownStats> = {};

    if (!displayBets || displayBets.length === 0) {
      return { overall, breakdown, winPercentage: 0, roiPercentage: 0, settledCount: 0 };
    }

    overall.totalBets = displayBets.length;

    for (const bet of displayBets) {
      if (bet.status !== 'pending' && bet.status !== 'push') {
        overall.totalWagered += bet.stake;
      }

      if (bet.status === 'won') {
        overall.wins++;
        overall.netProfit += bet.potentialWinnings - bet.stake;
      } else if (bet.status === 'lost') {
        overall.losses++;
        overall.netProfit -= bet.stake;
      } else if (bet.status === 'push') {
        overall.pushes++;
      } else {
        overall.pending++;
        overall.activeStake += bet.stake;
      }

      if (bet.betType === 'parlay') {
        const involvedSports = new Set<SportName>();
        if (bet.legs) {
          bet.legs.forEach(leg => {
            if (leg.sport) involvedSports.add(leg.sport);
          });
        }

        if (involvedSports.size > 0) {
          const profit =
            bet.status === 'won'
              ? bet.potentialWinnings - bet.stake
              : bet.status === 'lost'
                ? -bet.stake
                : 0;
          const profitPerSport = profit / involvedSports.size;
          const wagerPerSport = bet.stake / involvedSports.size;

          involvedSports.forEach(sport => {
            if (!breakdown[sport]) {
              breakdown[sport] = initialBreakdownStats();
            }
            const sportStats = breakdown[sport]!;
            sportStats.betCount++;

            if (bet.status !== 'pending' && bet.status !== 'push') {
              sportStats.totalWagered += wagerPerSport;
            }
            sportStats.netProfit += profitPerSport;

            switch (bet.status) {
              case 'won':
                sportStats.wins++;
                break;
              case 'lost':
                sportStats.losses++;
                break;
              case 'push':
                sportStats.pushes++;
                break;
              case 'pending':
                sportStats.pending++;
                break;
            }
          });
        }
      } else {
        const sport = bet.sport;
        if (!breakdown[sport]) {
          breakdown[sport] = initialBreakdownStats();
        }
        const sportStats = breakdown[sport]!;

        sportStats.betCount++;
        if (bet.status !== 'pending' && bet.status !== 'push') {
          sportStats.totalWagered += bet.stake;
        }

        switch (bet.status) {
          case 'won':
            sportStats.wins++;
            sportStats.netProfit += bet.potentialWinnings - bet.stake;
            break;
          case 'lost':
            sportStats.losses++;
            sportStats.netProfit -= bet.stake;
            break;
          case 'push':
            sportStats.pushes++;
            break;
          case 'pending':
            sportStats.pending++;
            break;
        }
      }
    }

    const settledCount = overall.wins + overall.losses;
    const winPercentage = settledCount > 0 ? (overall.wins / settledCount) * 100 : 0;
    const roiPercentage = overall.totalWagered > 0 ? (overall.netProfit / overall.totalWagered) * 100 : 0;

    return { overall, breakdown, winPercentage, roiPercentage, settledCount };
  }, [displayBets]);

  const chartData = useMemo(() => {
    if (!displayBets) return [];

    const settledBets = displayBets
      .filter(bet => bet.status === 'won' || bet.status === 'lost')
      .sort((a, b) => new Date(a.placedAt).getTime() - new Date(b.placedAt).getTime());

    const dailyMap = new Map<string, number>();
    settledBets.forEach(bet => {
      const date = new Date(bet.placedAt).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
      const profit = bet.status === 'won' ? bet.potentialWinnings - bet.stake : -bet.stake;
      dailyMap.set(date, (dailyMap.get(date) || 0) + profit);
    });

    let cumulative = 0;
    return Array.from(dailyMap.entries()).map(([date, dailyProfit]) => {
      cumulative += dailyProfit;
      return { date, units: Number(cumulative.toFixed(2)) };
    });
  }, [displayBets]);

  const sortedBreakdown = useMemo(() => {
    return Object.entries(stats.breakdown).sort(([, a], [, b]) => {
      if (!a || !b) return 0;
      if (b.betCount !== a.betCount) return b.betCount - a.betCount;
      return b.netProfit - a.netProfit;
    });
  }, [stats.breakdown]);

  const sortedPreferences = useMemo(() => {
    if (!userProfile?.preferences) return null;
    const p = userProfile.preferences;
    // Recursively flatten legacy nested objects (e.g. dotted names like "J.J. McCarthy"
    // accidentally stored as { J: { J: { " McCarthy": 1 } } }) and only keep numeric counts.
    const flattenCounts = (
      record: Record<string, unknown> = {},
      prefix = '',
      out: Record<string, number> = {}
    ) => {
      for (const [k, v] of Object.entries(record)) {
        const fullKey = prefix ? `${prefix}.${k}` : k;
        if (typeof v === 'number' && Number.isFinite(v)) {
          out[fullKey] = (out[fullKey] || 0) + v;
        } else if (v && typeof v === 'object' && !Array.isArray(v)) {
          flattenCounts(v as Record<string, unknown>, fullKey, out);
        }
      }
      return out;
    };
    const sortRecord = (record: Record<string, unknown> = {}) =>
      Object.entries(flattenCounts(record))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5);

    return {
      sports: sortRecord(p.sports),
      betTypes: sortRecord(p.betTypes),
      teams: sortRecord(p.teams),
      players: sortRecord(p.players),
      conferences: sortRecord(p.conferences),
    };
  }, [userProfile]);

  const recordText =
    stats.overall.pushes > 0
      ? `${stats.overall.wins}W - ${stats.overall.losses}L - ${stats.overall.pushes}P`
      : `${stats.overall.wins}W - ${stats.overall.losses}L`;

  const hasAnyPreferences = Boolean(
    sortedPreferences &&
      (sortedPreferences.teams.length > 0 ||
        sortedPreferences.players.length > 0 ||
        sortedPreferences.betTypes.length > 0 ||
        sortedPreferences.conferences.length > 0)
  );

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl space-y-5 p-4 md:p-8">
        <Skeleton className="h-9 w-48" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Skeleton className="h-80 w-full rounded-xl lg:col-span-2" />
          <Skeleton className="h-80 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto min-h-screen max-w-7xl p-4 md:p-8">
      {/* Header */}
      <header className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-50 md:text-3xl">
          My Stats
        </h1>
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-white/10 bg-[#0d111a] p-0.5">
            {(['30d', '90d', 'recent'] as StatsRange[]).map(r => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={cn(
                  'rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                  range === r
                    ? 'bg-white/10 font-semibold text-white'
                    : 'text-slate-400 hover:text-slate-100'
                )}
              >
                {STATS_RANGE_CONFIG[r].label}
              </button>
            ))}
          </div>
          <div className="inline-flex items-center rounded-lg border border-white/10 bg-[#0d111a] p-0.5">
            <Link
              href="/my-picks"
              className="rounded-md px-3.5 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-slate-100"
            >
              Picks
            </Link>
            <Link
              href="/stats"
              className="rounded-md bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-white"
            >
              Stats
            </Link>
          </div>
        </div>
      </header>

      {/* Dynamic Sport Filter Pills */}
      <div className="mb-5 flex items-center gap-1.5 overflow-x-auto pb-1">
        {['ALL', ...availableSports].map(sport => {
          const isActive = activeSportFilter === sport;
          return (
            <button
              key={sport}
              type="button"
              onClick={() => setSelectedSport(sport)}
              className={cn(
                'shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors',
                isActive
                  ? 'border-white/20 bg-white text-slate-950 font-semibold'
                  : 'border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/20 hover:text-slate-100'
              )}
            >
              {sport === 'ALL' ? 'All Sports' : sport}
            </button>
          );
        })}
      </div>

      {/* KPI Row */}
      <section className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <div className="rounded-xl border border-white/10 bg-[#0d111a] px-4 py-4 md:px-5">
          <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Net Profit
          </span>
          <div
            className={cn(
              'mt-1.5 text-2xl font-semibold tracking-tight tabular-nums md:text-[26px]',
              stats.overall.netProfit > 0
                ? 'text-emerald-400'
                : stats.overall.netProfit < 0
                  ? 'text-rose-400'
                  : 'text-slate-100'
            )}
          >
            {formatCurrency(stats.overall.netProfit, true)}
          </div>
          <span className="mt-1 block text-xs text-slate-500">
            {activeSportFilter === 'ALL'
              ? STATS_RANGE_CONFIG[range].subtitle
              : `${activeSportFilter} · ${STATS_RANGE_CONFIG[range].label}`}
          </span>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#0d111a] px-4 py-4 md:px-5">
          <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            ROI
          </span>
          <div
            className={cn(
              'mt-1.5 text-2xl font-semibold tracking-tight tabular-nums md:text-[26px]',
              stats.roiPercentage > 0
                ? 'text-emerald-400'
                : stats.roiPercentage < 0
                  ? 'text-rose-400'
                  : 'text-slate-100'
            )}
          >
            {stats.roiPercentage > 0 ? '+' : ''}
            {stats.roiPercentage.toFixed(1)}%
          </div>
          <span className="mt-1 block text-xs text-slate-500 tabular-nums">
            {pluralize(stats.settledCount, 'settled bet')}
          </span>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#0d111a] px-4 py-4 md:px-5">
          <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Win Rate
          </span>
          <div className="mt-1.5 text-2xl font-semibold tracking-tight text-slate-100 tabular-nums md:text-[26px]">
            {stats.winPercentage.toFixed(1)}%
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className={cn(
                'h-full rounded-full transition-all',
                stats.winPercentage >= 50 ? 'bg-emerald-400' : 'bg-rose-400'
              )}
              style={{ width: `${Math.min(100, Math.max(0, stats.winPercentage))}%` }}
            />
          </div>
          <span className="mt-1.5 block text-xs text-slate-500 tabular-nums">{recordText}</span>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#0d111a] px-4 py-4 md:px-5">
          <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Open Bets
          </span>
          <div className="mt-1.5 text-2xl font-semibold tracking-tight text-slate-100 tabular-nums md:text-[26px]">
            {formatCurrency(stats.overall.activeStake)}
          </div>
          <span className="mt-1 block text-xs text-slate-500 tabular-nums">
            {pluralize(stats.overall.pending, 'pending bet')}
          </span>
        </div>
      </section>

      {/* Chart + Betting Habits */}
      <section className="mb-5 grid grid-cols-1 items-stretch gap-4 lg:grid-cols-3">
        <div className="flex flex-col rounded-xl border border-white/10 bg-[#0d111a] p-5 lg:col-span-2">
          <h2 className="mb-4 text-sm font-semibold text-slate-100">Profit Over Time</h2>
          <div className="flex-1 min-h-[280px]">
            <PerformanceChart data={chartData} />
          </div>
        </div>

        <div className="flex flex-col rounded-xl border border-white/10 bg-[#0d111a] p-5">
          <h2 className="mb-2 text-sm font-semibold text-slate-100">Your Betting Habits</h2>
          <div className="flex-1 overflow-y-auto">
            {!hasAnyPreferences ? (
              <p className="py-6 text-sm text-slate-500">No betting history yet.</p>
            ) : (
              <Accordion type="multiple" defaultValue={['teams']} className="w-full">
                {sortedPreferences!.teams.length > 0 && (
                  <AccordionItem value="teams" className="border-white/10">
                    <AccordionTrigger className="py-3 text-xs font-semibold uppercase tracking-wider text-slate-300 hover:text-white hover:no-underline">
                      Most Bet Teams
                    </AccordionTrigger>
                    <AccordionContent className="pb-2">
                      <ul className="divide-y divide-white/10">
                        {sortedPreferences!.teams.map(([team, count]) => (
                          <li
                            key={team}
                            className="flex items-center justify-between gap-3 py-2.5 text-sm"
                          >
                            <span className="truncate font-medium text-slate-200">{team}</span>
                            <span className="shrink-0 text-xs font-medium text-slate-400 tabular-nums">
                              {pluralize(count, 'bet')}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </AccordionContent>
                  </AccordionItem>
                )}

                {sortedPreferences!.players.length > 0 && (
                  <AccordionItem value="players" className="border-white/10">
                    <AccordionTrigger className="py-3 text-xs font-semibold uppercase tracking-wider text-slate-300 hover:text-white hover:no-underline">
                      Favorite Players
                    </AccordionTrigger>
                    <AccordionContent className="pb-2">
                      <ul className="divide-y divide-white/10">
                        {sortedPreferences!.players.map(([player, count]) => (
                          <li
                            key={player}
                            className="flex items-center justify-between gap-3 py-2.5 text-sm"
                          >
                            <span className="truncate font-medium text-slate-200">{player}</span>
                            <span className="shrink-0 text-xs font-medium text-slate-400 tabular-nums">
                              {pluralize(count, 'bet')}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </AccordionContent>
                  </AccordionItem>
                )}

                {sortedPreferences!.betTypes.length > 0 && (
                  <AccordionItem value="betTypes" className="border-white/10">
                    <AccordionTrigger className="py-3 text-xs font-semibold uppercase tracking-wider text-slate-300 hover:text-white hover:no-underline">
                      Preferred Markets
                    </AccordionTrigger>
                    <AccordionContent className="pb-2">
                      <ul className="divide-y divide-white/10">
                        {sortedPreferences!.betTypes.map(([type, count]) => (
                          <li
                            key={type}
                            className="flex items-center justify-between gap-3 py-2.5 text-sm"
                          >
                            <span className="truncate font-medium capitalize text-slate-200">
                              {type.replace(/_/g, ' ')}
                            </span>
                            <span className="shrink-0 text-xs font-medium text-slate-400 tabular-nums">
                              {pluralize(count, 'bet')}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </AccordionContent>
                  </AccordionItem>
                )}

                {sortedPreferences!.conferences.length > 0 && (
                  <AccordionItem value="conferences" className="border-b-0">
                    <AccordionTrigger className="py-3 text-xs font-semibold uppercase tracking-wider text-slate-300 hover:text-white hover:no-underline">
                      Top Conferences
                    </AccordionTrigger>
                    <AccordionContent className="pb-2">
                      <ul className="divide-y divide-white/10">
                        {sortedPreferences!.conferences.map(([conf, count]) => (
                          <li
                            key={conf}
                            className="flex items-center justify-between gap-3 py-2.5 text-sm"
                          >
                            <span className="truncate font-medium text-slate-200">{conf}</span>
                            <span className="shrink-0 text-xs font-medium text-slate-400 tabular-nums">
                              {pluralize(count, 'bet')}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </AccordionContent>
                  </AccordionItem>
                )}
              </Accordion>
            )}
          </div>
        </div>
      </section>

      {/* Performance by Sport Table */}
      <section className="overflow-hidden rounded-xl border border-white/10 bg-[#0d111a]">
        <div className="border-b border-white/10 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-100">Performance by Sport</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-white/10 bg-white/[0.02] text-[11px] font-medium uppercase tracking-wide text-slate-400">
                <th className="px-5 py-2.5">Sport</th>
                <th className="px-5 py-2.5 text-right">Bets</th>
                <th className="px-5 py-2.5 text-right">Win Rate</th>
                <th className="px-5 py-2.5 text-right">Avg Stake</th>
                <th className="px-5 py-2.5 text-right">ROI</th>
                <th className="px-5 py-2.5 text-right">Profit / Loss</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10 text-sm">
              {sortedBreakdown.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-slate-500">
                    No settled bets to display.
                  </td>
                </tr>
              ) : (
                sortedBreakdown.map(([sport, sportStats]) => {
                  if (!sportStats) return null;
                  const settledCount = sportStats.wins + sportStats.losses;
                  const winRate = settledCount > 0 ? (sportStats.wins / settledCount) * 100 : 0;
                  const avgStake =
                    settledCount > 0
                      ? sportStats.totalWagered / settledCount
                      : sportStats.betCount > 0
                        ? sportStats.totalWagered / sportStats.betCount
                        : 0;
                  const roi =
                    sportStats.totalWagered > 0
                      ? (sportStats.netProfit / sportStats.totalWagered) * 100
                      : 0;

                  return (
                    <tr
                      key={sport}
                      className="transition-colors hover:bg-white/[0.03]"
                    >
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2.5">
                          {LEAGUE_LOGOS[sport.toUpperCase()] && (
                            <Image
                              src={LEAGUE_LOGOS[sport.toUpperCase()]}
                              alt={`${sport} logo`}
                              width={20}
                              height={20}
                              unoptimized
                              className="h-5 w-5 shrink-0 object-contain"
                            />
                          )}
                          <span className="font-semibold text-slate-100">{sport}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-right text-slate-400 tabular-nums">
                        {sportStats.betCount}
                      </td>
                      <td className="px-5 py-3 text-right tabular-nums">
                        <div className="inline-flex items-center justify-end gap-2.5">
                          <div className="h-1 w-14 overflow-hidden rounded-full bg-white/10">
                            <div
                              className={cn(
                                'h-full rounded-full',
                                settledCount === 0
                                  ? 'bg-slate-500'
                                  : winRate >= 50
                                    ? 'bg-emerald-400'
                                    : 'bg-rose-400'
                              )}
                              style={{ width: `${Math.min(100, Math.max(0, winRate))}%` }}
                            />
                          </div>
                          <span className="w-11 text-right text-slate-300">
                            {winRate.toFixed(1)}%
                          </span>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-right text-slate-400 tabular-nums">
                        {formatCurrency(avgStake)}
                      </td>
                      <td className="px-5 py-3 text-right tabular-nums">
                        <span
                          className={cn(
                            'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium',
                            roi > 0
                              ? 'bg-emerald-500/10 text-emerald-400'
                              : roi < 0
                                ? 'bg-rose-500/10 text-rose-400'
                                : 'bg-white/5 text-slate-400'
                          )}
                        >
                          {roi > 0 ? '+' : ''}
                          {roi.toFixed(1)}%
                        </span>
                      </td>
                      <td
                        className={cn(
                          'px-5 py-3 text-right font-semibold tabular-nums',
                          sportStats.netProfit > 0
                            ? 'text-emerald-400'
                            : sportStats.netProfit < 0
                              ? 'text-rose-400'
                              : 'text-slate-400'
                        )}
                      >
                        {formatCurrency(sportStats.netProfit, true)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
