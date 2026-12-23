'use client';

import { useState, useEffect, useCallback } from 'react';
import { usePathname } from 'next/navigation';
import { doc, updateDoc, arrayUnion } from 'firebase/firestore';
import { useUser, useFirestore } from '@/firebase';

interface TabInstruction {
  key: string;
  match: (path: string) => boolean;
  title: string;
  body: string;
}

const TAB_INSTRUCTIONS: TabInstruction[] = [
  {
    key: 'dashboard',
    match: (path) => path === '/dashboard' || path === '/',
    title: "Today's Games",
    body: 'Browse live scores and current sportsbook odds across every sport. Click any game for details, or tap a line to add it to your bet slip.',
  },
  {
    key: 'props',
    match: (path) => path === '/player-props',
    title: 'How Player Props Work',
    body: 'Pick a game to compare player lines against their recent game logs and hit rates. Tap any line to add it to your bet slip.',
  },
  {
    key: 'parlays',
    match: (path) => path === '/parlay-builder',
    title: 'How the Parlay Builder Works',
    body: "Browse recent trends and combine your favorite picks into one slip. We'll calculate the combined odds and payout automatically.",
  },
  {
    key: 'models',
    match: (path) =>
      path === '/model' ||
      path.startsWith('/model/') ||
      path === '/soccer-cl' ||
      path === '/soccer-pl',
    title: 'How Model Rankings Work',
    body: "We compare our model's projections against sportsbook lines and rank games from biggest edge to smallest. Switch sports on the right, or click the info icon to see the math.",
  },
  {
    key: 'picks',
    match: (path) => path === '/my-picks',
    title: 'Your Picks',
    body: 'Every bet you place shows up under the day you placed it. Finished games are graded automatically and update your balance.',
  },
  {
    key: 'stats',
    match: (path) => path === '/stats',
    title: 'Your Stats',
    body: 'See how your bets are doing overall and by sport. Use the filter pills to zoom in on a single league.',
  },
  {
    key: 'accuracy',
    match: (path) => path === '/accuracy',
    title: 'Model Track Record',
    body: 'Every past model pick is logged here and graded against final scores. Filter by sport or value tier to see how each model performs.',
  },
  {
    key: 'data',
    match: (path) => path === '/data',
    title: 'Data Sync',
    body: 'Odds, injury reports, and team ratings update automatically on a schedule. Admins can also trigger a manual refresh here.',
  },
  {
    key: 'store',
    match: (path) => path === '/store',
    title: 'Coins & Membership',
    body: 'Grab extra play coins to test picks risk-free, or upgrade to unlock every model pick and feature.',
  },
  {
    key: 'coaching',
    match: (path) => path === '/coaching',
    title: 'Coaching (Coming Soon)',
    body: "We're building a tool that reviews your past picks and highlights what's working and what isn't. Check back soon.",
  },
];

// Keep legacy key aliases so users who already dismissed old banners stay dismissed
const LEGACY_KEYS: Record<string, string> = {
  models: 'model',
};

function getStorageKey(uid?: string | null): string {
  return `statloq_dismissed_guides_v1_${uid || 'guest'}`;
}

function readLocalDismissed(uid?: string | null): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(getStorageKey(uid));
    const parsed = raw ? JSON.parse(raw) : [];
    const set = new Set<string>(Array.isArray(parsed) ? parsed.filter(v => typeof v === 'string') : []);
    return set;
  } catch {
    return new Set();
  }
}

function hasLegacyDismissal(uid: string | null | undefined, key: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const scope = uid || 'guest';
    const legacyKey = LEGACY_KEYS[key] || key;
    return (
      window.localStorage.getItem(`statloq_instruction_seen_${scope}_${key}`) === 'true' ||
      window.localStorage.getItem(`statloq_instruction_seen_${scope}_${legacyKey}`) === 'true'
    );
  } catch {
    return false;
  }
}

function writeLocalDismissed(uid: string | null | undefined, set: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getStorageKey(uid), JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage errors
  }
}

interface TabInstructionBannerProps {
  dismissedGuides?: string[];
  isProfileLoading?: boolean;
}

export function TabInstructionBanner({
  dismissedGuides,
  isProfileLoading = false,
}: TabInstructionBannerProps) {
  const pathname = usePathname();
  const { user, isUserLoading } = useUser();
  const firestore = useFirestore();
  const [activeGuide, setActiveGuide] = useState<TabInstruction | null>(null);
  const [localVersion, setLocalVersion] = useState(0);

  useEffect(() => {
    // Default hidden until auth + profile dismissal state finish loading (prevents flash)
    if (!pathname || isUserLoading) {
      setActiveGuide(null);
      return;
    }

    const match = TAB_INSTRUCTIONS.find(inst => inst.match(pathname));
    if (!match) {
      setActiveGuide(null);
      return;
    }

    const uid = user?.uid;
    const localSet = readLocalDismissed(uid);
    const firestoreSet = new Set(Array.isArray(dismissedGuides) ? dismissedGuides : []);

    // If dismissed in Firestore or legacy localStorage, mirror into localStorage and stay hidden
    if (firestoreSet.has(match.key) || hasLegacyDismissal(uid, match.key)) {
      if (!localSet.has(match.key)) {
        localSet.add(match.key);
        writeLocalDismissed(uid, localSet);
      }
      setActiveGuide(null);
      return;
    }

    if (localSet.has(match.key)) {
      setActiveGuide(null);
      return;
    }

    // For logged-in users, wait until Firestore profile finishes loading so another device's dismissal doesn't flicker
    if (uid && isProfileLoading) {
      setActiveGuide(null);
      return;
    }

    setActiveGuide(match);
  }, [pathname, user, isUserLoading, isProfileLoading, dismissedGuides, localVersion]);

  const handleDismiss = useCallback(() => {
    if (!activeGuide) return;
    const key = activeGuide.key;
    const uid = user?.uid;

    // 1. Hide immediately + mirror to localStorage
    setActiveGuide(null);
    const localSet = readLocalDismissed(uid);
    localSet.add(key);
    writeLocalDismissed(uid, localSet);
    setLocalVersion(v => v + 1);

    // 2. Persist to Firestore profile so it never shows again across devices/sessions
    if (uid && firestore) {
      updateDoc(doc(firestore, 'users', uid), {
        dismissedGuides: arrayUnion(key),
      }).catch(() => {
        // Non-fatal: localStorage already prevents re-showing on this browser
      });
    }
  }, [activeGuide, user, firestore]);

  if (!activeGuide) return null;

  return (
    <div
      role="status"
      className="mb-4 flex items-center justify-between gap-4 rounded-lg border border-white/10 bg-white/[0.03] px-4 py-3"
    >
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-slate-100">{activeGuide.title}</h3>
        <p className="mt-0.5 text-xs leading-snug text-slate-400 sm:text-sm">
          {activeGuide.body}
        </p>
      </div>
      <button
        type="button"
        onClick={handleDismiss}
        className="shrink-0 rounded-md border border-white/10 bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white"
      >
        Got it
      </button>
    </div>
  );
}
