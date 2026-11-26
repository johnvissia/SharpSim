'use client';

import Link from 'next/link';
import {
  BrainCircuit,
  GraduationCap,
  Sparkles,
  ArrowRight,
  TrendingUp,
  ShieldAlert,
  Calculator,
  Target,
  CheckCircle2,
  Clock,
  LayoutDashboard
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export default function CoachingPage() {
  const upcomingFeatures = [
    {
      icon: ShieldAlert,
      title: 'Portfolio Leak Detection',
      badge: 'Feature 01',
      description:
        'Scans your historical bet slips to diagnose behavioral leaks—such as chasing losses, negative-EV parlays, or biased betting on your favorite teams.',
      color: 'text-rose-400',
      bgColor: 'bg-rose-500/10 border-rose-500/20'
    },
    {
      icon: TrendingUp,
      title: 'The Vantage Alignment Grade',
      badge: 'Feature 02',
      description:
        'Grades your daily wagers against SharpSim mathematical projections. Measures how much closing line value (CLV) and edge you captured.',
      color: 'text-emerald-400',
      bgColor: 'bg-emerald-500/10 border-emerald-500/20'
    },
    {
      icon: Calculator,
      title: 'Quarter-Kelly Bankroll Coach',
      badge: 'Feature 03',
      description:
        'Calculates optimal unit sizing based on your bankroll risk tolerance, flagging over-leveraged wagers and preventing drawdowns.',
      color: 'text-amber-400',
      bgColor: 'bg-amber-500/10 border-amber-500/20'
    },
    {
      icon: BrainCircuit,
      title: 'Automated Post-Game Debriefs',
      badge: 'Feature 04',
      description:
        'Synthetic AI debriefs analyzing why bets won or lost—separating pure variance and bad beats from fundamentally flawed handicapping.',
      color: 'text-indigo-400',
      bgColor: 'bg-indigo-500/10 border-indigo-500/20'
    }
  ];

  const roadmap = [
    { step: 'Phase 1', title: 'Quantitative Simulation Engines', status: 'Completed', date: 'Live Now' },
    { step: 'Phase 2', title: 'Historical Accuracy & Line Grading', status: 'Completed', date: 'Live Now' },
    { step: 'Phase 3', title: 'Autonomous AI Bettor Coaching', status: 'In Development', date: 'To Be Continued...' }
  ];

  return (
    <div className="pt-6 pb-16 px-4 md:px-8 max-w-6xl mx-auto font-sans animate-in fade-in duration-500">
      {/* Hero Section */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-indigo-950/40 via-slate-900/60 to-slate-950 border border-indigo-900/30 p-8 sm:p-12 mb-10 text-center shadow-2xl">
        <div className="absolute top-0 right-0 -mt-10 -mr-10 w-64 h-64 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute bottom-0 left-0 -mb-10 -ml-10 w-64 h-64 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 max-w-3xl mx-auto space-y-4">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-indigo-900/60 border border-indigo-700/60 text-indigo-300 text-xs font-bold uppercase tracking-wider shadow-sm">
            <Clock className="h-3.5 w-3.5 animate-pulse text-indigo-400" />
            <span>Under Active Development • To Be Continued...</span>
          </div>

          <h1 className="text-3xl sm:text-5xl font-black text-white tracking-tight flex items-center justify-center gap-3">
            <GraduationCap className="h-10 w-10 sm:h-12 sm:w-12 text-indigo-400" />
            <span>AI Bettor Coaching</span>
          </h1>

          <p className="text-slate-300 text-sm sm:text-base leading-relaxed max-w-2xl mx-auto font-light">
            We are currently training our autonomous LLM agent to deeply audit your bet slips, track your edge discipline, identify behavioral leaks, and calculate personalized bankroll adjustments.
          </p>

          <div className="pt-4 flex flex-wrap items-center justify-center gap-3">
            <Button asChild size="lg" className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold shadow-lg shadow-indigo-600/30">
              <Link href="/model">
                Explore Game Models
                <ArrowRight className="h-4 w-4 ml-1.5" />
              </Link>
            </Button>
            <Button asChild variant="outline" size="lg" className="border-slate-800 bg-slate-900/80 hover:bg-slate-800 text-slate-200">
              <Link href="/dashboard">
                <LayoutDashboard className="h-4 w-4 mr-1.5" />
                Back to Dashboard
              </Link>
            </Button>
          </div>
        </div>
      </div>

      {/* Feature Teaser Grid */}
      <div className="space-y-4 mb-12">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-white flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-amber-400" />
              <span>Upcoming Coaching Modules</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">What is coming in our next major release.</p>
          </div>
          <Badge variant="outline" className="border-slate-800 bg-slate-900 text-slate-400 text-xs">
            Preview
          </Badge>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {upcomingFeatures.map((feat, idx) => {
            const Icon = feat.icon;
            return (
              <Card key={idx} className="bg-slate-900/60 border-slate-800/80 backdrop-blur-sm hover:border-slate-700/80 transition-all shadow-md">
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between">
                    <div className={`p-2.5 rounded-xl border ${feat.bgColor}`}>
                      <Icon className={`h-5 w-5 ${feat.color}`} />
                    </div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 bg-slate-950 px-2 py-0.5 rounded border border-slate-800">
                      {feat.badge}
                    </span>
                  </div>
                  <CardTitle className="text-base font-bold text-white mt-3">
                    {feat.title}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <CardDescription className="text-xs sm:text-sm text-slate-400 leading-relaxed font-sans">
                    {feat.description}
                  </CardDescription>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      {/* Development Roadmap */}
      <div className="bg-slate-900/40 border border-slate-800/80 rounded-2xl p-6 sm:p-8">
        <h3 className="text-base font-bold text-white mb-6 flex items-center gap-2">
          <Target className="h-4 w-4 text-emerald-400" />
          <span>Platform Roadmap</span>
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {roadmap.map((item, idx) => (
            <div
              key={idx}
              className={`p-4 rounded-xl border flex flex-col justify-between ${
                item.status === 'Completed'
                  ? 'bg-slate-950/80 border-emerald-900/40 text-slate-300'
                  : 'bg-indigo-950/20 border-indigo-900/50 text-white'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                    {item.step}
                  </span>
                  {item.status === 'Completed' ? (
                    <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {item.status}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-[11px] font-bold text-indigo-400">
                      <Clock className="h-3.5 w-3.5 animate-spin" />
                      {item.status}
                    </span>
                  )}
                </div>
                <h4 className="text-sm font-bold text-white mb-1">{item.title}</h4>
              </div>
              <div className="pt-3 border-t border-slate-800/60 mt-3 flex items-center justify-between text-xs">
                <span className="text-slate-500">Target:</span>
                <span className={item.status === 'In Development' ? 'text-indigo-400 font-bold' : 'text-slate-400 font-medium'}>
                  {item.date}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
