'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useUser, useFirestore, useDoc, useMemoFirebase, useAuth } from '@/firebase';
import { useAppMode } from '@/context/AppModeContext';
import { OddsFormatToggle } from '@/context/OddsFormatContext';
import { isUserAdmin } from '@/lib/admin';
import { signOut } from 'firebase/auth';
import { doc } from 'firebase/firestore';
import type { UserProfile } from '@/lib/types';
import {
  Database,
  ShoppingCart,
  GraduationCap,
  Coins,
  Lock,
  LogIn,
  LogOut,
  Wallet,
  Gamepad2,
  Settings,
  User as UserIcon,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { BetSlip } from '@/components/dashboard/BetSlip';
import { ModelUpgradeModal } from '@/components/shared/ModelUpgradeModal';
import { ProUpgradeModal } from '@/components/dashboard/ProUpgradeModal';
import { TabInstructionBanner } from '@/components/shared/TabInstructionBanner';
import { VerifyEmailBanner } from '@/components/shared/VerifyEmailBanner';
import { FooterDisclaimer } from '@/components/layout/FooterDisclaimer';

const TOP_NAV_LINKS = [
  { href: '/dashboard', label: 'Games', match: (p: string) => p === '/dashboard' },
  { href: '/player-props', label: 'Props', match: (p: string) => p === '/player-props' },
  { href: '/parlay-builder', label: 'Parlays', match: (p: string) => p === '/parlay-builder' },
  {
    href: '/model',
    label: 'Models',
    match: (p: string) => p === '/model' || p === '/soccer-cl' || p === '/soccer-pl',
  },
  { href: '/my-picks', label: 'My Picks', match: (p: string) => p === '/my-picks' },
  { href: '/stats', label: 'My Stats', match: (p: string) => p === '/stats' },
  { href: '/accuracy', label: 'Track Record', match: (p: string) => p === '/accuracy' },
];

export function SiteLayout({ children }: { children: React.ReactNode }) {
  const { user, isUserLoading } = useUser();
  const { isRealMoneyMode, toggleRealMoneyMode } = useAppMode();
  const auth = useAuth();
  const firestore = useFirestore();
  const pathname = usePathname();
  const router = useRouter();

  const isPublicAuthPath = pathname === '/login' || pathname === '/signup' || pathname === '/forgot-password';
  const isPublicInfoPath = pathname === '/' || pathname === '/terms' || pathname === '/privacy';
  const isPublicPath = isPublicAuthPath || isPublicInfoPath;

  useEffect(() => {
    if (!isUserLoading) {
      if (!user && !isPublicPath) {
        router.push('/login');
      } else if (user && !user.isAnonymous && isPublicAuthPath) {
        router.push('/dashboard');
      }
    }
  }, [user, isUserLoading, isPublicPath, isPublicAuthPath, router]);

  const userProfileRef = useMemoFirebase(
    () => (user && firestore ? doc(firestore, 'users', user.uid) : null),
    [user, firestore]
  );
  const { data: userProfile, isLoading: isProfileLoading } = useDoc<UserProfile>(userProfileRef);
  const isProUser = Boolean(
    userProfile && (
      userProfile.isPro === true ||
      userProfile.membershipTier === 'Stat Elite' ||
      userProfile.membershipTier === 'Sharp Elite'
    )
  );
  const [modelUpgradeOpen, setModelUpgradeOpen] = useState(false);
  const [proCheckoutOpen, setProCheckoutOpen] = useState(false);

  const showNav = !isPublicPath;

  let content = children;

  if (isUserLoading) {
    content = (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="w-8 h-8 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  } else if (!user && !isPublicPath) {
    content = null;
  }

  return (
    <div
      className={cn(
        "min-h-screen bg-slate-950 text-slate-100 font-sans transition-colors duration-500",
        isRealMoneyMode && "selection:bg-emerald-500/30"
      )}
    >
      {/* ── Real Money Mode Watermark Banner ── */}
      {isRealMoneyMode && (
        <div className="fixed top-0 left-0 right-0 z-[100] h-6 bg-emerald-500/10 backdrop-blur-sm pointer-events-none flex items-center justify-center overflow-hidden border-b border-emerald-500/20">
          <div className="flex animate-[slide_10s_linear_infinite] whitespace-nowrap text-[10px] font-bold tracking-[0.2em] text-emerald-400/60 uppercase">
            {[...Array(20)].map((_, i) => (
              <span key={i} className="mx-8 flex items-center gap-2">
                <Wallet className="h-2.5 w-2.5" />
                Real Money Mode Active
              </span>
            ))}
          </div>
        </div>
      )}

      {showNav && (
        <header
          className={cn(
            "sticky top-0 z-30 w-full border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-xl transition-all duration-300",
            isRealMoneyMode && "mt-6 border-emerald-500/20 shadow-[0_4px_20px_-4px_rgba(16,185,129,0.1)]"
          )}
        >
          <div className="mx-auto flex h-12 max-w-[1400px] items-center gap-7 px-6">

            {/* ── Brand ── */}
            <Link href="/dashboard" className="flex items-center gap-2 flex-shrink-0 group">
              <img
                src="/statloq-icon-header.png"
                alt="Stat Loq"
                draggable={false}
                className="h-7 w-auto object-contain transition-transform group-hover:scale-105"
              />
              <span className="text-[15px] font-extrabold tracking-[0.04em] uppercase text-white">
                Stat{' '}
                <span
                  className={cn(
                    "transition-colors",
                    isRealMoneyMode ? "text-emerald-400" : "text-[#01BDC6]"
                  )}
                >
                  Loq
                </span>
              </span>
            </Link>

            {/* ── Flattened Typography-Only Nav ── */}
            <nav className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto no-scrollbar">
              {TOP_NAV_LINKS.filter(link => link.href !== '/accuracy' || isProUser).map(link => {
                const active = link.match(pathname || '');
                const isLockedModelTab = link.href === '/model' && !isProUser;
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    onClick={e => {
                      if (isLockedModelTab && !isUserLoading && !isProfileLoading) {
                        e.preventDefault();
                        setModelUpgradeOpen(true);
                      }
                    }}
                    className={cn(
                      'relative flex items-center h-12 px-2.5 text-[14px] font-medium whitespace-nowrap transition-colors',
                      active ? 'text-white' : 'text-slate-400 hover:text-white'
                    )}
                  >
                    <span>{link.label}</span>
                    {isLockedModelTab && (
                      <Lock className="ml-1 h-3 w-3 text-emerald-400/90 shrink-0" aria-label="Pro feature" />
                    )}
                    {active && (
                      <span
                        className={cn(
                          'absolute bottom-0 left-2.5 right-2.5 h-[2px] rounded-full transition-colors',
                          isRealMoneyMode ? 'bg-emerald-400' : 'bg-brand-400'
                        )}
                      />
                    )}
                  </Link>
                );
              })}
            </nav>

              {/* ── User controls ── */}
            <div className="flex-shrink-0 flex items-center gap-3 ml-auto pl-3 bg-slate-950 z-20">
              {/* ── Real Money Mode Toggle Switch (Brought Back in a Sleek Pill) ── */}
              <div
                className="flex items-center gap-2 bg-slate-900/80 border border-slate-800 px-3 py-1 rounded-full shadow-inner"
                title={`Real Money Mode: ${isRealMoneyMode ? 'Active (Live)' : 'Off (Simulation Mode)'}`}
              >
                <div
                  className={cn(
                    "flex items-center gap-1.5 text-xs font-semibold transition-colors",
                    !isRealMoneyMode ? "text-brand-400 font-bold" : "text-slate-500"
                  )}
                >
                  <Gamepad2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Sim</span>
                </div>

                <Switch
                  checked={isRealMoneyMode}
                  onCheckedChange={toggleRealMoneyMode}
                  className={cn(
                    "data-[state=checked]:bg-emerald-500",
                    "data-[state=unchecked]:bg-brand-500",
                    "cursor-pointer"
                  )}
                  aria-label="Toggle Real Money Mode"
                />

                <div
                  className={cn(
                    "flex items-center gap-1.5 text-xs font-semibold transition-colors",
                    isRealMoneyMode ? "text-emerald-400 font-bold" : "text-slate-500"
                  )}
                >
                  <Wallet className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Live</span>
                </div>
              </div>

              {/* ── Coin Balance / Subtle Store Link (Pill Styled) ── */}
              <div className="flex items-center gap-2">
                {!isRealMoneyMode && (
                  isUserLoading || isProfileLoading ? (
                    <div className="flex items-center gap-2 bg-slate-800 px-3 py-1.5 rounded-full">
                      <Skeleton className="h-4 w-4 rounded-full" />
                      <Skeleton className="h-4 w-14" />
                    </div>
                  ) : userProfile ? (
                    <Link
                      href="/store"
                      className="flex items-center gap-1.5 bg-slate-800/80 hover:bg-slate-800 border border-slate-700/60 px-3.5 py-1.5 rounded-full text-sm font-semibold text-amber-400 transition-colors shadow-sm"
                      title="Open Store & Top Up Coins"
                    >
                      <Coins className="h-4 w-4" />
                      <span>{(userProfile.balance ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
                    </Link>
                  ) : null
                )}

                {/* ── Profile Dropdown (Includes Store & Coaching) ── */}
                {isUserLoading ? (
                  <Skeleton className="h-8 w-8 rounded-full" />
                ) : user ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="relative h-8 w-8 rounded-full border border-slate-700/50 hover:bg-slate-800 cursor-pointer"
                      >
                        <Avatar className="h-7 w-7">
                          {(user.photoURL || userProfile?.photoURL) && (
                            <AvatarImage src={user.photoURL || userProfile?.photoURL || ''} alt={user.displayName || userProfile?.displayName || 'User'} />
                          )}
                          <AvatarFallback className="bg-slate-800 text-slate-300 font-semibold text-xs">
                            {(user.displayName || userProfile?.displayName)
                              ? (user.displayName || userProfile?.displayName)!.slice(0, 2).toUpperCase()
                              : <UserIcon className="h-4 w-4" />}
                          </AvatarFallback>
                        </Avatar>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      className="w-60 mt-1 border-slate-800/80 bg-slate-950/95 backdrop-blur-xl text-slate-200 shadow-xl rounded-2xl p-1.5"
                      align="end"
                      forceMount
                    >
                      <DropdownMenuLabel className="font-normal px-2.5 py-1.5">
                        <div className="flex flex-col space-y-1">
                          <p className="text-sm font-medium leading-none text-slate-100">
                            {user.isAnonymous
                              ? "Anonymous User"
                              : (user.displayName || userProfile?.displayName || (user.email ? user.email.split('@')[0] : 'User'))}
                          </p>
                          {user.email && <p className="text-xs leading-none text-slate-400">{user.email}</p>}
                        </div>
                      </DropdownMenuLabel>
                      <DropdownMenuSeparator className="bg-slate-800/80" />

                      {/* Store */}
                      <DropdownMenuItem asChild className="cursor-pointer hover:bg-slate-800/80 focus:bg-slate-800/80 text-slate-300 rounded-xl">
                        <Link href="/store" className="flex items-center justify-between w-full px-2 py-1.5">
                          <div className="flex items-center">
                            <ShoppingCart className="mr-2.5 h-4 w-4 text-amber-400" />
                            <span>Store</span>
                          </div>
                          <span className="text-[10px] font-bold bg-amber-400/10 text-amber-300 border border-amber-400/20 px-1.5 py-0.5 rounded-full">
                            Coins
                          </span>
                        </Link>
                      </DropdownMenuItem>

                      {/* Coaching (To Be Continued) */}
                      <DropdownMenuItem asChild className="cursor-pointer hover:bg-slate-800/80 focus:bg-slate-800/80 text-slate-300 rounded-xl">
                        <Link href="/coaching" className="flex items-center justify-between w-full px-2 py-1.5">
                          <div className="flex items-center">
                            <GraduationCap className="mr-2.5 h-4 w-4 text-indigo-400" />
                            <span>Coaching</span>
                          </div>
                          <span className="text-[9px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 px-1.5 py-0.5 rounded-full">
                            To Be Continued
                          </span>
                        </Link>
                      </DropdownMenuItem>

                      <DropdownMenuSeparator className="bg-slate-800/80" />

                      {/* Odds Format */}
                      <div className="px-2.5 py-2 flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-400">Odds</span>
                        <OddsFormatToggle />
                      </div>

                      <DropdownMenuSeparator className="bg-slate-800/80" />

                      {/* Data Feeds (moved out of main nav) */}
                      <DropdownMenuItem
                        className="cursor-pointer hover:bg-slate-800/80 focus:bg-slate-800/80 text-slate-300 rounded-xl px-2 py-1.5"
                        onClick={() => router.push('/data')}
                      >
                        <Database className="mr-2.5 h-4 w-4 text-slate-400" />
                        <span>Data &amp; Sync</span>
                      </DropdownMenuItem>

                      {/* Settings */}
                      <DropdownMenuItem
                        className="cursor-pointer hover:bg-slate-800/80 focus:bg-slate-800/80 text-slate-300 rounded-xl px-2 py-1.5"
                        onClick={() => router.push('/settings')}
                      >
                        <Settings className="mr-2.5 h-4 w-4 text-slate-400" />
                        <span>Settings</span>
                      </DropdownMenuItem>

                      {/* Log out */}
                      <DropdownMenuItem
                        className="cursor-pointer hover:bg-slate-800/80 focus:bg-slate-800/80 text-rose-400 focus:text-rose-400 rounded-xl px-2 py-1.5"
                        onClick={async () => {
                          try {
                            await signOut(auth);
                          } catch (e) {
                            console.error('Sign out error:', e);
                          }
                          router.push('/login');
                        }}
                      >
                        <LogOut className="mr-2.5 h-4 w-4" />
                        <span>Log out</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <Button
                    asChild
                    size="sm"
                    className={cn(
                      "text-white rounded-full h-8 px-4 text-[13px] font-semibold shadow-lg transition-all",
                      isRealMoneyMode
                        ? "bg-emerald-500 hover:bg-emerald-400 shadow-emerald-500/20"
                        : "bg-brand-500 hover:bg-brand-400 shadow-brand-500/20"
                    )}
                  >
                    <Link href="/login">
                      <LogIn className="h-3.5 w-3.5 mr-1.5" />
                      Login
                    </Link>
                  </Button>
                )}
              </div>
            </div>

          </div>
        </header>
      )}
      <main
        className={cn(
          pathname === '/' ? 'w-full p-0' : 'mx-auto max-w-[1400px] px-6 py-6'
        )}
      >
        {showNav && <VerifyEmailBanner />}
        {showNav && (
          <TabInstructionBanner
            dismissedGuides={userProfile?.dismissedGuides}
            isProfileLoading={isProfileLoading}
          />
        )}
        {content}
      </main>
      {pathname !== '/' && <FooterDisclaimer />}
      {showNav && <BetSlip />}
      <ModelUpgradeModal
        isOpen={modelUpgradeOpen}
        onClose={() => setModelUpgradeOpen(false)}
        onUpgrade={() => {
          setModelUpgradeOpen(false);
          setProCheckoutOpen(true);
        }}
      />
      <ProUpgradeModal
        isOpen={proCheckoutOpen}
        onClose={() => setProCheckoutOpen(false)}
      />
    </div>
  );
}