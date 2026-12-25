'use client';

import { useState } from 'react';
import { Lock, Crown, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ProUpgradeModal } from '@/components/dashboard/ProUpgradeModal';
import { ModelUpgradeModal } from '@/components/shared/ModelUpgradeModal';

interface ProLockGateProps {
  title?: string;
  description?: string;
  features?: string[];
}

export function ProLockGate({
  title = 'Pro Feature Locked',
  description = 'Upgrade to Stat Elite to unlock our betting models, game projections, and estimated value insights.',
  features = [
    'Full Models tab (NBA, NFL, EPL, UCL, MLB & NCAAM)',
    'Dashboard Model Picks & edge indicators on every game',
    'Game detail score projections & win probabilities',
    'Estimated value ratings & sorting in Parlay Builder',
  ],
}: ProLockGateProps) {
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);

  return (
    <div className="container mx-auto px-4 py-12 md:py-16 max-w-2xl">
      <div className="rounded-2xl border border-indigo-500/30 bg-[#0f121b] p-6 sm:p-8 text-center space-y-6 shadow-2xl">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-300">
          <Lock className="h-7 w-7" />
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            {title}
          </h1>
          <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-lg mx-auto">
            {description}
          </p>
        </div>

        <ul className="space-y-2.5 text-left max-w-md mx-auto rounded-xl border border-slate-800/90 bg-[#0b0e17] p-4 sm:p-5">
          {features.map(item => (
            <li key={item} className="flex items-start gap-2.5 text-sm text-slate-200">
              <Check className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{item}</span>
            </li>
          ))}
        </ul>

        <Button
          type="button"
          onClick={() => setComparisonOpen(true)}
          className="h-11 px-7 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-semibold inline-flex items-center gap-2 shadow-[0_0_20px_rgba(16,185,129,0.2)]"
        >
          <Crown className="h-4 w-4" />
          Upgrade to Pro
        </Button>
      </div>

      <ModelUpgradeModal
        isOpen={comparisonOpen}
        onClose={() => setComparisonOpen(false)}
        onUpgrade={() => {
          setComparisonOpen(false);
          setUpgradeOpen(true);
        }}
      />
      <ProUpgradeModal isOpen={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
    </div>
  );
}
