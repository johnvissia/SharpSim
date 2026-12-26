import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Toaster } from '@/components/ui/toaster';
import { SiteLayout } from '@/components/layout/site-layout';
import { FirebaseClientProvider } from '@/firebase/client-provider';
import { BetSlipProvider } from '@/context/BetSlipContext';
import { AppModeProvider } from '@/context/AppModeContext';
import { OddsFormatProvider } from '@/context/OddsFormatContext';
import { RetroLogosProvider } from '@/context/RetroLogosContext';
import { ActivityTracker } from '@/components/analytics/ActivityTracker';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  themeColor: '#090a0f',
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || 'https://statloq.vercel.app'),
  title: {
    default: 'StatLoq: Sports Analytics & Edge Simulation',
    template: '%s | StatLoq',
  },
  description: 'Real-time sports betting simulation, algorithmic edge modeling, live odds aggregation, and disciplined bankroll training.',
  keywords: [
    'sports betting simulation',
    'sharp sports edge',
    'sports betting model',
    'bankroll tracker',
    'odds comparison',
    'NBA player props',
    'EPL predictions',
    'sports data analytics',
  ],
  authors: [{ name: 'StatLoq Team' }],
  creator: 'StatLoq',
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: 'https://statloq.vercel.app',
    title: 'StatLoq: Sports Analytics & Edge Simulation',
    description: 'Algorithmic sports betting models, expected value detection, and risk-free simulation tracking.',
    siteName: 'StatLoq',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'StatLoq: Sports Analytics & Edge Simulation',
    description: 'Algorithmic sports betting models, expected value detection, and risk-free simulation tracking.',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark theme-statloq">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Kalam:wght@400&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="font-body antialiased" suppressHydrationWarning>
        <FirebaseClientProvider>
          <ActivityTracker />
          <AppModeProvider>
            <OddsFormatProvider>
              <RetroLogosProvider>
                <BetSlipProvider>
                  <SiteLayout>{children}</SiteLayout>
                </BetSlipProvider>
              </RetroLogosProvider>
            </OddsFormatProvider>
          </AppModeProvider>
        </FirebaseClientProvider>
        <Toaster />
      </body>
    </html>
  );
}
