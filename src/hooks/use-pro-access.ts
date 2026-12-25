'use client';

import { doc } from 'firebase/firestore';
import { useUser, useFirestore, useDoc, useMemoFirebase } from '@/firebase';
import type { UserProfile } from '@/lib/types';

/**
 * Single client-side source of truth for Pro membership access.
 * Matches server-side rule (`isPro === true || membershipTier === 'Stat Elite' || membershipTier === 'Sharp Elite'`).
 */
export function useProAccess() {
  const { user, isUserLoading } = useUser();
  const firestore = useFirestore();

  const userProfileRef = useMemoFirebase(
    () => (user && firestore ? doc(firestore, 'users', user.uid) : null),
    [user, firestore]
  );

  const { data: userProfile, isLoading: isProfileLoading } = useDoc<UserProfile>(userProfileRef);

  const isPro = Boolean(
    userProfile && (
      userProfile.isPro === true ||
      userProfile.membershipTier === 'Stat Elite' ||
      userProfile.membershipTier === 'Sharp Elite'
    )
  );

  return {
    isPro,
    isLoading: isUserLoading || (Boolean(user) && isProfileLoading),
    user,
    userProfile,
  };
}
