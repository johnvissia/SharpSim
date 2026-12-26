'use client';

import React, { useEffect, useCallback, useSyncExternalStore } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import { useUser, useFirestore, useDoc, useMemoFirebase } from '@/firebase';
import { resolveTeamLogo } from '@/lib/retro-logos';

const STORAGE_KEY = 'statloq_retro_logos';

// Module-level store so updates work instantaneously across all components
// even during React Fast Refresh / HMR where a newly added Provider may not have remounted yet.
let currentValue = false;
let hydratedFromStorage = false;
let lastLocalWriteAt = 0;
const listeners = new Set<() => void>();

function readStoredValue(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeStore(next: boolean, persist = true) {
  currentValue = next;
  if (persist && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      // Ignore storage access errors
    }
  }
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): boolean {
  return currentValue;
}

function getServerSnapshot(): boolean {
  return false;
}

export function RetroLogosProvider({ children }: { children: React.ReactNode }) {
  const { user } = useUser();
  const firestore = useFirestore();

  const userProfileRef = useMemoFirebase(
    () => (user && firestore ? doc(firestore, 'users', user.uid) : null),
    [user, firestore]
  );
  const { data: userProfile } = useDoc<{ retroLogos?: boolean }>(userProfileRef);

  // Hydrate once from localStorage after mount (avoids SSR hydration mismatch)
  useEffect(() => {
    if (!hydratedFromStorage) {
      hydratedFromStorage = true;
      const saved = readStoredValue();
      if (saved !== currentValue) {
        writeStore(saved, false);
      }
    }

    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        writeStore(e.newValue === 'true', false);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Sync from Firestore profile when signed in (ignore briefly right after a local toggle)
  useEffect(() => {
    if (typeof userProfile?.retroLogos === 'boolean') {
      if (Date.now() - lastLocalWriteAt < 3000) return;
      if (userProfile.retroLogos !== currentValue) {
        writeStore(userProfile.retroLogos, true);
      }
    }
  }, [userProfile?.retroLogos]);

  return <>{children}</>;
}

export function useRetroLogos() {
  const retroLogos = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const { user } = useUser();
  const firestore = useFirestore();

  // Ensure initial hydration even if Provider hasn't remounted during HMR
  useEffect(() => {
    if (!hydratedFromStorage) {
      hydratedFromStorage = true;
      const saved = readStoredValue();
      if (saved !== currentValue) {
        writeStore(saved, false);
      }
    }
  }, []);

  const setRetroLogos = useCallback(
    (next: boolean) => {
      lastLocalWriteAt = Date.now();
      writeStore(next, true);
      if (user && firestore) {
        setDoc(doc(firestore, 'users', user.uid), { retroLogos: next }, { merge: true }).catch(err => {
          console.warn('Failed to persist retroLogos preference:', err);
        });
      }
    },
    [user, firestore]
  );

  const toggleRetroLogos = useCallback(() => {
    setRetroLogos(!currentValue);
  }, [setRetroLogos]);

  const getTeamLogo = useCallback(
    (teamName?: string | null, sport?: string | null, fallbackUrl?: string | null) =>
      resolveTeamLogo(teamName, sport, fallbackUrl, retroLogos),
    [retroLogos]
  );

  return { retroLogos, setRetroLogos, toggleRetroLogos, getTeamLogo };
}
