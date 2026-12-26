'use client';

import { useState, useEffect } from 'react';
import type { Game, UserProfile, Team } from '@/lib/types';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Heart, Loader2, ChevronDown, BarChart3, Lock, Crown } from 'lucide-react';
import Image from 'next/image';
import { sportIconMap } from '@/lib/team-logos';
import { nbaTeamNameToAbbreviation } from '@/lib/nba-data';
import { MainLinesView } from './MainLinesView';
import { ProUpgradeModal } from './ProUpgradeModal';
import { useUser, useFirestore, useDoc, useMemoFirebase } from '@/firebase';
import { useProAccess } from '@/hooks/use-pro-access';
import { useBetSlip } from '@/context/BetSlipContext';
import { useOddsFormat } from '@/context/OddsFormatContext';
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

interface BoxScoreStatRow {
  key: string;
  label: string;
  away: string;
  home: string;
  awayNum: number | null;
  homeNum: number | null;
  lowerIsBetter?: boolean;
}

interface TeamLeaderItem {
  category: string;
  player: string;
  value: string;
}

interface BoxScoreData {
  statusDetail: string;
  awayScore: string;
  homeScore: string;
  stats: BoxScoreStatRow[];
  awayLeaders: TeamLeaderItem[];
  homeLeaders: TeamLeaderItem[];
}

interface AltSpreadRow {
  homePoint: number;
  awayPoint: number;
  awayOdds: number | null;
  homeOdds: number | null;
  book: string;
}

interface AltTotalRow {
  point: number;
  overOdds: number | null;
  underOdds: number | null;
  book: string;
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

function ModelProjectionStrip({
  game,
  isPro,
  onUpgrade,
}: {
  game: Game;
  isPro: boolean;
  onUpgrade: () => void;
}) {
  if (game.sport === 'NHL') return null;
  if (!isPro) {
    return (
      <button
        type="button"
        onClick={onUpgrade}
        className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-lg border border-indigo-500/30 bg-indigo-500/[0.06] hover:bg-indigo-500/[0.12] px-4 py-3 text-left transition-colors"
      >
        <div className="flex items-center gap-2.5 text-sm">
          <Lock className="h-4 w-4 text-indigo-300 shrink-0" />
          <span className="font-semibold text-white">Model Projection &amp; Pick</span>
          <span className="text-slate-300 text-xs sm:text-sm">— Upgrade to Pro to see what our model thinks</span>
        </div>
        <span className="inline-flex w-fit items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1 text-xs font-semibold text-white shrink-0">
          <Crown className="h-3.5 w-3.5" />
          Unlock Pro
        </span>
      </button>
    );
  }
  const pred = game.modelPrediction;
  if (!pred) return null;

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

  const projHomeScore =
    projSpread !== undefined && totalPts !== undefined ? (totalPts - projSpread) / 2 : null;
  const projAwayScore =
    projSpread !== undefined && totalPts !== undefined ? (totalPts + projSpread) / 2 : null;

  const scale = game.sport === 'NFL' ? 6.5 : game.sport === 'MLB' ? 1.8 : 6.0;
  const homeWinProb =
    projSpread !== undefined ? 1 / (1 + Math.exp(projSpread / scale)) : null;
  const favIsHome = homeWinProb !== null ? homeWinProb >= 0.5 : true;
  const favCode = favIsHome ? homeCode : awayCode;
  const favWinPct =
    homeWinProb !== null ? Math.round((favIsHome ? homeWinProb : 1 - homeWinProb) * 100) : null;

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
    const marketProb = americanToImpliedProb(marketOdds) ?? 0.5238;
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
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 text-sm">
        {projAwayScore !== null && projHomeScore !== null && (
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-slate-400">
              Projected
            </span>
            <span className="font-mono font-semibold text-slate-100 tabular-nums">
              {awayCode} {projAwayScore.toFixed(1)} – {projHomeScore.toFixed(1)} {homeCode}
            </span>
          </div>
        )}

        {favWinPct !== null && (
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-slate-400">
              Win Prob
            </span>
            <span className="font-mono font-semibold text-slate-100 tabular-nums">
              {favCode} {favWinPct}%
            </span>
          </div>
        )}
      </div>

      {pickLabel && (
        <span className="inline-flex w-fit items-center gap-1.5 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300 tabular-nums shrink-0">
          <span>Model Pick:</span>
          <span className="font-semibold text-emerald-200">{pickLabel}</span>
          {edgeText && <span className="text-emerald-400/90">({edgeText})</span>}
        </span>
      )}
    </div>
  );
}

function LiveBoxScoreSection({ game }: { game: Game }) {
  const [data, setData] = useState<BoxScoreData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const isLive = game.statusState === 'in';

  useEffect(() => {
    let active = true;

    const load = () => {
      if (!/^\d+$/.test(String(game.id))) {
        setLoading(false);
        return;
      }
      fetch(`/api/game-boxscore?sport=${encodeURIComponent(game.sport)}&eventId=${encodeURIComponent(game.id)}`)
        .then(r => r.json())
        .then(j => {
          if (!active) return;
          if (j?.success) {
            setData({
              statusDetail: j.statusDetail || game.statusDetail,
              awayScore: j.awayScore ?? '',
              homeScore: j.homeScore ?? '',
              stats: Array.isArray(j.stats) ? j.stats : [],
              awayLeaders: Array.isArray(j.awayLeaders) ? j.awayLeaders : [],
              homeLeaders: Array.isArray(j.homeLeaders) ? j.homeLeaders : [],
            });
            setError(null);
          } else {
            setError(j?.error || 'Live stats unavailable right now.');
          }
        })
        .catch(() => {
          if (active) setError('Could not load live game stats.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    };

    setLoading(true);
    load();

    // Auto-refresh every 30s while game is in progress
    const timer = isLive ? setInterval(load, 30_000) : null;
    return () => {
      active = false;
      if (timer) clearInterval(timer);
    };
  }, [game.id, game.sport, game.statusDetail, isLive]);

  const awayCode = getShortTeamCode(game.awayTeam.name);
  const homeCode = getShortTeamCode(game.homeTeam.name);

  return (
    <div className="space-y-3 border-t border-white/10 pt-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-indigo-400" />
          <h3 className="text-sm font-semibold text-white">
            {isLive ? 'Live Game Stats' : 'Final Game Stats'}
          </h3>
          {isLive && (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 text-[11px] font-semibold text-rose-300">
              <span className="h-1.5 w-1.5 rounded-full bg-rose-400 animate-pulse" />
              Live
            </span>
          )}
        </div>
        <span className="text-xs text-slate-400 tabular-nums">
          {data?.statusDetail || game.statusDetail}
        </span>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[0.02] py-8 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
          <span>Loading {game.sport} game stats...</span>
        </div>
      ) : error || !data || data.stats.length === 0 ? (
        <div className="rounded-lg border border-dashed border-white/10 py-6 text-center text-sm text-slate-400">
          {error || 'Detailed team stats are not posted yet.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-4">
          {/* Team Stat Comparison Table */}
          <div className="rounded-lg border border-white/10 bg-white/[0.02] p-4 space-y-3">
            <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-300 pb-2 border-b border-white/10">
              <span className="flex items-center gap-2">
                {game.awayTeam.logo && (
                  <Image src={game.awayTeam.logo} alt={game.awayTeam.name} width={18} height={18} unoptimized className="h-4 w-4 object-contain" />
                )}
                {awayCode}
              </span>
              <span className="text-slate-400">Key {game.sport} Stats</span>
              <span className="flex items-center gap-2">
                {homeCode}
                {game.homeTeam.logo && (
                  <Image src={game.homeTeam.logo} alt={game.homeTeam.name} width={18} height={18} unoptimized className="h-4 w-4 object-contain" />
                )}
              </span>
            </div>

            <div className="space-y-2.5">
              {data.stats.map(row => {
                const hasNums = row.awayNum !== null && row.homeNum !== null && (row.awayNum > 0 || row.homeNum > 0);
                const awayLeads =
                  hasNums &&
                  row.awayNum !== row.homeNum &&
                  (row.lowerIsBetter ? row.awayNum! < row.homeNum! : row.awayNum! > row.homeNum!);
                const homeLeads =
                  hasNums &&
                  row.awayNum !== row.homeNum &&
                  (row.lowerIsBetter ? row.homeNum! < row.awayNum! : row.homeNum! > row.awayNum!);
                const sum = hasNums ? Math.max(0.001, Math.abs(row.awayNum!) + Math.abs(row.homeNum!)) : 1;
                const awayPct = hasNums ? Math.min(92, Math.max(8, (Math.abs(row.awayNum!) / sum) * 100)) : 50;

                return (
                  <div key={row.key} className="space-y-1">
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-sm tabular-nums">
                      <span className={cn('font-mono', awayLeads ? 'font-bold text-white' : 'text-slate-300')}>
                        {row.away}
                      </span>
                      <span className="text-xs font-medium text-slate-400 text-center">
                        {row.label}
                      </span>
                      <span className={cn('font-mono text-right', homeLeads ? 'font-bold text-white' : 'text-slate-300')}>
                        {row.home}
                      </span>
                    </div>
                    {hasNums && (
                      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className={cn(
                            'h-full transition-all',
                            awayLeads ? 'bg-indigo-500' : 'bg-slate-600'
                          )}
                          style={{ width: `${awayPct}%` }}
                        />
                        <div
                          className={cn(
                            'h-full flex-1 transition-all',
                            homeLeads ? 'bg-emerald-500' : 'bg-slate-700'
                          )}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Key Leaders */}
          <div className="rounded-lg border border-white/10 bg-white/[0.02] p-4 space-y-4">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-300 pb-2 border-b border-white/10">
              Team Leaders
            </div>
            {data.awayLeaders.length === 0 && data.homeLeaders.length === 0 ? (
              <p className="text-xs text-slate-400">Player leaders will appear once stats update.</p>
            ) : (
              <div className="space-y-4">
                {[
                  { team: game.awayTeam, code: awayCode, leaders: data.awayLeaders },
                  { team: game.homeTeam, code: homeCode, leaders: data.homeLeaders },
                ].map(({ team, code, leaders }) => (
                  <div key={code} className="space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                      {team.logo && (
                        <Image src={team.logo} alt={team.name} width={16} height={16} unoptimized className="h-4 w-4 object-contain" />
                      )}
                      <span>{team.name}</span>
                    </div>
                    <div className="space-y-1.5">
                      {leaders.map(item => (
                        <div
                          key={`${code}-${item.category}`}
                          className="flex items-center justify-between gap-2 rounded-md bg-white/[0.03] px-2.5 py-1.5 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="text-slate-400 mr-1.5 font-medium">{item.category}</span>
                            <span className="text-slate-100 font-semibold truncate">{item.player}</span>
                          </div>
                          <span className="font-mono font-bold text-indigo-300 tabular-nums shrink-0">
                            {item.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function AlternateGameLinesSection({ game }: { game: Game }) {
  const { addPick, picks } = useBetSlip();
  const { formatOdds } = useOddsFormat();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'spreads' | 'totals'>('spreads');
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [spreads, setSpreads] = useState<AltSpreadRow[]>([]);
  const [totals, setTotals] = useState<AltTotalRow[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const canBet = game.statusState === 'pre';

  // Reset when switching games
  useEffect(() => {
    setOpen(false);
    setLoaded(false);
    setSpreads([]);
    setTotals([]);
    setMessage(null);
  }, [game.id]);

  const loadAltLines = () => {
    if (loaded || loading) return;
    setLoading(true);
    const params = new URLSearchParams({
      sport: game.sport,
      eventId: game.oddsApiId || game.id,
      homeTeam: game.homeTeam.name,
      awayTeam: game.awayTeam.name,
    });
    fetch(`/api/alt-game-lines?${params.toString()}`)
      .then(r => r.json())
      .then(j => {
        if (j?.success) {
          setSpreads(Array.isArray(j.spreads) ? j.spreads : []);
          setTotals(Array.isArray(j.totals) ? j.totals : []);
          setMessage(j.message || null);
        } else {
          setMessage(j?.error || 'Could not load alternate lines.');
        }
      })
      .catch(() => setMessage('Could not load alternate lines.'))
      .finally(() => {
        setLoading(false);
        setLoaded(true);
      });
  };

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !loaded) loadAltLines();
  };

  const isSelected = (betType: 'spread' | 'total', pick: string, lineKey: string) => {
    const marketId = `${game.id}-alt-${betType}-${lineKey}`;
    const pickId = `${marketId}-${pick.replace(/\s/g, '')}`;
    return picks.some(p => p.id === pickId);
  };

  const handlePickSpread = (teamName: string, pts: number, odds: number) => {
    const pick = `${teamName} ${formatSpreadLabel(pts)}`;
    addPick({
      game,
      pick,
      odds,
      betType: 'spread',
      marketId: `${game.id}-alt-spread-${pts}`,
    });
  };

  const handlePickTotal = (side: 'Over' | 'Under', pts: number, odds: number) => {
    const pick = `${side} ${pts}`;
    addPick({
      game,
      pick,
      odds,
      betType: 'total',
      marketId: `${game.id}-alt-total-${pts}`,
    });
  };

  const awayCode = getShortTeamCode(game.awayTeam.name);
  const homeCode = getShortTeamCode(game.homeTeam.name);

  if (!canBet) return null;

  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.02] overflow-hidden">
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-white/[0.03] transition-colors"
      >
        <div>
          <div className="text-sm font-semibold text-white">
            Alternate Spreads &amp; Over/Unders
          </div>
          <p className="text-xs text-slate-400">
            View adjusted point spreads and total lines for this matchup.
          </p>
        </div>
        <ChevronDown
          className={cn(
            'h-4 w-4 text-slate-300 transition-transform duration-150 shrink-0',
            open && 'rotate-180 text-indigo-400'
          )}
        />
      </button>

      {open && (
        <div className="border-t border-white/10 p-4 space-y-3">
          {/* Sub-tabs */}
          <div className="inline-flex items-center rounded-lg border border-white/10 bg-[#0b0e17] p-0.5">
            <button
              type="button"
              onClick={() => setTab('spreads')}
              className={cn(
                'px-3 py-1.5 rounded-md text-xs font-semibold transition-colors',
                tab === 'spreads' ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:text-white'
              )}
            >
              Alt Spreads {loaded ? `(${spreads.length})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setTab('totals')}
              className={cn(
                'px-3 py-1.5 rounded-md text-xs font-semibold transition-colors',
                tab === 'totals' ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:text-white'
              )}
            >
              Alt Over/Unders {loaded ? `(${totals.length})` : ''}
            </button>
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
              <span>Loading alternate game lines...</span>
            </div>
          ) : tab === 'spreads' ? (
            spreads.length === 0 ? (
              <div className="py-6 text-center text-sm text-slate-400">
                {message || 'No alternate spreads available for this game yet.'}
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto pr-1 space-y-1.5">
                <div className="grid grid-cols-[1fr_1fr] gap-2 px-1 text-xs font-medium text-slate-400">
                  <span>{awayCode} (Away)</span>
                  <span className="text-right">{homeCode} (Home)</span>
                </div>
                {spreads.map(row => {
                  const awayPickLabel = `${game.awayTeam.name} ${formatSpreadLabel(row.awayPoint)}`;
                  const homePickLabel = `${game.homeTeam.name} ${formatSpreadLabel(row.homePoint)}`;
                  const awayActive = isSelected('spread', awayPickLabel, String(row.awayPoint));
                  const homeActive = isSelected('spread', homePickLabel, String(row.homePoint));
                  return (
                    <div key={row.homePoint} className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={row.awayOdds === null}
                        onClick={() => row.awayOdds !== null && handlePickSpread(game.awayTeam.name, row.awayPoint, row.awayOdds)}
                        className={cn(
                          'flex items-center justify-between px-3 py-2 rounded-lg border text-sm tabular-nums transition-colors disabled:opacity-40',
                          awayActive
                            ? 'bg-indigo-600/25 border-indigo-400 text-white'
                            : 'bg-white/[0.03] border-white/10 text-slate-100 hover:border-white/25 hover:bg-white/[0.06]'
                        )}
                      >
                        <span className="font-semibold">{awayCode} {formatSpreadLabel(row.awayPoint)}</span>
                        <span className="font-mono text-indigo-300 font-semibold">
                          {row.awayOdds !== null ? formatOdds(row.awayOdds) : '—'}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={row.homeOdds === null}
                        onClick={() => row.homeOdds !== null && handlePickSpread(game.homeTeam.name, row.homePoint, row.homeOdds)}
                        className={cn(
                          'flex items-center justify-between px-3 py-2 rounded-lg border text-sm tabular-nums transition-colors disabled:opacity-40',
                          homeActive
                            ? 'bg-indigo-600/25 border-indigo-400 text-white'
                            : 'bg-white/[0.03] border-white/10 text-slate-100 hover:border-white/25 hover:bg-white/[0.06]'
                        )}
                      >
                        <span className="font-semibold">{homeCode} {formatSpreadLabel(row.homePoint)}</span>
                        <span className="font-mono text-indigo-300 font-semibold">
                          {row.homeOdds !== null ? formatOdds(row.homeOdds) : '—'}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )
          ) : totals.length === 0 ? (
            <div className="py-6 text-center text-sm text-slate-400">
              {message || 'No alternate over/unders available for this game yet.'}
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto pr-1 space-y-1.5">
              <div className="grid grid-cols-[1fr_1fr] gap-2 px-1 text-xs font-medium text-slate-400">
                <span>Over</span>
                <span className="text-right">Under</span>
              </div>
              {totals.map(row => {
                const overActive = isSelected('total', `Over ${row.point}`, String(row.point));
                const underActive = isSelected('total', `Under ${row.point}`, String(row.point));
                return (
                  <div key={row.point} className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={row.overOdds === null}
                      onClick={() => row.overOdds !== null && handlePickTotal('Over', row.point, row.overOdds)}
                      className={cn(
                        'flex items-center justify-between px-3 py-2 rounded-lg border text-sm tabular-nums transition-colors disabled:opacity-40',
                        overActive
                          ? 'bg-indigo-600/25 border-indigo-400 text-white'
                          : 'bg-white/[0.03] border-white/10 text-slate-100 hover:border-white/25 hover:bg-white/[0.06]'
                      )}
                    >
                      <span className="font-semibold">O {row.point}</span>
                      <span className="font-mono text-indigo-300 font-semibold">
                        {row.overOdds !== null ? formatOdds(row.overOdds) : '—'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={row.underOdds === null}
                      onClick={() => row.underOdds !== null && handlePickTotal('Under', row.point, row.underOdds)}
                      className={cn(
                        'flex items-center justify-between px-3 py-2 rounded-lg border text-sm tabular-nums transition-colors disabled:opacity-40',
                        underActive
                          ? 'bg-indigo-600/25 border-indigo-400 text-white'
                          : 'bg-white/[0.03] border-white/10 text-slate-100 hover:border-white/25 hover:bg-white/[0.06]'
                      )}
                    >
                      <span className="font-semibold">U {row.point}</span>
                      <span className="font-mono text-indigo-300 font-semibold">
                        {row.underOdds !== null ? formatOdds(row.underOdds) : '—'}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function TeamRecentGamesCard({
  team,
  sport,
  totalLine,
  gameCount,
}: {
  team: Team;
  sport: string;
  totalLine?: number;
  gameCount: 5 | 10;
}) {
  const cacheKey = `${sport}:${team.id || team.name}`;
  const [allGames, setAllGames] = useState<TrendGame[]>(() => TEAM_TRENDS_CACHE.get(cacheKey) || []);
  const [loading, setLoading] = useState<boolean>(() => !TEAM_TRENDS_CACHE.has(cacheKey));

  useEffect(() => {
    if (TEAM_TRENDS_CACHE.has(cacheKey)) {
      setAllGames(TEAM_TRENDS_CACHE.get(cacheKey)!);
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
          const last10: TrendGame[] = data.games.slice(-10).map((g: any) => ({
            id: String(g.id || Math.random()),
            date: g.date || '',
            opponent: g.opponent || '',
            teamScore: Number(g.teamScore) || 0,
            oppScore: Number(g.oppScore) || 0,
            result: g.result === 'W' ? 'W' : 'L',
          }));
          TEAM_TRENDS_CACHE.set(cacheKey, last10);
          setAllGames(last10);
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

  const games = allGames.slice(-gameCount);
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
      {/* Card Header */}
      <div className="flex items-center justify-between gap-2 pb-2.5">
        <div className="flex items-center gap-2 min-w-0">
          {team.logo ? (
            <Image
              src={team.logo}
              alt={team.name}
              width={22}
              height={22}
              unoptimized
              className="h-5 w-5 object-contain shrink-0"
            />
          ) : (
            <FallbackIcon className="h-4 w-4 text-slate-400 shrink-0" />
          )}
          <span className="truncate text-sm font-semibold text-slate-100">{team.name}</span>
          {games.length > 0 && (
            <span className="shrink-0 font-mono text-xs text-slate-300 tabular-nums">
              {wins}-{losses}
            </span>
          )}
        </div>

        {games.length > 0 && (
          <div className="flex items-center gap-0.5 shrink-0">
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
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-white/5 py-2 text-xs tabular-nums">
          {hasLine ? (
            <span className="text-slate-300">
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
            <span className="text-slate-400">Last {games.length} games</span>
          )}
          <div className="flex items-center gap-3">
            {avgPts !== null && (
              <span className="text-slate-300">
                Avg Pts:{' '}
                <span className="font-mono font-semibold text-slate-100">
                  {avgPts.toFixed(1)}
                </span>
              </span>
            )}
            {avgTotal !== null && (
              <span className="text-slate-300">
                Avg Total:{' '}
                <span className="font-mono font-semibold text-white">
                  {avgTotal.toFixed(1)}
                </span>
              </span>
            )}
          </div>
        </div>
      )}

      {/* Game Log Rows */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading last {gameCount}...</span>
        </div>
      ) : games.length === 0 ? (
        <div className="py-5 text-xs text-slate-400">No recent games found.</div>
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
                className="grid grid-cols-[minmax(0,1fr)_52px_20px_62px_40px_22px] items-center gap-2 py-2 text-xs tabular-nums"
              >
                <span className="truncate font-medium text-slate-200">{g.opponent}</span>
                <span className="text-right text-slate-400 text-[11px]">{g.date}</span>

                <span
                  className={cn(
                    'text-center text-[11px] font-bold',
                    g.result === 'W' ? 'text-emerald-400' : 'text-rose-400'
                  )}
                >
                  {g.result}
                </span>

                <span className="text-right font-mono text-slate-100">
                  {g.teamScore}-{g.oppScore}
                </span>

                <span className="text-right font-mono text-slate-300">{combined}</span>

                <div className="flex justify-end">
                  {ouStatus ? (
                    <span
                      className={cn(
                        'flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold',
                        ouStatus === 'O'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : ouStatus === 'U'
                            ? 'bg-rose-500/15 text-rose-400'
                            : 'bg-white/10 text-slate-300'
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
  const [trendCount, setTrendCount] = useState<5 | 10>(5);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const { user } = useUser();
  const firestore = useFirestore();
  const { isPro } = useProAccess();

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
    <>
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="w-[95vw] max-w-5xl xl:max-w-6xl max-h-[90vh] flex flex-col p-0 gap-0 bg-[#0d111a] border border-white/10 text-slate-100 overflow-hidden"
      >
        <DialogTitle className="sr-only">
          {game.awayTeam.name} @ {game.homeTeam.name}
        </DialogTitle>
        <DialogDescription className="sr-only">
          Game lines, alternate lines, live game stats, model projection, and last 5 or last 10 games trends.
        </DialogDescription>

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-white/10 px-5 sm:px-6 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              {game.awayTeam.logo ? (
                <Image
                  src={game.awayTeam.logo}
                  alt={game.awayTeam.name}
                  width={26}
                  height={26}
                  unoptimized
                  className="h-6 w-6 object-contain shrink-0"
                />
              ) : (
                <FallbackIcon className="h-5 w-5 text-slate-400 shrink-0" />
              )}
              <span className="truncate text-base sm:text-lg font-bold text-white">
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
                className="shrink-0 rounded p-0.5 text-slate-500 transition-colors hover:text-rose-400 focus:outline-none focus-visible:ring-1 focus-visible:ring-white/30"
              >
                <Heart
                  className={cn('h-4 w-4', isAwayFav && 'fill-rose-500 text-rose-500')}
                />
              </button>
            </div>

            <span className="text-sm font-normal text-slate-400">@</span>

            <div className="flex items-center gap-2 min-w-0">
              {game.homeTeam.logo ? (
                <Image
                  src={game.homeTeam.logo}
                  alt={game.homeTeam.name}
                  width={26}
                  height={26}
                  unoptimized
                  className="h-6 w-6 object-contain shrink-0"
                />
              ) : (
                <FallbackIcon className="h-5 w-5 text-slate-400 shrink-0" />
              )}
              <span className="truncate text-base sm:text-lg font-bold text-white">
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
                className="shrink-0 rounded p-0.5 text-slate-500 transition-colors hover:text-rose-400 focus:outline-none focus-visible:ring-1 focus-visible:ring-white/30"
              >
                <Heart
                  className={cn('h-4 w-4', isHomeFav && 'fill-rose-500 text-rose-500')}
                />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2.5 text-sm text-slate-300 tabular-nums shrink-0">
            <span className="rounded border border-white/15 bg-white/[0.05] px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-slate-200">
              {game.sport}
            </span>
            <span>{gameTimeOrStatus}</span>
            {(isLive || isFinal) && game.liveScore && (
              <>
                <span className="text-slate-600">•</span>
                <span
                  className={cn(
                    'font-mono text-base font-bold',
                    isLive ? 'text-rose-400' : 'text-white'
                  )}
                >
                  {game.liveScore.away} – {game.liveScore.home}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto p-4 sm:p-6 space-y-6">
          <MainLinesView game={game} />

          <AlternateGameLinesSection game={game} />

          <ModelProjectionStrip game={game} isPro={isPro} onUpgrade={() => setUpgradeOpen(true)} />

          {(isLive || isFinal) && <LiveBoxScoreSection game={game} />}

          <div className="space-y-3 border-t border-white/10 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">
                Last {trendCount} &amp; Line Trends
              </h3>
              <div
                className="inline-flex items-center rounded-lg border border-white/10 bg-[#0b0e17] p-0.5"
                role="group"
                aria-label="Recent games count"
              >
                {([5, 10] as const).map(n => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setTrendCount(n)}
                    className={cn(
                      'px-3 py-1 rounded-md text-xs font-semibold transition-colors',
                      trendCount === n
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-300 hover:text-white'
                    )}
                  >
                    Last {n}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <TeamRecentGamesCard
                team={game.awayTeam}
                sport={game.sport}
                totalLine={totalLine}
                gameCount={trendCount}
              />
              <TeamRecentGamesCard
                team={game.homeTeam}
                sport={game.sport}
                totalLine={totalLine}
                gameCount={trendCount}
              />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
    <ProUpgradeModal isOpen={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
    </>
  );
}
