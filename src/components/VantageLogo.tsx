'use client';

import React, { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useUser } from '@/firebase';

const LANDING_BG =
  'radial-gradient(ellipse 68% 62% at 50% 44%, #19232a 0%, #0d1418 54%, #070b0d 100%)';

const VantageLogo = () => {
  const { user, isUserLoading } = useUser();
  const router = useRouter();
  const isAuthenticated = Boolean(user && !user.isAnonymous);

  useEffect(() => {
    if (!isUserLoading && isAuthenticated) {
      router.replace('/dashboard');
    }
  }, [isUserLoading, isAuthenticated, router]);

  // Avoid flashing the landing screen while checking auth or redirecting a logged-in user
  if (isUserLoading || isAuthenticated) {
    return (
      <div
        className="flex min-h-screen w-full items-center justify-center"
        style={{ background: LANDING_BG }}
        aria-busy="true"
      />
    );
  }

  return (
    <div
      className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden px-6 py-12"
      style={{ background: LANDING_BG }}
    >
      {/* Subtle ambient glow matching the teal brand mark */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[44%] h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full blur-3xl statloq-glow"
        style={{
          background:
            'radial-gradient(circle, rgba(1, 189, 198, 0.14) 0%, rgba(1, 189, 198, 0.04) 45%, transparent 72%)',
        }}
      />

      {/* Centered Hero */}
      <div className="relative z-10 flex w-full max-w-[440px] flex-col items-center text-center">
        {/* Crisp white S + teal rising-bar L + white STAT LOQ wordmark */}
        <div className="flex w-full max-w-[260px] sm:max-w-[320px] flex-col items-center select-none">
          <div
            className="relative w-full aspect-[529/416]"
            role="img"
            aria-label="Stat Loq"
          >
            {/* Pure white S (#FFFFFF) */}
            <img
              src="/statloq-s-white.png"
              alt=""
              aria-hidden="true"
              draggable={false}
              className="statloq-anim-s absolute inset-0 h-full w-full object-contain pointer-events-none"
            />

            {/* Teal L base + stem (below bar notches) */}
            <img
              src="/statloq-l-teal.png"
              alt=""
              aria-hidden="true"
              draggable={false}
              className="statloq-anim-l-base absolute inset-0 h-full w-full object-contain pointer-events-none"
            />

            {/* 4 rising bars inside the L, growing sequentially from the stem */}
            <img
              src="/statloq-l-teal.png"
              alt=""
              aria-hidden="true"
              draggable={false}
              className="statloq-anim-bar statloq-anim-bar-1 absolute inset-0 h-full w-full object-contain pointer-events-none"
            />
            <img
              src="/statloq-l-teal.png"
              alt=""
              aria-hidden="true"
              draggable={false}
              className="statloq-anim-bar statloq-anim-bar-2 absolute inset-0 h-full w-full object-contain pointer-events-none"
            />
            <img
              src="/statloq-l-teal.png"
              alt=""
              aria-hidden="true"
              draggable={false}
              className="statloq-anim-bar statloq-anim-bar-3 absolute inset-0 h-full w-full object-contain pointer-events-none"
            />
            <img
              src="/statloq-l-teal.png"
              alt=""
              aria-hidden="true"
              draggable={false}
              className="statloq-anim-bar statloq-anim-bar-4 absolute inset-0 h-full w-full object-contain pointer-events-none"
            />
          </div>

          {/* Exact white STAT LOQ wordmark */}
          <img
            src="/statloq-wordmark-white.png"
            alt="STAT LOQ"
            draggable={false}
            className="statloq-anim-wordmark mt-[5%] w-full aspect-[529/83] object-contain pointer-events-none"
          />
        </div>

        {/* 1-Line Value Prop */}
        <p className="statloq-anim-subtitle mt-5 max-w-[34ch] sm:max-w-none text-sm sm:text-[15px] leading-relaxed text-slate-400">
          Live lines, player props &amp; trained models — zero financial risk.
        </p>

        {/* CTAs */}
        <div className="statloq-anim-cta mt-7 flex w-full flex-col items-center gap-3.5">
          <Button
            asChild
            size="lg"
            className="h-11 w-full max-w-[240px] rounded-full bg-[#01BDC6] px-8 text-sm font-bold tracking-wide text-[#07131a] shadow-[0_0_28px_rgba(1,189,198,0.26)] transition-all hover:bg-[#1ad0d9] hover:shadow-[0_0_36px_rgba(1,189,198,0.42)]"
          >
            <Link href="/signup">
              Get Started
              <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          </Button>

          <p className="text-[13px] text-slate-400">
            Already have an account?{' '}
            <Link
              href="/login"
              className="font-medium text-slate-200 underline-offset-4 transition-colors hover:text-[#01BDC6] hover:underline"
            >
              Log in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
};

export { VantageLogo };
