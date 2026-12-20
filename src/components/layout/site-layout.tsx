'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, Suspense } from 'react';
import { useUser, useFirestore, useDoc, useMemoFirebase, useAuth } from '@/firebase';
import { useAppMode } from '@/context/AppModeContext';
import { OddsFormatToggle } from '@/context/OddsFormatContext';
import { isUserAdmin } from '@/lib/admin';
import { signOut } from 'firebase/auth';
import { doc } from 'firebase/firestore';
import type { UserProfile } from '@/lib/types';
import {
  LayoutDashboard,
  Ticket,
  BarChart3,
  Database,
  BrainCircuit,
  Target,
  ShoppingCart,
  GraduationCap,
  Coins,
  LogIn,
  LogOut,
  Zap,
  Wallet,
  Gamepad2,
  Settings,
  User as UserIcon,
  History,
  Trophy,
  ChevronDown,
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
import { TabInstructionBanner } from '@/components/shared/TabInstructionBanner';
import { FooterDisclaimer } from '@/components/layout/FooterDisclaimer';

export const gameModelItems = [
  { href: '/model', id: 'game-models', label: 'Game Models', desc: 'Rankings & Edge Projections', icon: Trophy },
];

export const propModelItems = [
  { href: '/player-props', id: 'player-props', label: 'Player Props', desc: 'Individual Lines & Trends', icon: UserIcon },
  { href: '/prop-hub', id: 'prop-hub', label: 'Prop Hub', desc: 'Player Props Simulator', icon: Target },
];

export const modelItems = [...gameModelItems, ...propModelItems];

function ModelsDropdown({ isRealMoneyMode }: { isRealMoneyMode: boolean }) {
  const pathname = usePathname();
  const isModelActive = pathname === '/model' || pathname === '/player-props' || pathname === '/prop-hub' || pathname === '/soccer-cl' || pathname === '/soccer-pl';

  return (
    <div
      className={cn(
        'group relative flex items-center rounded-full text-[13px] font-medium transition-all duration-150',
        isModelActive
          ? 'text-white bg-slate-800 shadow-sm'
          : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
      )}
    >
      <Link
        href="/model"
        className="flex items-center gap-1.5 pl-3.5 pr-1.5 py-1.5 rounded-l-full hover:text-white transition-colors"
      >
        <BrainCircuit
          className={cn(
            'h-3.5 w-3.5 flex-shrink-0 transition-colors',
            isModelActive
              ? (isRealMoneyMode ? 'text-emerald-400' : 'text-brand-400')
              : 'text-slate-500 group-hover:text-slate-300'
          )}
          strokeWidth={2}
        />
        <span>Models</span>
      </Link>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="pr-3 pl-1 py-1.5 rounded-r-full hover:bg-slate-700/50 text-slate-400 hover:text-white transition-colors outline-none cursor-pointer"
            aria-label="Open Models sub-menu"
          >
            <ChevronDown className="h-3 w-3 opacity-60 ml-0.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-60 border-slate-800 bg-slate-950/95 backdrop-blur-xl text-slate-200 p-1.5 shadow-2xl rounded-2xl" align="start">
          <DropdownMenuLabel className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-2.5 py-1">
            Game Projections
          </DropdownMenuLabel>
          <DropdownMenuSeparator className="bg-slate-800/60 my-1" />
          <DropdownMenuItem asChild className="cursor-pointer rounded-xl">
            <Link
              href="/model"
              className={cn(
                "flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors",
                pathname === '/model' ? "bg-slate-800 text-white font-bold" : "text-slate-400 hover:text-white hover:bg-slate-900"
              )}
            >
              <Trophy className={cn("h-4 w-4 shrink-0", pathname === '/model' ? (isRealMoneyMode ? "text-emerald-400" : "text-brand-400") : "text-slate-500")} />
              <div className="flex flex-col">
                <span className="text-white text-xs">Game Models</span>
                <span className="text-[10px] text-slate-500">Rankings &amp; Edge Projections</span>
              </div>
            </Link>
          </DropdownMenuItem>

          <DropdownMenuSeparator className="bg-slate-800/60 my-1.5" />
          <DropdownMenuLabel className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-2.5 py-1">
            Player Props
          </DropdownMenuLabel>
          <DropdownMenuSeparator className="bg-slate-800/60 my-1" />
          {propModelItems.map((sub) => {
            const SubIcon = sub.icon;
            const active = pathname === sub.href;
            return (
              <DropdownMenuItem key={sub.id} asChild className="cursor-pointer rounded-xl">
                <Link
                  href={sub.href}
                  className={cn(
                    "flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors",
                    active ? "bg-slate-800 text-white font-bold" : "text-slate-400 hover:text-white hover:bg-slate-900"
                  )}
                >
                  <SubIcon className={cn("h-4 w-4 shrink-0", active ? (isRealMoneyMode ? "text-emerald-400" : "text-brand-400") : "text-slate-500")} />
                  <div className="flex flex-col">
                    <span className="text-white text-xs">{sub.label}</span>
                    <span className="text-[10px] text-slate-500">{sub.desc}</span>
                  </div>
                </Link>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      {isModelActive && (
        <span
          className={cn(
            "absolute bottom-0 left-1/2 -translate-x-1/2 h-0.5 w-5 rounded-full transition-colors",
            isRealMoneyMode ? "bg-emerald-400" : "bg-brand-400"
          )}
        />
      )}
    </div>
  );
}

function ResearchDropdown({ isRealMoneyMode }: { isRealMoneyMode: boolean }) {
  const pathname = usePathname();
  const isResearchActive = pathname === '/stats' || pathname === '/data' || pathname === '/accuracy';

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          className={cn(
            'group relative flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[13px] font-medium whitespace-nowrap transition-all duration-150 outline-none cursor-pointer',
            isResearchActive
              ? 'text-white bg-slate-800 shadow-sm'
              : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
          )}
        >
          <BarChart3
            className={cn(
              'h-3.5 w-3.5 flex-shrink-0 transition-colors',
              isResearchActive
                ? (isRealMoneyMode ? 'text-emerald-400' : 'text-brand-400')
                : 'text-slate-500 group-hover:text-slate-300'
            )}
            strokeWidth={2}
          />
          <span>Research</span>
          <ChevronDown className="h-3 w-3 opacity-60 ml-0.5" />
          {isResearchActive && (
            <span
              className={cn(
                "absolute bottom-0 left-1/2 -translate-x-1/2 h-0.5 w-4 rounded-full transition-colors",
                isRealMoneyMode ? "bg-emerald-400" : "bg-brand-400"
              )}
            />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56 border-slate-800 bg-slate-950/95 backdrop-blur-xl text-slate-200 p-1.5 shadow-2xl rounded-2xl" align="start">
        <DropdownMenuLabel className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-2.5 py-1">
          Analytics &amp; Historical Data
        </DropdownMenuLabel>
        <DropdownMenuSeparator className="bg-slate-800/60 my-1" />

        <DropdownMenuItem asChild className="cursor-pointer rounded-xl">
          <Link
            href="/stats"
            className={cn(
              "flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors",
              pathname === '/stats' ? "bg-slate-800 text-white font-bold" : "text-slate-400 hover:text-white hover:bg-slate-900"
            )}
          >
            <BarChart3 className={cn("h-4 w-4 shrink-0", pathname === '/stats' ? (isRealMoneyMode ? "text-emerald-400" : "text-brand-400") : "text-slate-500")} />
            <div className="flex flex-col">
              <span className="text-white text-xs">Stats</span>
              <span className="text-[10px] text-slate-500">Personal betting ROI &amp; bankroll</span>
            </div>
          </Link>
        </DropdownMenuItem>

        <DropdownMenuItem asChild className="cursor-pointer rounded-xl">
          <Link
            href="/data"
            className={cn(
              "flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors",
              pathname === '/data' ? "bg-slate-800 text-white font-bold" : "text-slate-400 hover:text-white hover:bg-slate-900"
            )}
          >
            <Database className={cn("h-4 w-4 shrink-0", pathname === '/data' ? (isRealMoneyMode ? "text-emerald-400" : "text-brand-400") : "text-slate-500")} />
            <div className="flex flex-col">
              <span className="text-white text-xs">Data</span>
              <span className="text-[10px] text-slate-500">Feeds, ratings &amp; sync engine</span>
            </div>
          </Link>
        </DropdownMenuItem>

        <DropdownMenuItem asChild className="cursor-pointer rounded-xl">
          <Link
            href="/accuracy"
            className={cn(
              "flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors",
              pathname === '/accuracy' ? "bg-slate-800 text-white font-bold" : "text-slate-400 hover:text-white hover:bg-slate-900"
            )}
          >
            <History className={cn("h-4 w-4 shrink-0", pathname === '/accuracy' ? (isRealMoneyMode ? "text-emerald-400" : "text-brand-400") : "text-slate-500")} />
            <div className="flex flex-col">
              <span className="text-white text-xs">Accuracy</span>
              <span className="text-[10px] text-slate-500">Historical model grading &amp; hit rates</span>
            </div>
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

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

  const isDashboardActive = pathname === '/dashboard';
  const isPicksActive = pathname === '/my-picks';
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
          <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-6 px-6">

            {/* ── Brand ── */}
            <Link href="/dashboard" className="flex items-center gap-2.5 flex-shrink-0 group">
              <div
                className={cn(
                  "flex h-8 w-8 items-center justify-center rounded-xl shadow-lg transition-all group-hover:scale-105",
                  isRealMoneyMode
                    ? "bg-emerald-500 shadow-emerald-500/30"
                    : "bg-brand-500 shadow-brand-500/30"
                )}
              >
                <Zap className="h-4.5 w-4.5 text-white" strokeWidth={2.5} />
              </div>
              <span className="text-[15px] font-bold tracking-tight text-white">
                Sharp<span
                  className={cn(
                    "transition-colors",
                    isRealMoneyMode ? "text-emerald-400" : "text-brand-400"
                  )}
                >Sim</span>
              </span>
            </Link>

            {/* ── Divider ── */}
            <div className="h-5 w-px bg-slate-800 flex-shrink-0" />

            {/* ── Consolidated Nav links (4 core items with rounded-full pill styling) ── */}
            <nav className="flex items-center gap-1.5 flex-1 min-w-0 overflow-x-auto no-scrollbar py-1">
              {/* 1. Dashboard */}
              <Link
                href="/dashboard"
                className={cn(
                  'group relative flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[13px] font-medium whitespace-nowrap transition-all duration-150',
                  isDashboardActive
                    ? 'text-white bg-slate-800 shadow-sm'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
                )}
              >
                <LayoutDashboard
                  className={cn(
                    'h-3.5 w-3.5 flex-shrink-0 transition-colors',
                    isDashboardActive
                      ? (isRealMoneyMode ? 'text-emerald-400' : 'text-brand-400')
                      : 'text-slate-500 group-hover:text-slate-300'
                  )}
                  strokeWidth={2}
                />
                <span>Dashboard</span>
                {isDashboardActive && (
                  <span
                    className={cn(
                      "absolute bottom-0 left-1/2 -translate-x-1/2 h-0.5 w-4 rounded-full transition-colors",
                      isRealMoneyMode ? "bg-emerald-400" : "bg-brand-400"
                    )}
                  />
                )}
              </Link>

              {/* 2. Models (Straight to Model Rankings + Sub-menu) */}
              <Suspense
                fallback={
                  <div className="flex items-center gap-1.5 px-3.5 py-1.5 text-slate-400 text-[13px] font-medium rounded-full">
                    <BrainCircuit className="h-3.5 w-3.5 text-slate-500" strokeWidth={2} />
                    <span>Models</span>
                  </div>
                }
              >
                <ModelsDropdown isRealMoneyMode={isRealMoneyMode} />
              </Suspense>

              {/* 3. Picks */}
              <Link
                href="/my-picks"
                className={cn(
                  'group relative flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[13px] font-medium whitespace-nowrap transition-all duration-150',
                  isPicksActive
                    ? 'text-white bg-slate-800 shadow-sm'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
                )}
              >
                <Ticket
                  className={cn(
                    'h-3.5 w-3.5 flex-shrink-0 transition-colors',
                    isPicksActive
                      ? (isRealMoneyMode ? 'text-emerald-400' : 'text-brand-400')
                      : 'text-slate-500 group-hover:text-slate-300'
                  )}
                  strokeWidth={2}
                />
                <span>Picks</span>
                {isPicksActive && (
                  <span
                    className={cn(
                      "absolute bottom-0 left-1/2 -translate-x-1/2 h-0.5 w-4 rounded-full transition-colors",
                      isRealMoneyMode ? "bg-emerald-400" : "bg-brand-400"
                    )}
                  />
                )}
              </Link>

              {/* 4. Research (Stats, Data, Accuracy) */}
              <Suspense
                fallback={
                  <div className="flex items-center gap-1.5 px-3.5 py-1.5 text-slate-400 text-[13px] font-medium rounded-full">
                    <BarChart3 className="h-3.5 w-3.5 text-slate-500" strokeWidth={2} />
                    <span>Research</span>
                  </div>
                }
              >
                <ResearchDropdown isRealMoneyMode={isRealMoneyMode} />
              </Suspense>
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
      <main className="mx-auto max-w-[1400px] px-6 py-6">
        {showNav && <TabInstructionBanner />}
        {content}
      </main>
      <FooterDisclaimer />
      {showNav && <BetSlip />}
    </div>
  );
}