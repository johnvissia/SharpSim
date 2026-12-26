'use client';

import { useState, useEffect } from 'react';
import { useUser, useAuth, useFirestore } from '@/firebase';
import { doc, setDoc } from 'firebase/firestore';
import { updateProfile, sendPasswordResetEmail, signOut } from 'firebase/auth';
import { useRouter } from 'next/navigation';
import {
  Settings as SettingsIcon,
  User,
  DollarSign,
  SlidersHorizontal,
  Shield,
  Star,
  Edit2,
  Check,
  X,
  KeyRound,
  Loader2,
  AlertTriangle,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { ManagePlanModal } from '@/components/dashboard/ManagePlanModal';
import { useAppMode } from '@/context/AppModeContext';
import { OddsFormatToggle } from '@/context/OddsFormatContext';
import { useRetroLogos } from '@/context/RetroLogosContext';
import { useProAccess } from '@/hooks/use-pro-access';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const AVAILABLE_LEAGUES = [
  { id: 'EPL', name: 'English Premier League', sport: 'Soccer', badge: '⚽ EPL' },
  { id: 'UCL', name: 'UEFA Champions League', sport: 'Soccer', badge: '🏆 UCL' },
  { id: 'MLS', name: 'Major League Soccer', sport: 'Soccer', badge: '⚽ MLS' },
  { id: 'NBA', name: 'National Basketball Association', sport: 'Basketball', badge: '🏀 NBA' },
  { id: 'NCAAM', name: "Men's College Basketball", sport: 'Basketball', badge: '🏀 NCAAM' },
  { id: 'MLB', name: 'Major League Baseball', sport: 'Baseball', badge: '⚾ MLB' },
  { id: 'NHL', name: 'National Hockey League', sport: 'Hockey', badge: '🏒 NHL' },
  { id: 'NFL', name: 'National Football League', sport: 'Football', badge: '🏈 NFL' },
];

const USER_META_STORAGE_KEY = 'statloq_user_meta_v1';
const FAV_LEAGUES_STORAGE_KEY = 'statloq_favorite_leagues';

function syncFavoriteLeaguesStorage(uid: string | undefined, updated: string[]) {
  try {
    localStorage.setItem(FAV_LEAGUES_STORAGE_KEY, JSON.stringify(updated));
    const rawMeta = localStorage.getItem(USER_META_STORAGE_KEY);
    if (rawMeta) {
      const parsed = JSON.parse(rawMeta);
      if (parsed && (!uid || parsed.uid === uid)) {
        localStorage.setItem(
          USER_META_STORAGE_KEY,
          JSON.stringify({ ...parsed, favoriteLeagues: updated, fetchedAt: Date.now() })
        );
      }
    }
  } catch {
    // Ignore storage errors
  }
}

export default function SettingsPage() {
  const { user, isUserLoading } = useUser();
  const auth = useAuth();
  const firestore = useFirestore();
  const router = useRouter();
  const { toast } = useToast();
  const { isRealMoneyMode, toggleRealMoneyMode: toggleAppRealMoneyMode } = useAppMode();
  const { retroLogos, setRetroLogos } = useRetroLogos();
  const { isPro, isLoading: isProLoading, userProfile } = useProAccess();

  const [isUpgradeModalOpen, setIsUpgradeModalOpen] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [isSavingName, setIsSavingName] = useState(false);
  const [isSendingReset, setIsSendingReset] = useState(false);

  // Secondary verification modal states for Danger Zone actions
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [isResettingHistory, setIsResettingHistory] = useState(false);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);

  const [localFavoriteLeagues, setLocalFavoriteLeagues] = useState<string[]>([]);
  const [optimisticFavoriteLeagues, setOptimisticFavoriteLeagues] = useState<string[] | null>(null);

  const membershipTier = isPro
    ? (userProfile?.membershipTier === 'Sharp Elite' ? 'Sharp Elite' : 'Stat Elite')
    : 'Free Tier';

  const expectedDeletePhrase = user?.email ? user.email.trim().toLowerCase() : 'DELETE';
  const isResetConfirmed = resetConfirmText.trim().toUpperCase() === 'RESET';
  const isDeleteConfirmed = user?.email
    ? deleteConfirmText.trim().toLowerCase() === expectedDeletePhrase
    : deleteConfirmText.trim().toUpperCase() === 'DELETE';

  useEffect(() => {
    if (!isUserLoading && !user) {
      router.push('/login');
    }
  }, [user, isUserLoading, router]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(FAV_LEAGUES_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) setLocalFavoriteLeagues(parsed);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Once Firestore profile arrives with favoriteLeagues, keep localStorage in sync with the source of truth
  useEffect(() => {
    if (Array.isArray(userProfile?.favoriteLeagues)) {
      const serverLeagues = Array.from(new Set(userProfile.favoriteLeagues));
      setOptimisticFavoriteLeagues(null);
      setLocalFavoriteLeagues(serverLeagues);
      syncFavoriteLeaguesStorage(user?.uid, serverLeagues);
    }
  }, [userProfile?.favoriteLeagues, user?.uid]);

  useEffect(() => {
    if (user) {
      setNameInput(user.displayName || userProfile?.displayName || '');
    }
  }, [user, userProfile]);

  const handleToggleRealMoneyMode = () => {
    const nextMode = !isRealMoneyMode;
    toggleAppRealMoneyMode();
    if (nextMode) {
      toast({
        title: 'Real Money Mode Enabled',
        description: 'You are now tracking real sportsbook odds and balances.',
      });
    } else {
      toast({
        title: 'Free Play Mode',
        description: 'You are back to simulated betting.',
      });
    }
  };

  const handleSaveName = async () => {
    if (!user) return;
    const trimmed = nameInput.trim();
    setIsSavingName(true);
    try {
      await updateProfile(user, { displayName: trimmed });
      if (firestore) {
        const userRef = doc(firestore, 'users', user.uid);
        await setDoc(userRef, { displayName: trimmed }, { merge: true });
      }
      setIsEditingName(false);
      toast({ title: 'Name Updated', description: 'Your display name has been updated.' });
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Update Failed', description: e.message || 'Could not update name.' });
    } finally {
      setIsSavingName(false);
    }
  };

  const handleSendPasswordReset = async () => {
    if (!user?.email || !auth) return;
    setIsSendingReset(true);
    try {
      await sendPasswordResetEmail(auth, user.email);
      toast({
        title: 'Password Reset Email Sent',
        description: `Instructions have been sent to ${user.email}.`,
      });
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Failed to Send', description: e.message || 'Could not send reset email.' });
    } finally {
      setIsSendingReset(false);
    }
  };

  const handleResetBettingHistory = async () => {
    if (!user || !isResetConfirmed) return;
    setIsResettingHistory(true);
    try {
      const token = await user.getIdToken(true);
      const res = await fetch('/api/user/reset-history', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to reset betting history.');
      }
      try {
        localStorage.removeItem(USER_META_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      toast({
        title: 'History Reset',
        description: 'Your betting history and performance stats have been cleared.',
      });
      setResetModalOpen(false);
      setResetConfirmText('');
      window.location.reload();
    } catch (e: any) {
      toast({
        variant: 'destructive',
        title: 'Reset Failed',
        description: e.message || 'Could not reset history.',
      });
    } finally {
      setIsResettingHistory(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!user || !isDeleteConfirmed) return;
    setIsDeletingAccount(true);
    try {
      const token = await user.getIdToken(true);
      const res = await fetch('/api/user/delete-account', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to delete account.');
      }
      try {
        localStorage.removeItem(USER_META_STORAGE_KEY);
        localStorage.removeItem(FAV_LEAGUES_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      setDeleteModalOpen(false);
      setDeleteConfirmText('');
      toast({
        title: 'Account Deleted',
        description: 'Your account and personal data have been permanently removed.',
      });
      try {
        await signOut(auth);
      } catch {
        // Auth user is already deleted server-side
      }
      router.push('/signup');
    } catch (e: any) {
      toast({
        variant: 'destructive',
        title: 'Deletion Failed',
        description: e.message || 'Could not delete account.',
      });
      setIsDeletingAccount(false);
    }
  };

  const favoriteLeagues =
    optimisticFavoriteLeagues ??
    (Array.isArray(userProfile?.favoriteLeagues) ? userProfile.favoriteLeagues : localFavoriteLeagues);

  const handleToggleFavoriteLeague = async (leagueId: string) => {
    const isCurrentlyFavorite = favoriteLeagues.includes(leagueId);
    const updated = isCurrentlyFavorite
      ? favoriteLeagues.filter(l => l !== leagueId)
      : Array.from(new Set([...favoriteLeagues, leagueId]));

    setOptimisticFavoriteLeagues(updated);
    setLocalFavoriteLeagues(updated);
    syncFavoriteLeaguesStorage(user?.uid, updated);

    if (user && firestore) {
      try {
        const userRef = doc(firestore, 'users', user.uid);
        await setDoc(userRef, { favoriteLeagues: updated }, { merge: true });
      } catch (err) {
        console.warn('Failed to update favoriteLeagues in Firestore:', err);
        setOptimisticFavoriteLeagues(null);
        toast({
          variant: 'destructive',
          title: 'Could not save favorites',
          description: 'Please try again.',
        });
        return;
      }
    }

    toast({
      title: isCurrentlyFavorite ? 'Removed from Favorites' : 'Added to Favorites',
      description: isCurrentlyFavorite
        ? `${leagueId} removed from your favorite leagues.`
        : `${leagueId} is now in your favorite leagues!`,
    });
  };

  if (isUserLoading || !user) {
    return (
      <div className="flex justify-center items-center h-64 text-slate-400">
        Loading settings...
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto w-full space-y-8 animate-in fade-in duration-500 pb-12">
      <div className="flex items-center gap-3">
        <div className="p-3 bg-brand-500/20 text-brand-400 rounded-xl">
          <SettingsIcon className="w-8 h-8" />
        </div>
        <div>
          <h1 className="text-3xl font-black text-white tracking-tight">Settings</h1>
          <p className="text-slate-400">Manage your account preferences and app behavior.</p>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        {/* Profile & Account */}
        <div className="bg-[#1a1c23] border border-slate-800/60 rounded-2xl p-6 flex flex-col justify-between shadow-lg">
          {/* Header */}
          <div className="flex justify-between items-start mb-8">
            <div>
              <div className="flex items-center gap-2 text-xl font-bold text-slate-100 mb-1">
                <User className="w-5 h-5 text-emerald-500" />
                Profile &amp; Account
              </div>
              <div className="text-[10px] font-bold text-slate-500 tracking-[0.2em] uppercase">
                Identity Management
              </div>
            </div>
            <div className="w-14 h-14 rounded-xl bg-slate-800 border-2 border-slate-700 overflow-hidden flex items-center justify-center shadow-[0_0_15px_rgba(16,185,129,0.05)] relative">
              <div className="absolute inset-0 bg-gradient-to-tr from-emerald-900/20 to-transparent" />
              <User className="w-6 h-6 text-emerald-500/70" />
            </div>
          </div>

          {/* Content Fields */}
          <div className="space-y-5">
            {/* Display Name */}
            <div className="flex justify-between items-end pb-4 border-b border-slate-800/50">
              <div className="flex-1 mr-4">
                <p className="text-[10px] font-bold text-slate-500 tracking-wider mb-1 uppercase">Display Name</p>
                {isEditingName ? (
                  <div className="flex items-center gap-2 mt-1">
                    <input
                      type="text"
                      value={nameInput}
                      onChange={e => setNameInput(e.target.value)}
                      placeholder="Enter display name"
                      className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1 text-sm text-slate-100 focus:outline-none focus:border-brand-500 w-full max-w-[200px]"
                    />
                    <button
                      onClick={handleSaveName}
                      disabled={isSavingName}
                      className="p-1.5 bg-emerald-500/20 text-emerald-400 rounded-lg hover:bg-emerald-500/30 transition-colors"
                      title="Save"
                    >
                      {isSavingName ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    </button>
                    <button
                      onClick={() => {
                        setIsEditingName(false);
                        setNameInput(user.displayName || userProfile?.displayName || '');
                      }}
                      className="p-1.5 bg-slate-800 text-slate-400 rounded-lg hover:bg-slate-700 transition-colors"
                      title="Cancel"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <p className="text-slate-200 text-sm font-medium">
                    {user.displayName || userProfile?.displayName || 'Not set'}
                  </p>
                )}
              </div>
              {!isEditingName && (
                <button
                  onClick={() => setIsEditingName(true)}
                  className="text-emerald-500 text-sm font-semibold hover:text-emerald-400 transition-colors flex items-center gap-1"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  Edit
                </button>
              )}
            </div>

            {/* Email */}
            <div className="flex justify-between items-end pb-4 border-b border-slate-800/50">
              <div>
                <p className="text-[10px] font-bold text-slate-500 tracking-wider mb-1 uppercase">Email</p>
                <p className="text-slate-200 text-sm font-medium">
                  {user.email || (user.isAnonymous ? 'Anonymous Session' : 'No email attached')}
                </p>
              </div>
              {user.email && (
                <button
                  onClick={handleSendPasswordReset}
                  disabled={isSendingReset}
                  className="text-emerald-500 text-sm font-semibold hover:text-emerald-400 transition-colors flex items-center gap-1"
                  title="Send password reset link"
                >
                  {isSendingReset ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="w-3.5 h-3.5" />
                  )}
                  Reset Password
                </button>
              )}
            </div>

            {/* User ID */}
            <div className="flex justify-between items-end pb-4 border-b border-slate-800/50">
              <div>
                <p className="text-[10px] font-bold text-slate-500 tracking-wider mb-1 uppercase">User ID</p>
                <p className="text-slate-400 font-mono text-xs">{user.uid}</p>
              </div>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(user.uid);
                  toast({ title: 'Copied!', description: 'User ID copied to clipboard.' });
                }}
                className="text-emerald-500 text-sm font-semibold hover:text-emerald-400 transition-colors"
              >
                Copy
              </button>
            </div>

            {/* Membership Tier */}
            <div className="flex justify-between items-end">
              <div>
                <p className="text-[10px] font-bold text-slate-500 tracking-wider mb-1 uppercase">Membership Tier</p>
                {isProLoading ? (
                  <div className="flex items-center gap-2 py-0.5">
                    <div className="h-5 w-24 rounded bg-slate-800 animate-pulse" />
                    <div className="h-4 w-12 rounded bg-slate-800 animate-pulse" />
                  </div>
                ) : (
                  <div className="flex items-center gap-3">
                    <span className={`${isPro ? 'text-emerald-500' : 'text-slate-300'} font-bold text-base`}>
                      {membershipTier}
                    </span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase tracking-wider border ${
                        isPro
                          ? 'bg-[#1d3b2b] text-emerald-400 border-emerald-900/30'
                          : 'bg-slate-800 text-slate-400 border-slate-700'
                      }`}
                    >
                      {isPro ? 'Active' : 'Free'}
                    </span>
                  </div>
                )}
              </div>
              <button
                onClick={() => setIsUpgradeModalOpen(true)}
                disabled={isProLoading}
                className="bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 px-4 py-2 rounded-lg text-xs font-bold transition-colors"
              >
                Manage Plan
              </button>
            </div>
          </div>
        </div>

        {/* Preferences */}
        <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-6 backdrop-blur-sm space-y-6">
          <div className="flex items-center gap-2 text-lg font-bold text-white mb-2">
            <Shield className="w-5 h-5 text-brand-400" />
            App Preferences
          </div>

          {/* Real Money Mode Toggle */}
          <div className="flex items-center justify-between gap-4 pb-5 border-b border-slate-800/60">
            <div>
              <p className="text-white font-semibold flex items-center gap-2">
                <DollarSign className={`w-4 h-4 ${isRealMoneyMode ? 'text-emerald-400' : 'text-slate-400'}`} />
                Real Money Mode
              </p>
              <p className="text-sm text-slate-400">Track actual sportsbook bets instead of virtual currency.</p>
            </div>
            <button
              onClick={handleToggleRealMoneyMode}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none ${isRealMoneyMode ? 'bg-emerald-500' : 'bg-slate-600'}`}
              aria-label="Toggle Real Money Mode"
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${isRealMoneyMode ? 'translate-x-6' : 'translate-x-1'}`}
              />
            </button>
          </div>

          {/* Odds Format */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-5 border-b border-slate-800/60">
            <div>
              <p className="text-white font-semibold flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-indigo-400" />
                Odds Format
              </p>
              <p className="text-sm text-slate-400">
                Choose how odds display across Dashboard, Player Props, and Bet Slip.
              </p>
            </div>
            <OddsFormatToggle />
          </div>

          {/* 1990s Retro Logos Toggle */}
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-white font-semibold flex items-center gap-2">
                <Star className={`w-4 h-4 ${retroLogos ? 'text-teal-400 fill-teal-400' : 'text-slate-400'}`} />
                1990s Retro Logos
              </p>
              <p className="text-sm text-slate-400">
                Swap NBA, MLB, and NFL team logos to classic 1990s throwbacks.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                const next = !retroLogos;
                setRetroLogos(next);
                toast({
                  title: next ? 'Retro Logos Enabled' : 'Modern Logos Restored',
                  description: next
                    ? 'Switched NBA, MLB, and NFL teams to 1990s throwbacks.'
                    : 'Switched back to current team logos.',
                });
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none ${retroLogos ? 'bg-[#01BDC6]' : 'bg-slate-600'}`}
              aria-label="Toggle 1990s Retro Logos"
              aria-pressed={retroLogos}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${retroLogos ? 'translate-x-6' : 'translate-x-1'}`}
              />
            </button>
          </div>
        </div>
      </div>

      {/* Favorite Leagues Management */}
      <div className="bg-[#1a1c23] border border-slate-800/60 rounded-2xl p-6 shadow-lg space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2 text-xl font-bold text-slate-100">
              <Star className="w-5 h-5 text-amber-400 fill-amber-400" />
              Favorite Leagues
            </div>
            <p className="text-sm text-slate-400 mt-1">
              Pin leagues to customize your dashboard feeds and easily filter games under the Favorites tab.
            </p>
          </div>
          {favoriteLeagues.length > 0 && (
            <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-amber-400/10 text-amber-400 border border-amber-400/20 shrink-0">
              {favoriteLeagues.length} Active
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 pt-2">
          {AVAILABLE_LEAGUES.map(league => {
            const isFav = favoriteLeagues.includes(league.id);
            return (
              <button
                key={league.id}
                type="button"
                onClick={() => handleToggleFavoriteLeague(league.id)}
                className={`flex items-center justify-between p-3.5 rounded-xl border text-left transition-all ${
                  isFav
                    ? 'bg-amber-500/10 border-amber-500/40 text-white shadow-sm'
                    : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <div className="min-w-0 pr-2">
                  <div className="font-bold text-sm truncate flex items-center gap-1.5">
                    <span>{league.badge}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate mt-0.5">{league.name}</div>
                </div>
                <Star
                  className={`w-4 h-4 shrink-0 transition-colors ${
                    isFav ? 'fill-amber-400 text-amber-400' : 'text-slate-600'
                  }`}
                />
              </button>
            );
          })}
        </div>
      </div>

      {/* Danger Zone */}
      <div className="bg-red-950/20 border border-red-900/30 rounded-2xl p-6 backdrop-blur-sm mt-8 space-y-6">
        <div>
          <h3 className="text-red-400 font-bold text-lg flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-red-400" />
            Danger Zone
          </h3>
          <p className="text-sm text-slate-400 mt-1">
            Permanent and irreversible actions regarding your account and stored data.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          {/* Reset History Card */}
          <div className="bg-slate-900/60 border border-red-900/40 p-4 rounded-xl flex flex-col justify-between space-y-3">
            <div>
              <p className="text-sm font-bold text-slate-200">Reset Betting History</p>
              <p className="text-xs text-slate-400 mt-1">
                Permanently wipe all past and pending bets, reset win/loss stats, and restore your initial 100 coin bankroll.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setResetConfirmText('');
                setResetModalOpen(true);
              }}
              className="w-full bg-red-950/60 hover:bg-red-900 text-red-300 hover:text-white px-3 py-2 rounded-lg text-xs font-bold transition-colors border border-red-900/50 flex items-center justify-center gap-2"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Betting History
            </button>
          </div>

          {/* Delete Account Card */}
          <div className="bg-slate-900/60 border border-red-900/40 p-4 rounded-xl flex flex-col justify-between space-y-3">
            <div>
              <p className="text-sm font-bold text-slate-200">Delete Account Permanently</p>
              <p className="text-xs text-slate-400 mt-1">
                Permanently delete your login, profile, favorite leagues, and all betting analytics data.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setDeleteConfirmText('');
                setDeleteModalOpen(true);
              }}
              className="w-full bg-red-950/60 hover:bg-red-900 text-red-300 hover:text-white px-3 py-2 rounded-lg text-xs font-bold transition-colors border border-red-900/50 flex items-center justify-center gap-2"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Account
            </button>
          </div>
        </div>
      </div>

      {/* Reset Betting History Verification Modal */}
      <Dialog
        open={resetModalOpen}
        onOpenChange={open => {
          if (!isResettingHistory) {
            setResetModalOpen(open);
            if (!open) setResetConfirmText('');
          }
        }}
      >
        <DialogContent className="bg-[#1a1c23] border-red-900/50 text-slate-100 max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-400">
              <AlertTriangle className="w-5 h-5" />
              Reset Betting History?
            </DialogTitle>
            <DialogDescription className="text-slate-400 pt-1">
              This will permanently delete all of your past and pending bets, activity history, and win/loss stats, and reset your coin balance to <span className="text-slate-200 font-semibold">100</span>. Your account and membership tier will not be affected.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-2">
            <label htmlFor="confirm-reset-input" className="text-xs font-semibold text-slate-300 block">
              Type <span className="font-mono text-red-400">RESET</span> to confirm:
            </label>
            <input
              id="confirm-reset-input"
              type="text"
              value={resetConfirmText}
              onChange={e => setResetConfirmText(e.target.value)}
              placeholder="RESET"
              autoComplete="off"
              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white font-mono focus:outline-none focus:border-red-500"
            />
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <button
              type="button"
              disabled={isResettingHistory}
              onClick={() => {
                setResetModalOpen(false);
                setResetConfirmText('');
              }}
              className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!isResetConfirmed || isResettingHistory}
              onClick={handleResetBettingHistory}
              className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold transition-colors flex items-center justify-center gap-1.5"
            >
              {isResettingHistory ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              Permanently Reset History
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Account Verification Modal */}
      <Dialog
        open={deleteModalOpen}
        onOpenChange={open => {
          if (!isDeletingAccount) {
            setDeleteModalOpen(open);
            if (!open) setDeleteConfirmText('');
          }
        }}
      >
        <DialogContent className="bg-[#1a1c23] border-red-900/50 text-slate-100 max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-400">
              <Trash2 className="w-5 h-5" />
              Delete Account Permanently?
            </DialogTitle>
            <DialogDescription className="text-slate-400 pt-1">
              This action <span className="text-red-300 font-semibold">cannot be undone</span>. Your login, profile, membership record, bets, and analytics data will all be permanently erased.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-2">
            <label htmlFor="confirm-delete-input" className="text-xs font-semibold text-slate-300 block">
              Type{' '}
              <span className="font-mono text-red-400 break-all">
                {user.email ? user.email : 'DELETE'}
              </span>{' '}
              to confirm permanent deletion:
            </label>
            <input
              id="confirm-delete-input"
              type="text"
              value={deleteConfirmText}
              onChange={e => setDeleteConfirmText(e.target.value)}
              placeholder={user.email ? user.email : 'DELETE'}
              autoComplete="off"
              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white font-mono focus:outline-none focus:border-red-500"
            />
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <button
              type="button"
              disabled={isDeletingAccount}
              onClick={() => {
                setDeleteModalOpen(false);
                setDeleteConfirmText('');
              }}
              className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!isDeleteConfirmed || isDeletingAccount}
              onClick={handleDeleteAccount}
              className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-600 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold transition-colors flex items-center justify-center gap-1.5"
            >
              {isDeletingAccount ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              Permanently Delete Account
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ManagePlanModal
        isOpen={isUpgradeModalOpen}
        onClose={() => setIsUpgradeModalOpen(false)}
        isPro={isPro}
        membershipTier={membershipTier}
      />
    </div>
  );
}
