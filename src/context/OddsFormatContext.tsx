'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

export type OddsFormat = 'american' | 'decimal' | 'implied';

const STORAGE_KEY = 'sharpsim_odds_format';

export function americanToDecimal(americanOdds: number): number {
  if (!Number.isFinite(americanOdds) || americanOdds === 0) return 1.0;
  return americanOdds > 0 ? 1 + americanOdds / 100 : 1 + 100 / Math.abs(americanOdds);
}

export function americanToImpliedPercent(americanOdds: number): number {
  if (!Number.isFinite(americanOdds) || americanOdds === 0) return 0;
  const prob =
    americanOdds < 0
      ? Math.abs(americanOdds) / (Math.abs(americanOdds) + 100)
      : 100 / (americanOdds + 100);
  return prob * 100;
}

export function formatOdds(
  americanOdds: number | null | undefined,
  format: OddsFormat = 'american'
): string {
  if (americanOdds === null || americanOdds === undefined || !Number.isFinite(americanOdds) || americanOdds === 0) {
    return '-';
  }

  if (format === 'decimal') {
    return `${americanToDecimal(americanOdds).toFixed(2)}x`;
  }

  if (format === 'implied') {
    return `${americanToImpliedPercent(americanOdds).toFixed(1)}%`;
  }

  return americanOdds > 0 ? `+${americanOdds}` : `${americanOdds}`;
}

interface OddsFormatContextValue {
  format: OddsFormat;
  setFormat: (next: OddsFormat) => void;
  formatOdds: (americanOdds: number | null | undefined) => string;
}

const OddsFormatContext = createContext<OddsFormatContextValue>({
  format: 'american',
  setFormat: () => {},
  formatOdds: (odds) => formatOdds(odds, 'american'),
});

export function OddsFormatProvider({ children }: { children: React.ReactNode }) {
  const [format, setFormatState] = useState<OddsFormat>('american');

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY) as OddsFormat | null;
      if (saved === 'american' || saved === 'decimal' || saved === 'implied') {
        setFormatState(saved);
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const setFormat = useCallback((next: OddsFormat) => {
    setFormatState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const formatCurrent = useCallback(
    (americanOdds: number | null | undefined) => formatOdds(americanOdds, format),
    [format]
  );

  return (
    <OddsFormatContext.Provider value={{ format, setFormat, formatOdds: formatCurrent }}>
      {children}
    </OddsFormatContext.Provider>
  );
}

export function useOddsFormat() {
  return useContext(OddsFormatContext);
}

const FORMAT_OPTIONS: Array<{ value: OddsFormat; label: string; title: string }> = [
  { value: 'american', label: '+100', title: 'American Odds' },
  { value: 'decimal', label: '1.80x', title: 'Decimal / Multiplier Odds' },
  { value: 'implied', label: '%', title: 'Implied Probability %' },
];

export function OddsFormatToggle({ className = '' }: { className?: string }) {
  const { format, setFormat } = useOddsFormat();

  return (
    <div
      className={`inline-flex items-center bg-slate-900/90 border border-slate-800 rounded-lg p-0.5 shrink-0 ${className}`}
      role="group"
      aria-label="Odds format"
    >
      {FORMAT_OPTIONS.map(opt => {
        const active = format === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            title={opt.title}
            onClick={() => setFormat(opt.value)}
            className={`px-2 py-1 rounded-md text-[11px] font-semibold font-mono tabular-nums transition-colors ${
              active
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
