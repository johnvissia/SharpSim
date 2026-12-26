'use client';

import { useEffect, useState } from 'react';
import { sendEmailVerification } from 'firebase/auth';
import { Mail, RefreshCw, X } from 'lucide-react';
import { useUser } from '@/firebase';
import { useToast } from '@/hooks/use-toast';

const DISMISS_KEY_PREFIX = 'statloq_verify_banner_dismissed_';
const RESEND_COOLDOWN_SEC = 60;

export function VerifyEmailBanner() {
  const { user, isUserLoading } = useUser();
  const { toast } = useToast();

  const [dismissed, setDismissed] = useState(false);
  const [verifiedLocally, setVerifiedLocally] = useState(false);
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (!user?.uid) return;
    try {
      setDismissed(sessionStorage.getItem(`${DISMISS_KEY_PREFIX}${user.uid}`) === '1');
    } catch {
      // Ignore storage errors
    }
  }, [user?.uid]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown(c => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  if (isUserLoading || !user || user.isAnonymous || user.emailVerified || verifiedLocally || dismissed) {
    return null;
  }

  // Only prompt email/password accounts (Google/OAuth accounts are verified by their provider)
  const isPasswordUser = user.providerData?.some(p => p.providerId === 'password');
  if (!isPasswordUser) {
    return null;
  }

  const handleResend = async () => {
    if (sending || cooldown > 0) return;
    setSending(true);
    try {
      await sendEmailVerification(user);
      setCooldown(RESEND_COOLDOWN_SEC);
      toast({
        title: 'Verification email sent',
        description: `Check ${user.email || 'your inbox'} (and spam folder) for the link.`,
      });
    } catch (err: any) {
      const msg =
        err?.code === 'auth/too-many-requests'
          ? 'Too many requests. Please wait a minute and try again.'
          : err?.message || 'Could not send verification email right now.';
      toast({
        variant: 'destructive',
        title: 'Send failed',
        description: msg,
      });
    } finally {
      setSending(false);
    }
  };

  const handleCheckVerified = async () => {
    if (checking) return;
    setChecking(true);
    try {
      await user.reload();
      if (user.emailVerified) {
        setVerifiedLocally(true);
        toast({
          title: 'Email verified',
          description: 'Thanks for verifying your StatLoq account.',
        });
      } else {
        toast({
          title: 'Not verified yet',
          description: 'Click the link in your email first, then check again.',
        });
      }
    } catch {
      toast({
        variant: 'destructive',
        title: 'Could not check status',
        description: 'Please refresh the page and try again.',
      });
    } finally {
      setChecking(false);
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem(`${DISMISS_KEY_PREFIX}${user.uid}`, '1');
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <div className="mb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-500/20 bg-amber-500/[0.05] px-4 py-2.5 text-xs text-slate-200">
      <div className="flex items-center gap-2.5 min-w-0">
        <Mail className="h-4 w-4 text-amber-400 shrink-0" />
        <p className="leading-snug truncate sm:whitespace-normal">
          Verify your email{' '}
          {user.email && <span className="font-semibold text-white">({user.email})</span>}{' '}
          to secure your account.
        </p>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={handleResend}
          disabled={sending || cooldown > 0}
          className="h-7 px-2.5 rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-slate-100 font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
        >
          {sending ? 'Sending...' : cooldown > 0 ? `Resend (${cooldown}s)` : 'Resend email'}
        </button>
        <button
          type="button"
          onClick={handleCheckVerified}
          disabled={checking}
          className="h-7 px-2.5 rounded-md text-slate-300 hover:text-white hover:bg-white/[0.06] font-medium inline-flex items-center gap-1 transition-colors disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw className={`h-3 w-3 ${checking ? 'animate-spin' : ''}`} />
          <span>I&apos;ve verified</span>
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss email verification reminder"
          className="h-7 w-7 rounded-md text-slate-400 hover:text-white hover:bg-white/[0.06] inline-flex items-center justify-center transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
