'use client';

import { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useUser } from '@/firebase';
import {
  LayoutDashboard,
  BrainCircuit,
  Ticket,
  BarChart3,
  Database,
  History,
  Target,
  ShoppingCart,
  GraduationCap,
  X,
  Sparkles,
  Check,
  Lightbulb
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

interface TabInstruction {
  key: string;
  match: (path: string) => boolean;
  icon: any;
  title: string;
  badge: string;
  description: string;
  tips: string[];
  accentColor: string;
  borderColor: string;
  bgGlow: string;
}

const TAB_INSTRUCTIONS: TabInstruction[] = [
  {
    key: 'dashboard',
    match: (path) => path === '/dashboard' || path === '/',
    icon: LayoutDashboard,
    title: 'Dashboard: Live Hub & Today’s Matchups',
    badge: 'Quick Guide',
    description: 'Your central hub for today’s games across all sports. Browse live simulation scores, current sportsbook lines, and top value plays calculated by our engines.',
    tips: [
      'Click any game card to inspect matchup splits, pitching ratings, and projected scores.',
      'Add sides or totals directly to your BetSlip to test strategies in Sim or Live mode.'
    ],
    accentColor: 'text-indigo-400',
    borderColor: 'border-indigo-500/30',
    bgGlow: 'from-indigo-950/40 via-slate-900/60 to-slate-950'
  },
  {
    key: 'model',
    match: (path) => path === '/model' || path.startsWith('/model'),
    icon: BrainCircuit,
    title: 'Model Rankings: Mathematical Edges & Projections',
    badge: 'Quick Guide',
    description: 'Games ranked by quantitative value (Edge). The model simulates performance to project true spreads and win probabilities, then highlights discrepancies against sportsbooks.',
    tips: [
      'Use the top pill buttons to switch between NFL, NBA, MLB, NCAAM, UCL, EPL, and NHL.',
      'Prioritize ELITE VALUE and STRONG VALUE signals for the highest mathematical edge.',
      'Click the "i" info icon next to the title to view both Code Math and Plain English formulas.'
    ],
    accentColor: 'text-brand-400',
    borderColor: 'border-brand-500/30',
    bgGlow: 'from-blue-950/40 via-slate-900/60 to-slate-950'
  },
  {
    key: 'picks',
    match: (path) => path === '/my-picks',
    icon: Ticket,
    title: 'My Picks: Bet Slip History & Live Grading',
    badge: 'Quick Guide',
    description: 'Track all your simulated and live wagers in one place. We automatically grade bets against final scores and calculate your overall unit returns.',
    tips: [
      'Toggle between Active (pending) and Settled (completed) tickets.',
      'Check your closing line value and win rate across your active portfolio.'
    ],
    accentColor: 'text-emerald-400',
    borderColor: 'border-emerald-500/30',
    bgGlow: 'from-emerald-950/40 via-slate-900/60 to-slate-950'
  },
  {
    key: 'stats',
    match: (path) => path === '/stats',
    icon: BarChart3,
    title: 'Stats & Research: Personal ROI & Portfolio Breakdown',
    badge: 'Quick Guide',
    description: 'Deep-dive analytics on your betting record. Identify your most profitable sports, analyze win rates by bet type (spread, moneyline, total), and track bankroll growth.',
    tips: [
      'Filter performance across sports to see where your edge is strongest.',
      'Review cumulative ROI charts to monitor your long-term betting discipline.'
    ],
    accentColor: 'text-cyan-400',
    borderColor: 'border-cyan-500/30',
    bgGlow: 'from-cyan-950/40 via-slate-900/60 to-slate-950'
  },
  {
    key: 'data',
    match: (path) => path === '/data',
    icon: Database,
    title: 'Data Feeds: Model Sync & Ratings Engine',
    badge: 'Quick Guide',
    description: 'The real-time operational engine of SharpSim. Sync fresh consensus sportsbook odds, recalculate team power ratings, and update active injury reports.',
    tips: [
      'Run a data sync before game times to ensure all projections use latest lineups.',
      'Check calculation logs to review SRS and opponent-adjusted power ratings.'
    ],
    accentColor: 'text-amber-400',
    borderColor: 'border-amber-500/30',
    bgGlow: 'from-amber-950/40 via-slate-900/60 to-slate-950'
  },
  {
    key: 'accuracy',
    match: (path) => path === '/accuracy',
    icon: History,
    title: 'Model Accuracy: Historical Performance & Transparency',
    badge: 'Quick Guide',
    description: 'Full transparency into historical performance. Track model hit rates, against-the-spread (ATS) records, and profit units across all past recommendations.',
    tips: [
      'Filter by signal tier to see historical hit rates for Elite vs Strong value.',
      'Inspect graded past matchups to verify model calibration and predictability.'
    ],
    accentColor: 'text-purple-400',
    borderColor: 'border-purple-500/30',
    bgGlow: 'from-purple-950/40 via-slate-900/60 to-slate-950'
  },
  {
    key: 'props',
    match: (path) => path === '/player-props' || path === '/prop-hub',
    icon: Target,
    title: 'Player Props: Trends, Splits & Projections',
    badge: 'Quick Guide',
    description: 'Evaluate individual player proposition lines. Analyze recent game logs, matchup splits, and statistical projections to find mispriced prop lines.',
    tips: [
      'Review player hit rates over their last 5, 10, and 20 contests.',
      'Identify positive value where sportsbooks set lines below projected median.'
    ],
    accentColor: 'text-rose-400',
    borderColor: 'border-rose-500/30',
    bgGlow: 'from-rose-950/40 via-slate-900/60 to-slate-950'
  },
  {
    key: 'store',
    match: (path) => path === '/store',
    icon: ShoppingCart,
    title: 'Coin Store & Sharp Elite Memberships',
    badge: 'Quick Guide',
    description: 'Top up your simulated coin balance to continue practicing risk-free, or upgrade to Sharp Elite for unlocked model picks and advanced analytics.',
    tips: [
      'Simulated coins allow you to test experimental models without financial risk.',
      'Sharp Elite members receive full access to all 7 league engines.'
    ],
    accentColor: 'text-amber-400',
    borderColor: 'border-amber-500/30',
    bgGlow: 'from-amber-950/40 via-slate-900/60 to-slate-950'
  },
  {
    key: 'coaching',
    match: (path) => path === '/coaching',
    icon: GraduationCap,
    title: 'AI Bettor Coaching: Coming Soon',
    badge: 'Under Development',
    description: 'An autonomous AI debriefing agent designed to audit your bet slips, diagnose behavioral leaks, and calculate personalized bankroll adjustments.',
    tips: [
      'This feature is in active development and will be released in an upcoming update.',
      'Stay tuned for automated leak detection and Kelly bankroll management.'
    ],
    accentColor: 'text-indigo-400',
    borderColor: 'border-indigo-500/30',
    bgGlow: 'from-indigo-950/40 via-slate-900/60 to-slate-950'
  }
];

export function TabInstructionBanner() {
  const pathname = usePathname();
  const { user } = useUser();
  const [currentInstruction, setCurrentInstruction] = useState<TabInstruction | null>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (!pathname) return;

    // Find matching instruction for current path
    const match = TAB_INSTRUCTIONS.find((inst) => inst.match(pathname));
    if (!match) {
      setIsVisible(false);
      setCurrentInstruction(null);
      return;
    }

    // Storage key: scoped by user if logged in, or guest
    const userScope = user?.uid || 'guest';
    const storageKey = `sharpsim_instruction_seen_${userScope}_${match.key}`;

    const alreadySeen = localStorage.getItem(storageKey) === 'true';
    if (!alreadySeen) {
      setCurrentInstruction(match);
      setIsVisible(true);
    } else {
      setIsVisible(false);
      setCurrentInstruction(null);
    }
  }, [pathname, user]);

  const handleDismiss = () => {
    if (!currentInstruction) return;
    const userScope = user?.uid || 'guest';
    const storageKey = `sharpsim_instruction_seen_${userScope}_${currentInstruction.key}`;
    try {
      localStorage.setItem(storageKey, 'true');
    } catch (e) {
      // Ignore localStorage errors
    }
    setIsVisible(false);
    setTimeout(() => setCurrentInstruction(null), 300);
  };

  if (!isVisible || !currentInstruction) return null;

  const Icon = currentInstruction.icon;

  return (
    <div
      className={cn(
        "relative mb-6 rounded-2xl border p-4 sm:p-5 shadow-xl backdrop-blur-xl transition-all duration-300 animate-in fade-in slide-in-from-top-3",
        currentInstruction.borderColor,
        `bg-gradient-to-r ${currentInstruction.bgGlow}`
      )}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className={cn(
            "p-2.5 rounded-full bg-slate-950/80 border shadow-md shrink-0 mt-0.5",
            currentInstruction.borderColor
          )}>
            <Icon className={cn("h-5 w-5", currentInstruction.accentColor)} />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm sm:text-base font-bold text-white tracking-tight flex items-center gap-1.5">
                <span>{currentInstruction.title}</span>
              </h3>
              <Badge
                variant="outline"
                className="bg-slate-950/80 text-slate-300 border-slate-700/60 text-[10px] px-2 py-0.5 rounded-full"
              >
                <Sparkles className="h-2.5 w-2.5 mr-1 text-amber-400 inline" />
                {currentInstruction.badge}
              </Badge>
            </div>

            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed font-sans max-w-3xl">
              {currentInstruction.description}
            </p>

            {currentInstruction.tips.length > 0 && (
              <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-400">
                {currentInstruction.tips.map((tip, idx) => (
                  <div key={idx} className="flex items-start gap-1.5 bg-slate-950/40 p-2 rounded-xl border border-slate-800/60">
                    <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    <span className="text-slate-300">{tip}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* X Close Button */}
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleDismiss}
            className="rounded-full h-8 px-3 text-xs bg-slate-950/60 hover:bg-slate-900 border border-slate-800 text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            Got it
          </Button>
          <button
            type="button"
            onClick={handleDismiss}
            className="h-8 w-8 rounded-full flex items-center justify-center bg-slate-950/80 hover:bg-slate-900 text-slate-400 hover:text-white border border-slate-800 transition-colors cursor-pointer"
            title="Dismiss guide"
            aria-label="Dismiss guide"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
