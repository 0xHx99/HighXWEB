// Tiny inline trend chart (SVG, no dependencies). Scales to its box; the last
// point is marked. Flat or empty series draw a baseline.

import { useId } from "react";

export function Sparkline({ values, color = "#06b6d4", height = 36, className, label }: {
  values: number[]; color?: string; height?: number; className?: string; label?: string;
}) {
  const id = useId().replace(/:/g, "");
  const w = 120;
  const h = height;
  const n = values.length;
  const max = Math.max(...values, 0);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const pts = values.map((v, i) => [n <= 1 ? w : (i / (n - 1)) * w, h - 3 - ((v - min) / span) * (h - 6)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = pts.length ? `${line} L${w},${h} L0,${h} Z` : "";
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={className} style={{ width: "100%", height }} role="img" aria-label={label ?? "แนวโน้ม"}>
      <defs>
        <linearGradient id={`sg${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {n > 0 ? (
        <>
          <path d={area} fill={`url(#sg${id})`} />
          <path d={line} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
          {last && <circle cx={last[0]} cy={last[1]} r="2" fill={color} vectorEffect="non-scaling-stroke" />}
        </>
      ) : (
        <line x1="0" x2={w} y1={h - 3} y2={h - 3} stroke="#3f3f46" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}
