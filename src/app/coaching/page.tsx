'use client';

import Link from 'next/link';
import {
  GraduationCap,
  ArrowRight,
  Clock,
  LayoutDashboard,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function CoachingPage() {
  return (
    <div className="pt-6 pb-16 px-4 md:px-8 max-w-6xl mx-auto font-sans animate-in fade-in duration-500">
      {/* Hero Section */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-indigo-950/40 via-slate-900/60 to-slate-950 border border-indigo-900/30 p-8 sm:p-12 text-center shadow-2xl">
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
    </div>
  );
}
