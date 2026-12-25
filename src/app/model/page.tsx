'use client';

import { Fragment, Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { Game } from '@/lib/types';
import {
  ChevronDown,
  Lock,
  Plus,
  Check,
  Loader2,
  Calculator,
} from 'lucide-react';
import { normalizeTeamName } from '@/lib/team-names';
import { GameDetailSheet } from '@/components/dashboard/GameDetailSheet';
import { ProLockGate } from '@/components/shared/ProLockGate';
import { useProAccess } from '@/hooks/use-pro-access';
import { useBetSlip } from '@/context/BetSlipContext';
import { useToast } from '@/hooks/use-toast';

type SupportedSport = 'NFL' | 'NBA' | 'MLB' | 'NCAAM' | 'UCL' | 'EPL' | 'NHL';

interface InjuryItem {
  name: string;
  status: string;
  impact?: string;
  detail?: string;
}

interface PredictionResult {
  game: Game;
  prediction: any;
}

const sportsList: SupportedSport[] = ['NFL', 'NBA', 'MLB', 'NCAAM', 'UCL', 'EPL', 'NHL'];

function normTeamKey(name: string): string {
  return normalizeTeamName(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function getTeamAbbrShort(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].slice(0, 3).toUpperCase();
  return parts[0].slice(0, 3).toUpperCase();
}

function formatLine(val: number | null | undefined, decimals = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (val === 0) return 'EVEN';
  const num = decimals
    ? Number(val).toFixed(1)
    : Number.isInteger(val)
      ? String(val)
      : Number(val).toFixed(1);
  return val > 0 ? `+${num}` : `${num}`;
}

function formatGameStart(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isTomorrow = d.toDateString() === tomorrow.toDateString();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (isToday) return `Today, ${time}`;
  if (isTomorrow) return `Tomorrow, ${time}`;
  return `${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}

function isHealthyEntry(item: InjuryItem): boolean {
  const status = (item.status || '').toLowerCase();
  const impact = (item.impact || '').toLowerCase();
  return status === 'healthy' || status === 'active' || impact === 'starting qb';
}

function injuryPriority(status: string): number {
  const s = (status || '').toLowerCase();
  if (s === 'out') return 0;
  if (s.includes('doubtful')) return 1;
  if (s.includes('questionable')) return 2;
  if (s.includes('day-to-day') || s.includes('dtd')) return 3;
  if (s.includes('injured reserve') || s === 'ir') return 4;
  return 5;
}

function extractRealInjuries(
  item: PredictionResult,
  liveInjuriesMap: Record<string, InjuryItem[]>
): Array<InjuryItem & { team: string }> {
  const awayKey = normTeamKey(item.game.awayTeam.name);
  const homeKey = normTeamKey(item.game.homeTeam.name);
  const awayRawKey = item.game.awayTeam.name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const homeRawKey = item.game.homeTeam.name.toLowerCase().replace(/[^a-z0-9]/g, '');

  const liveAway = liveInjuriesMap[awayKey] || liveInjuriesMap[awayRawKey] || [];
  const liveHome = liveInjuriesMap[homeKey] || liveInjuriesMap[homeRawKey] || [];

  const modelInj = item.prediction?.injuries || { home: [], away: [] };
  const modelAway: InjuryItem[] = Array.isArray(modelInj.away) ? modelInj.away : [];
  const modelHome: InjuryItem[] = Array.isArray(modelInj.home) ? modelInj.home : [];

  const pickList = (live: InjuryItem[], model: InjuryItem[], team: string) =>
    (live.length > 0 ? live : model)
      .filter(i => !isHealthyEntry(i))
      .map(i => ({ ...i, team }));

  return [
    ...pickList(liveAway, modelAway, item.game.awayTeam.name),
    ...pickList(liveHome, modelHome, item.game.homeTeam.name),
  ].sort((a, b) => injuryPriority(a.status) - injuryPriority(b.status));
}

function ModelPageContent() {
  const searchParams = useSearchParams();
  const sportQuery = searchParams?.get('sport')?.toUpperCase() as SupportedSport | undefined;
  const initialSport: SupportedSport =
    sportQuery && sportsList.includes(sportQuery) ? sportQuery : 'NFL';

  const { addPick, picks } = useBetSlip();
  const { toast } = useToast();

  const [selectedSport, setSelectedSport] = useState<SupportedSport>(initialSport);
  const [rankedPredictions, setRankedPredictions] = useState<PredictionResult[]>([]);
  const [liveInjuriesMap, setLiveInjuriesMap] = useState<Record<string, InjuryItem[]>>({});
  const [loading, setLoading] = useState(true);
  const [hideLocked, setHideLocked] = useState(true);
  const [expandedGameId, setExpandedGameId] = useState<string | null>(null);
  const [expandedInjuriesIds, setExpandedInjuriesIds] = useState<Set<string>>(() => new Set());
  const [detailItem, setDetailItem] = useState<PredictionResult | null>(null);

  useEffect(() => {
    if (sportQuery === 'UCL') {
      window.location.replace('/soccer-cl');
      return;
    }
    if (sportQuery === 'EPL') {
      window.location.replace('/soccer-pl');
      return;
    }
    if (sportQuery && sportsList.includes(sportQuery) && sportQuery !== selectedSport) {
      setSelectedSport(sportQuery);
    }
  }, [sportQuery, selectedSport]);

  const { isPro, isLoading: isProLoading, user } = useProAccess();

  useEffect(() => {
    let cancelled = false;

    async function initModelPage() {
      if (isProLoading || !isPro) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setRankedPredictions([]);
      setExpandedGameId(null);
      setExpandedInjuriesIds(new Set());

      if (selectedSport === 'NHL') {
        setLoading(false);
        return;
      }

      try {
        const token = user ? await user.getIdToken().catch(() => null) : null;
        const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
        const [dashRes, modelDataRes, injuriesRes] = await Promise.all([
          fetch('/api/dashboard', { headers: authHeaders }).catch(() => null),
          fetch('/api/model-data', { headers: authHeaders }).catch(() => null),
          ['NBA', 'NFL', 'MLB', 'NHL'].includes(selectedSport)
            ? fetch(`/api/live-injuries?sport=${selectedSport}`).catch(() => null)
            : Promise.resolve(null),
        ]);

        const dashJson = dashRes && dashRes.ok ? await dashRes.json().catch(() => ({})) : {};
        const modelJson = modelDataRes && modelDataRes.ok ? await modelDataRes.json().catch(() => ({})) : {};
        const injuriesJson = injuriesRes && injuriesRes.ok ? await injuriesRes.json().catch(() => ({})) : {};

        if (!cancelled) {
          setLiveInjuriesMap(injuriesJson.injuriesByTeam || {});
        }

        const allGames: Game[] = Array.isArray(dashJson.games) ? dashJson.games : [];
        const dailyGames: any[] = Array.isArray(modelJson.dailyGames) ? modelJson.dailyGames : [];
        const predictions: any[] = Array.isArray(modelJson.predictions) ? modelJson.predictions : [];

        const lockedPredictionsMap = new Map(predictions.map((p: any) => [p.gameId || p.id, p]));

        const now = new Date();
        const formatNyDate = (date: Date) => {
          const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).formatToParts(date);
          return `${parts.find(p => p.type === 'year')?.value}-${parts.find(p => p.type === 'month')?.value}-${parts.find(p => p.type === 'day')?.value}`;
        };
        const todayNy = formatNyDate(now);

        const sportGames = allGames.filter(g => g.sport === selectedSport);
        const todayGames = sportGames.filter(g => {
          const gameNy = formatNyDate(new Date(g.startTime));
          const gameTime = new Date(g.startTime).getTime();
          const staleCutoff = now.getTime() - 4 * 60 * 60 * 1000;
          if (g.statusState === 'post' && gameTime < staleCutoff) return false;
          return gameNy === todayNy || g.statusState === 'in';
        });

        const filteredGames =
          todayGames.length > 0
            ? todayGames
            : sportGames.filter(g => {
                const gameTime = new Date(g.startTime).getTime();
                const timeUntilStart = gameTime - now.getTime();
                if (timeUntilStart > 24 * 60 * 60 * 1000 && g.statusState !== 'in') return false;
                if (gameTime < now.getTime() - 4 * 60 * 60 * 1000) return false;
                return true;
              });

        const predictPromises = filteredGames.map(async game => {
          const gameTime = new Date(game.startTime).getTime();
          const isLocked =
            gameTime - Date.now() <= 15 * 60 * 1000 ||
            game.statusState === 'in' ||
            game.statusState === 'post';

          if (lockedPredictionsMap.has(game.id)) {
            return {
              game,
              prediction: {
                prediction: lockedPredictionsMap.get(game.id),
                isLocked: true,
              },
            };
          }

          const hName = normalizeTeamName(game.homeTeam.name);
          const aName = normalizeTeamName(game.awayTeam.name);

          let spreadPoints =
            typeof game.odds?.spread?.points === 'number' && Math.abs(game.odds.spread.points) <= 50
              ? game.odds.spread.points
              : 0;

          if (spreadPoints === 0) {
            const dg = dailyGames.find(
              (d: any) =>
                normalizeTeamName(d.homeTeam) === hName && normalizeTeamName(d.awayTeam) === aName
            );
            if (dg?.bookmakerOdds?.[0]) {
              try {
                const bookmaker = JSON.parse(dg.bookmakerOdds[0]);
                const sm = bookmaker.markets?.find((m: any) => m.key === 'spreads');
                spreadPoints =
                  sm?.outcomes?.find((o: any) => normalizeTeamName(o.name) === hName)?.point || 0;
              } catch {
                // Keep 0
              }
            }
          }

          let endpoint = '/api/predict-game';
          if (selectedSport === 'NFL') endpoint = '/api/predict-nfl';
          else if (selectedSport === 'NCAAM') endpoint = '/api/predict-ncaam';
          else if (selectedSport === 'MLB') endpoint = '/api/predict-mlb';
          else if (selectedSport === 'UCL') endpoint = '/api/predict-soccer?league=UCL';
          else if (selectedSport === 'EPL') endpoint = '/api/predict-soccer?league=EPL';

          const paramChar = endpoint.includes('?') ? '&' : '?';

          try {
            const res = await fetch(
              `${endpoint}${paramChar}home=${encodeURIComponent(hName)}&away=${encodeURIComponent(aName)}&marketSpread=${spreadPoints}`,
              { headers: authHeaders }
            );
            const json = await res.json();

            if (res.ok) {
              const predPayload = json.prediction
                ? json
                : {
                    prediction: {
                      projectedSpread:
                        json.projectedSpread ??
                        (json.predictedMargin !== undefined ? -json.predictedMargin : 0),
                      recommendedSide: json.recommendedSide ?? json.modelPick ?? null,
                      marketSpread: json.marketSpread ?? spreadPoints,
                      zScore: json.zScore ?? 0,
                      betSignal: json.betSignal ?? 'No Play',
                      confidence: json.confidence ?? 'Medium',
                    },
                    ...json,
                  };

              return {
                game,
                prediction: {
                  ...predPayload,
                  isLocked,
                },
              };
            }
          } catch {
            // Skip failed prediction
          }
          return null;
        });

        const results = await Promise.all(predictPromises);
        if (cancelled) return;

        // Sort unlocked actionable picks to the top (by edge/z-score desc); locked games fall to the bottom
        const validResults = (results.filter(Boolean) as PredictionResult[]).sort((a, b) => {
          const aLocked = Boolean(a.prediction?.isLocked);
          const bLocked = Boolean(b.prediction?.isLocked);
          if (aLocked !== bLocked) return aLocked ? 1 : -1;
          const zA = Math.abs(a.prediction?.prediction?.zScore || 0);
          const zB = Math.abs(b.prediction?.prediction?.zScore || 0);
          return zB - zA;
        });

        const seenTeams = new Set<string>();
        const uniquePredictions: PredictionResult[] = [];
        for (const r of validResults) {
          const home = r.game.homeTeam.name;
          const away = r.game.awayTeam.name;
          if (!seenTeams.has(home) && !seenTeams.has(away)) {
            seenTeams.add(home);
            seenTeams.add(away);
            uniquePredictions.push(r);
          }
        }

        const hasUpcoming = uniquePredictions.some(r => !r.prediction?.isLocked);
        setHideLocked(hasUpcoming);
        setRankedPredictions(uniquePredictions);
      } catch (e) {
        console.error('[ModelPage] Load error:', e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    initModelPage();
    return () => {
      cancelled = true;
    };
  }, [selectedSport, isPro, isProLoading, user]);

  const lockedCount = useMemo(
    () => rankedPredictions.filter(r => Boolean(r.prediction?.isLocked)).length,
    [rankedPredictions]
  );

  const visiblePredictions = useMemo(
    () => (hideLocked ? rankedPredictions.filter(r => !r.prediction?.isLocked) : rankedPredictions),
    [rankedPredictions, hideLocked]
  );

  const toggleShowAllInjuries = (gameId: string) => {
    setExpandedInjuriesIds(prev => {
      const next = new Set(prev);
      if (next.has(gameId)) next.delete(gameId);
      else next.add(gameId);
      return next;
    });
  };

  const handleAddToSlip = (
    item: PredictionResult,
    pickTeam: string,
    pickSpread: number,
    isHomePick: boolean
  ) => {
    const marketId = `${item.game.oddsApiId || item.game.id}_spread`;
    const odds = isHomePick ? item.game.odds?.spread?.home || -110 : item.game.odds?.spread?.away || -110;
    const lineStr = pickSpread === 0 ? '0' : pickSpread > 0 ? `+${pickSpread}` : `${pickSpread}`;

    addPick({
      game: {
        id: item.game.id,
        oddsApiId: item.game.oddsApiId || item.game.id,
        sport: item.game.sport,
        startTime: item.game.startTime,
        homeTeam: item.game.homeTeam,
        awayTeam: item.game.awayTeam,
      },
      pick: `${pickTeam} ${lineStr}`,
      odds,
      betType: 'spread',
      marketId,
    });

    toast({
      title: 'Slip Updated',
      description: `${pickTeam} ${formatLine(pickSpread)}`,
    });
  };

  return (
    <div className="container mx-auto p-4 md:p-6 max-w-5xl space-y-4">
      {/* Clean Single Header Row: Title | Sport Tabs + Hide Locked Toggle */}
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
        <h1 className="text-xl font-bold tracking-tight text-white shrink-0">Model Rankings</h1>

        <div className="flex items-center gap-3 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="inline-flex items-center bg-[#0f121b] p-0.5 rounded-lg border border-slate-800/90 shrink-0">
            {sportsList.map(sport => {
              const active = selectedSport === sport;
              return (
                <button
                  key={sport}
                  type="button"
                  onClick={() => {
                    if (sport === 'UCL') {
                      window.location.href = '/soccer-cl';
                      return;
                    }
                    if (sport === 'EPL') {
                      window.location.href = '/soccer-pl';
                      return;
                    }
                    setSelectedSport(sport);
                    window.history.replaceState(null, '', `/model?sport=${sport}`);
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                    active ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {sport}
                </button>
              );
            })}
          </div>

          {selectedSport !== 'NHL' && lockedCount > 0 && (
            <button
              type="button"
              onClick={() => setHideLocked(v => !v)}
              aria-pressed={hideLocked}
              className={`h-[34px] px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                hideLocked
                  ? 'bg-indigo-600/15 border-indigo-500/60 text-indigo-200'
                  : 'bg-[#0f121b] border-slate-800/90 text-slate-400 hover:text-slate-200 hover:border-slate-700'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full transition-colors ${
                  hideLocked ? 'bg-indigo-400' : 'bg-slate-600'
                }`}
              />
              <span>Hide Locked</span>
            </button>
          )}
        </div>
      </header>

      {/* Content */}
      {selectedSport === 'NHL' ? (
        <div className="rounded-xl border border-slate-800/90 bg-[#0f121b] py-16 px-6 text-center space-y-2">
          <h2 className="text-base font-semibold text-white">NHL Model Coming Soon</h2>
          <p className="text-xs text-slate-500">Active models: NFL, NBA, MLB, NCAAM, EPL, UCL.</p>
        </div>
      ) : loading ? (
        <div className="rounded-xl border border-slate-800/90 bg-[#0f121b] py-16 flex items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          <span>Loading {selectedSport} games...</span>
        </div>
      ) : visiblePredictions.length === 0 ? (
        <div className="rounded-xl border border-slate-800/90 bg-[#0f121b] py-14 px-6 text-center space-y-3">
          <p className="text-xs text-slate-400">
            {hideLocked && lockedCount > 0
              ? `All ${lockedCount} ${selectedSport} game${lockedCount === 1 ? ' is' : 's are'} locked.`
              : `No ${selectedSport} games found for analysis.`}
          </p>
          {hideLocked && lockedCount > 0 && (
            <button
              type="button"
              onClick={() => setHideLocked(false)}
              className="h-8 px-3 rounded-lg border border-slate-700 bg-[#141824] hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors"
            >
              Show Locked Games
            </button>
          )}
        </div>
      ) : (
        /* Tight 5-Column Plain-English Table */
        <div className="rounded-xl border border-slate-800/90 bg-[#0f121b] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#121622] border-b border-slate-800/80 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 pl-4 pr-3">Matchup</th>
                  <th className="py-2.5 px-3">Model Pick</th>
                  <th className="py-2.5 px-3">Vegas vs. Model</th>
                  <th className="py-2.5 px-3 text-right">Edge</th>
                  <th className="py-2.5 pl-3 pr-4 text-right w-32">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {visiblePredictions.map(item => {
                  const pred = item.prediction?.prediction || {};
                  const comps = item.prediction?.components;
                  const isHomePick = pred.recommendedSide === item.game.homeTeam.name;
                  const isAwayPick = pred.recommendedSide === item.game.awayTeam.name;
                  const hasPick = Boolean(pred.recommendedSide && (isHomePick || isAwayPick));
                  const isLocked = Boolean(item.prediction?.isLocked);

                  const marketSpread = pred.marketSpread;
                  const projectedSpread = pred.projectedSpread;
                  const hasMarketSpread =
                    marketSpread !== null &&
                    marketSpread !== undefined &&
                    Number.isFinite(Number(marketSpread));

                  const vegasOnPick = hasMarketSpread
                    ? isAwayPick
                      ? -Number(marketSpread)
                      : Number(marketSpread)
                    : null;
                  const projOnPick = Number.isFinite(Number(projectedSpread))
                    ? isAwayPick
                      ? -Number(projectedSpread)
                      : Number(projectedSpread)
                    : null;

                  const pointsEdge =
                    hasMarketSpread && projOnPick !== null && vegasOnPick !== null
                      ? Math.abs(Number(marketSpread) - Number(projectedSpread))
                      : null;

                  const zScoreNum = Number(pred.zScore);
                  const hasZ = Number.isFinite(zScoreNum);
                  const isPositivePlay = hasPick && pointsEdge !== null && pointsEdge > 0;

                  const isExpanded = expandedGameId === item.game.id;
                  const showAllInjuries = expandedInjuriesIds.has(item.game.id);
                  const allInjuries = extractRealInjuries(item, liveInjuriesMap);
                  const displayedInjuries = showAllInjuries ? allInjuries : allInjuries.slice(0, 4);

                  const pickLogo = isHomePick
                    ? item.game.homeTeam.logo
                    : isAwayPick
                      ? item.game.awayTeam.logo
                      : '';
                  const marketId = `${item.game.oddsApiId || item.game.id}_spread`;
                  const isInSlip = picks.some(p => p.marketId === marketId);

                  // Deeper math fields for the expanded drawer only
                  const awayProjPts = Number(comps?.away?.finalTPR);
                  const homeProjPts = Number(comps?.home?.finalTPR);
                  const hasProjScore =
                    Number.isFinite(awayProjPts) &&
                    Number.isFinite(homeProjPts) &&
                    awayProjPts > 0 &&
                    homeProjPts > 0;

                  const pickWinProb = isHomePick
                    ? Number(pred.homeWinProb)
                    : isAwayPick
                      ? Number(pred.awayWinProb)
                      : Number(pred.homeWinProb);
                  const hasWinProb = Number.isFinite(pickWinProb) && pickWinProb > 0 && pickWinProb < 100;

                  return (
                    <Fragment key={item.game.id}>
                      <tr
                        onClick={() => setExpandedGameId(isExpanded ? null : item.game.id)}
                        className={`cursor-pointer transition-colors ${
                          isLocked ? 'opacity-55 hover:opacity-80' : ''
                        } ${isExpanded ? 'bg-slate-900/45' : 'hover:bg-slate-900/35'}`}
                      >
                        {/* Matchup */}
                        <td className="py-3 pl-4 pr-3 align-middle whitespace-nowrap">
                          <div className="flex items-center gap-1.5 text-sm font-medium text-slate-100">
                            {item.game.awayTeam.logo && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={item.game.awayTeam.logo}
                                alt=""
                                className="w-4 h-4 object-contain shrink-0"
                              />
                            )}
                            <span>{item.game.awayTeam.name}</span>
                            <span className="text-slate-600 text-xs mx-0.5">@</span>
                            {item.game.homeTeam.logo && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={item.game.homeTeam.logo}
                                alt=""
                                className="w-4 h-4 object-contain shrink-0"
                              />
                            )}
                            <span>{item.game.homeTeam.name}</span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500 tabular-nums">
                            {isLocked ? (
                              <span className="inline-flex items-center gap-1 text-slate-400">
                                <Lock className="w-2.5 h-2.5" />
                                Locked
                              </span>
                            ) : (
                              <span>{formatGameStart(item.game.startTime)}</span>
                            )}
                          </div>
                        </td>

                        {/* Model Pick */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap">
                          {hasPick ? (
                            <div className="flex items-center gap-1.5 text-sm font-semibold text-white">
                              {pickLogo && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={pickLogo} alt="" className="w-4 h-4 object-contain shrink-0" />
                              )}
                              <span>
                                {pred.recommendedSide}
                                {vegasOnPick !== null ? ` ${formatLine(vegasOnPick)}` : ''}
                              </span>
                            </div>
                          ) : (
                            <span className="text-xs font-medium text-slate-500">No Play</span>
                          )}
                        </td>

                        {/* Vegas vs. Model (clean stacked numbers, no arrows) */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap">
                          <div className="text-xs tabular-nums leading-snug">
                            <div className="text-slate-400">
                              Vegas{' '}
                              <span className="font-mono font-semibold text-slate-200 ml-1">
                                {vegasOnPick !== null ? formatLine(vegasOnPick) : '—'}
                              </span>
                            </div>
                            <div className="text-slate-500">
                              Model{' '}
                              <span className="font-mono font-semibold text-indigo-300 ml-0.5">
                                {projOnPick !== null ? formatLine(projOnPick, true) : '—'}
                              </span>
                            </div>
                          </div>
                        </td>

                        {/* Edge */}
                        <td className="py-3 px-3 text-right align-middle whitespace-nowrap">
                          <span
                            className={`text-sm font-mono font-semibold tabular-nums ${
                              isPositivePlay ? 'text-emerald-400' : 'text-slate-500'
                            }`}
                          >
                            {pointsEdge !== null
                              ? `${isPositivePlay ? '+' : ''}${pointsEdge.toFixed(1)} pts`
                              : '—'}
                          </span>
                        </td>

                        {/* Action (+ Slip directly on row) + expand chevron */}
                        <td
                          className="py-3 pl-3 pr-4 text-right align-middle whitespace-nowrap"
                          onClick={e => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-2">
                            {hasPick && vegasOnPick !== null && !isLocked ? (
                              <button
                                type="button"
                                onClick={() =>
                                  handleAddToSlip(item, pred.recommendedSide, vegasOnPick, isHomePick)
                                }
                                className={`h-7 px-2.5 rounded-md text-xs font-semibold inline-flex items-center gap-1 transition-colors ${
                                  isInSlip
                                    ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-300'
                                    : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                                }`}
                              >
                                {isInSlip ? (
                                  <>
                                    <Check className="w-3 h-3" />
                                    <span>Added</span>
                                  </>
                                ) : (
                                  <>
                                    <Plus className="w-3 h-3" />
                                    <span>Slip</span>
                                  </>
                                )}
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-600 w-12 text-center">—</span>
                            )}

                            <button
                              type="button"
                              aria-label={isExpanded ? 'Collapse details' : 'Expand details'}
                              onClick={() => setExpandedGameId(isExpanded ? null : item.game.id)}
                              className="p-1 text-slate-500 hover:text-slate-200 transition-colors"
                            >
                              <ChevronDown
                                className={`w-4 h-4 transition-transform duration-150 ${
                                  isExpanded ? 'rotate-180 text-indigo-400' : ''
                                }`}
                              />
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* Minimal 2-Column Expanded Drawer */}
                      {isExpanded && (
                        <tr className="bg-[#0b0e17]">
                          <td colSpan={5} className="px-4 sm:px-6 py-4">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                              {/* Left: Compact Model Summary */}
                              <div className="space-y-2">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                                  Model Summary
                                </div>
                                <dl className="space-y-1.5 text-xs">
                                  {hasProjScore && (
                                    <div className="flex items-center justify-between gap-4">
                                      <dt className="text-slate-400">Projected Score</dt>
                                      <dd className="font-mono font-medium text-slate-100 tabular-nums">
                                        {getTeamAbbrShort(item.game.awayTeam.name)} {awayProjPts.toFixed(1)} –{' '}
                                        {homeProjPts.toFixed(1)} {getTeamAbbrShort(item.game.homeTeam.name)}
                                      </dd>
                                    </div>
                                  )}
                                  {hasWinProb && (
                                    <div className="flex items-center justify-between gap-4">
                                      <dt className="text-slate-400">
                                        Win Probability ({hasPick ? getTeamAbbrShort(pred.recommendedSide) : getTeamAbbrShort(item.game.homeTeam.name)})
                                      </dt>
                                      <dd className="font-mono font-medium text-slate-100 tabular-nums">
                                        {pickWinProb.toFixed(0)}%
                                      </dd>
                                    </div>
                                  )}
                                  <div className="flex items-center justify-between gap-4">
                                    <dt className="text-slate-400">Z-Score</dt>
                                    <dd className="font-mono font-medium text-slate-200 tabular-nums">
                                      {hasZ ? `${zScoreNum > 0 ? '+' : ''}${zScoreNum.toFixed(2)}` : '—'}
                                    </dd>
                                  </div>
                                </dl>

                                {item.prediction?.trace && (
                                  <button
                                    type="button"
                                    onClick={e => {
                                      e.stopPropagation();
                                      setDetailItem(item);
                                    }}
                                    className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-medium text-indigo-400 hover:text-indigo-300 transition-colors"
                                  >
                                    <Calculator className="w-3 h-3" />
                                    <span>View full breakdown</span>
                                  </button>
                                )}
                              </div>

                              {/* Right: Key Injuries (clean text list, capped at 4 with View all toggle) */}
                              <div className="space-y-2">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                                  Key Injuries
                                </div>
                                {allInjuries.length === 0 ? (
                                  <p className="text-xs text-slate-500">No key injuries reported.</p>
                                ) : (
                                  <div className="space-y-1">
                                    {displayedInjuries.map((inj, i) => (
                                      <div
                                        key={`${inj.team}-${inj.name}-${i}`}
                                        className="flex items-center justify-between gap-3 text-xs"
                                      >
                                        <div className="min-w-0 truncate text-slate-200">
                                          <span className="font-mono text-[10px] text-slate-500 mr-2">
                                            {getTeamAbbrShort(inj.team)}
                                          </span>
                                          <span>{inj.name}</span>
                                        </div>
                                        <span className="text-[11px] text-rose-400/90 shrink-0">
                                          {inj.status || inj.impact}
                                        </span>
                                      </div>
                                    ))}
                                    {allInjuries.length > 4 && (
                                      <button
                                        type="button"
                                        onClick={e => {
                                          e.stopPropagation();
                                          toggleShowAllInjuries(item.game.id);
                                        }}
                                        className="pt-1 text-[11px] font-medium text-indigo-400 hover:text-indigo-300 transition-colors"
                                      >
                                        {showAllInjuries
                                          ? 'Show less'
                                          : `View all (${allInjuries.length})`}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {detailItem?.prediction?.trace && (
        <GameDetailSheet
          open={!!detailItem}
          onOpenChange={open => {
            if (!open) setDetailItem(null);
          }}
          matchup={
            detailItem.prediction.matchup ||
            `${detailItem.game.awayTeam.name} @ ${detailItem.game.homeTeam.name}`
          }
          trace={detailItem.prediction.trace}
          homeLogo={detailItem.game.homeTeam.logo}
          awayLogo={detailItem.game.awayTeam.logo}
        />
      )}
    </div>
  );
}

export default function ModelPage() {
  const { isPro, isLoading } = useProAccess();

  if (isLoading) {
    return (
      <div className="container mx-auto p-4 md:p-6 max-w-5xl space-y-4 animate-pulse">
        <div className="h-9 w-56 bg-[#0f121b] border border-slate-800/80 rounded-lg" />
        <div className="h-64 bg-[#0f121b] border border-slate-800/80 rounded-xl" />
      </div>
    );
  }

  if (!isPro) {
    return (
      <ProLockGate
        title="Models Are a Pro Feature"
        description="Upgrade to Stat Elite to unlock every game model, projected spread, and edge rating across NBA, NFL, EPL, UCL, MLB, and NCAAM."
      />
    );
  }

  return (
    <Suspense
      fallback={
        <div className="container mx-auto p-4 md:p-6 max-w-5xl space-y-4 animate-pulse">
          <div className="h-9 w-56 bg-[#0f121b] border border-slate-800/80 rounded-lg" />
          <div className="h-64 bg-[#0f121b] border border-slate-800/80 rounded-xl" />
        </div>
      }
    >
      <ModelPageContent />
    </Suspense>
  );
}
