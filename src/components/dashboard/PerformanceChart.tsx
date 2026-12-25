'use client';

import { useId } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';

interface PerformanceChartProps {
  data: { date: string; units: number }[];
  isRealMoneyMode?: boolean;
}

function formatAxisValue(value: number, isRealMoneyMode: boolean): string {
  if (!Number.isFinite(value)) return isRealMoneyMode ? '$0' : '0';
  const rounded = Math.round(value * 100) / 100;
  const display = Number.isInteger(rounded) ? `${Math.abs(rounded)}` : Math.abs(rounded).toFixed(2);
  if (isRealMoneyMode) {
    return rounded < 0 ? `-$${display}` : `$${display}`;
  }
  return rounded < 0 ? `-${display}` : display;
}

function formatTooltipValue(value: number, isRealMoneyMode: boolean): string {
  const abs = Math.abs(value).toFixed(2);
  if (isRealMoneyMode) {
    if (value < 0) return `-$${abs}`;
    if (value > 0) return `+$${abs}`;
    return '$0.00';
  }
  if (value < 0) return `-${abs} Coins`;
  if (value > 0) return `+${abs} Coins`;
  return '0.00 Coins';
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ value?: number }>;
  label?: string;
  isRealMoneyMode?: boolean;
}

function ProfitTooltip({ active, payload, label, isRealMoneyMode = true }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const value = Number(payload[0]?.value ?? 0);
  const colorClass = value > 0 ? 'text-emerald-400' : value < 0 ? 'text-rose-400' : 'text-slate-100';

  return (
    <div className="rounded-lg border border-white/10 bg-[#0b0f17]/95 px-3 py-2 shadow-xl backdrop-blur-sm">
      <div className="text-[11px] font-medium text-slate-400">{label}</div>
      <div className={`mt-0.5 text-sm font-semibold tabular-nums ${colorClass}`}>
        {formatTooltipValue(value, isRealMoneyMode)}
      </div>
    </div>
  );
}

export function PerformanceChart({ data, isRealMoneyMode = true }: PerformanceChartProps) {
  const uid = useId().replace(/:/g, '');
  const strokeGradId = `profit-stroke-${uid}`;
  const fillGradId = `profit-fill-${uid}`;

  if (!data || data.length === 0) {
    return (
      <div className="flex h-full min-h-[260px] w-full items-center justify-center rounded-lg border border-dashed border-white/10 text-sm text-slate-500">
        No settled bets yet for this filter.
      </div>
    );
  }

  const values = data.map(d => d.units);
  const dataMax = Math.max(...values, 0);
  const dataMin = Math.min(...values, 0);

  // Percentage from top (max) down to $0 so green sits strictly above $0 and red below $0
  const zeroOffset =
    dataMax <= 0 ? 0 : dataMin >= 0 ? 1 : dataMax / (dataMax - dataMin);

  const range = Math.max(Math.abs(dataMax - dataMin), 1);
  const yMin = dataMin < 0 ? Math.floor(dataMin - range * 0.1) : 0;
  const yMax = dataMax > 0 ? Math.ceil(dataMax + range * 0.1) : 0;

  return (
    <div className="h-full min-h-[280px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 12, right: 12, left: 4, bottom: 4 }}>
          <defs>
            <linearGradient id={strokeGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset={0} stopColor="#34d399" />
              <stop offset={zeroOffset} stopColor="#34d399" />
              <stop offset={zeroOffset} stopColor="#fb7185" />
              <stop offset={1} stopColor="#fb7185" />
            </linearGradient>
            <linearGradient id={fillGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset={0} stopColor="#34d399" stopOpacity={0.22} />
              <stop offset={zeroOffset} stopColor="#34d399" stopOpacity={0.02} />
              <stop offset={zeroOffset} stopColor="#fb7185" stopOpacity={0.02} />
              <stop offset={1} stopColor="#fb7185" stopOpacity={0.22} />
            </linearGradient>
          </defs>
          <CartesianGrid
            strokeDasharray="3 3"
            vertical={false}
            stroke="rgba(255,255,255,0.06)"
          />
          <XAxis
            dataKey="date"
            axisLine={false}
            tickLine={false}
            tick={{ fill: '#94a3b8', fontSize: 11 }}
            dy={8}
            minTickGap={24}
          />
          <YAxis
            domain={[yMin, yMax]}
            axisLine={false}
            tickLine={false}
            tick={{ fill: '#94a3b8', fontSize: 11 }}
            tickFormatter={v => formatAxisValue(Number(v), isRealMoneyMode)}
            width={52}
          />
          <Tooltip
            content={<ProfitTooltip isRealMoneyMode={isRealMoneyMode} />}
            cursor={{ stroke: 'rgba(255,255,255,0.14)', strokeWidth: 1, strokeDasharray: '3 3' }}
          />
          <ReferenceLine
            y={0}
            stroke="rgba(148,163,184,0.55)"
            strokeWidth={1.25}
            strokeDasharray="4 4"
          />
          <Area
            type="monotone"
            dataKey="units"
            baseValue={0}
            stroke={`url(#${strokeGradId})`}
            strokeWidth={2}
            fillOpacity={1}
            fill={`url(#${fillGradId})`}
            activeDot={{ r: 4, strokeWidth: 0, fill: '#f8fafc' }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
