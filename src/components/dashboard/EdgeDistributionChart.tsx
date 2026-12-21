'use client';

import {
  ResponsiveContainer,
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Label,
  ZAxis,
} from 'recharts';

interface EdgeDistributionChartProps {
  data: { name: string; edge: number; winProb: number; zScore: number; logo?: string }[];
}

const CustomShape = (props: any) => {
  const { cx, cy, payload } = props;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  const { zScore, logo } = payload;

  const size = Math.min(40, Math.max(24, 24 + (zScore || 0) * 8));
  const radius = size / 2;

  if (logo) {
    return (
      <foreignObject x={cx - radius} y={cy - radius} width={size} height={size}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={logo}
          alt=""
          className="w-full h-full rounded-full object-contain bg-[#0b0e17] border border-slate-700/90 p-0.5 transition-transform duration-150 hover:scale-110"
          onError={e => {
            (e.target as HTMLImageElement).style.display = 'none';
          }}
        />
      </foreignObject>
    );
  }

  return <circle cx={cx} cy={cy} r={8} fill="#6366f1" fillOpacity={0.75} />;
};

export function EdgeDistributionChart({ data }: EdgeDistributionChartProps) {
  // Auto-fit X/Y bounds tightly to the actual data with comfortable breathing room
  const probs = data.map(d => d.winProb).filter(Number.isFinite);
  const edges = data.map(d => d.edge).filter(Number.isFinite);

  const minProb = probs.length > 0 ? Math.min(...probs) : 48;
  const maxProb = probs.length > 0 ? Math.max(...probs) : 60;
  const probSpan = Math.max(maxProb - minProb, 4);
  const xMin = Math.floor(Math.max(0, minProb - probSpan * 0.25));
  const xMax = Math.ceil(Math.min(100, maxProb + probSpan * 0.25));

  const minEdge = edges.length > 0 ? Math.min(...edges) : 0;
  const maxEdge = edges.length > 0 ? Math.max(...edges) : 5;
  const edgeSpan = Math.max(maxEdge - minEdge, 2);
  const yMin = Math.max(0, Math.floor(minEdge - edgeSpan * 0.2));
  const yMax = Math.ceil(maxEdge + edgeSpan * 0.22);

  return (
    <div className="h-full w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ScatterChart margin={{ top: 18, right: 24, bottom: 26, left: 6 }}>
          <CartesianGrid strokeDasharray="3 3" opacity={0.08} stroke="#cbd5e1" />

          <XAxis
            type="number"
            dataKey="winProb"
            name="Win Probability"
            unit="%"
            axisLine={{ stroke: '#1e293b' }}
            tickLine={false}
            tick={{ fill: '#64748b', fontSize: 10 }}
            domain={[xMin, xMax]}
          >
            <Label value="Win Prob (%)" offset={-14} position="insideBottom" fill="#64748b" fontSize={10} />
          </XAxis>

          <YAxis
            type="number"
            dataKey="edge"
            name="Points Edge"
            unit=" pts"
            axisLine={{ stroke: '#1e293b' }}
            tickLine={false}
            tick={{ fill: '#64748b', fontSize: 10 }}
            domain={[yMin, yMax]}
          >
            <Label value="Edge (pts)" angle={-90} position="insideLeft" fill="#64748b" fontSize={10} />
          </YAxis>

          <ZAxis type="number" dataKey="zScore" range={[0, 100]} />

          {xMin <= 50 && xMax >= 50 && (
            <ReferenceLine x={50} stroke="#334155" strokeDasharray="3 3" />
          )}

          <Tooltip
            cursor={{ strokeDasharray: '3 3', stroke: '#475569' }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const d = payload[0].payload;
              return (
                <div className="rounded-lg border border-slate-700/90 bg-[#0b0e17] px-3 py-2 text-xs shadow-lg">
                  <div className="font-semibold text-white mb-1">{d.name}</div>
                  <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
                    <span className="text-emerald-400">+{d.edge} pts</span>
                    <span className="text-slate-300">{d.winProb}%</span>
                    <span className="text-slate-400">Z: {Number(d.zScore).toFixed(2)}</span>
                  </div>
                </div>
              );
            }}
          />

          <Scatter name="Games" data={data} shape={<CustomShape />} />
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  );
}
