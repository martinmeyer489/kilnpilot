import React from "react";
import { TrajectoryPoint } from "./types";

interface MarketProps {
  slots: Array<{ idx: number; label: string; price_eur_mwh: number; carbon_g_kwh: number }>;
  cursorIdx: number;
  activePrice: number;
}

export const EpexMarketChart: React.FC<MarketProps> = ({ slots, cursorIdx, activePrice }) => {
  if (!slots.length) return null;
  const W = 360;
  const H = 148;
  const padL = 34;
  const padR = 10;
  const padT = 14;
  const padB = 22;

  const prices = slots.map((s) => s.price_eur_mwh);
  const minP = Math.min(0, ...prices);
  const maxP = Math.max(195, ...prices);
  const span = Math.max(20, maxP - minP);

  const xOf = (i: number) => padL + (i / Math.max(1, slots.length - 1)) * (W - padL - padR);
  const yOf = (p: number) => padT + (1 - (p - minP) / span) * (H - padT - padB);

  const pts = slots.map((s, i) => `${xOf(i).toFixed(1)},${yOf(s.price_eur_mwh).toFixed(1)}`).join(" ");
  const areaPts = `${xOf(0).toFixed(1)},${(H - padB).toFixed(1)} ${pts} ${xOf(slots.length - 1).toFixed(1)},${(H - padB).toFixed(1)}`;
  const cx = xOf(Math.min(cursorIdx, slots.length - 1));
  const cy = yOf(Math.min(maxP, Math.max(minP, activePrice)));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
      <defs>
        <linearGradient id="epexGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(56, 189, 248, 0.35)" />
          <stop offset="100%" stopColor="rgba(56, 189, 248, 0.02)" />
        </linearGradient>
      </defs>
      {/* Peak threshold line 115 EUR/MWh */}
      <line x1={padL} y1={yOf(115)} x2={W - padR} y2={yOf(115)} stroke="rgba(245, 158, 11, 0.35)" strokeDasharray="3,3" />
      <text x={padL + 3} y={yOf(115) - 3} fill="#fbbf24" fontSize="8.5" fontFamily="monospace">115 €/MWh Curtail</text>

      {/* Y-axis ticks */}
      <text x="2" y={padT + 6} fill="#64748b" fontSize="8.5" fontFamily="monospace">{Math.round(maxP)}</text>
      <text x="2" y={H - padB} fill="#64748b" fontSize="8.5" fontFamily="monospace">{Math.round(minP)}</text>

      <polygon points={areaPts} fill="url(#epexGrad)" />
      <polyline fill="none" stroke="#38bdf8" strokeWidth="1.8" points={pts} />

      {/* Active cursor */}
      <line x1={cx} y1={padT} x2={cx} y2={H - padB} stroke="#f59e0b" strokeWidth="1.2" strokeDasharray="2,2" />
      <circle cx={cx} cy={cy} r="4" fill="#f59e0b" stroke="#080d16" strokeWidth="1.5" />

      {/* X labels */}
      <text x={padL} y={H - 6} fill="#64748b" fontSize="8.5" fontFamily="monospace">{slots[0]?.label}</text>
      <text x={W / 2 - 12} y={H - 6} fill="#94a3b8" fontSize="8.5" fontFamily="monospace">
        Now {slots[cursorIdx]?.label}
      </text>
      <text x={W - padR - 28} y={H - 6} fill="#64748b" fontSize="8.5" fontFamily="monospace">{slots[slots.length - 1]?.label}</text>
    </svg>
  );
};

export const TrajectoryChart: React.FC<{ trajectory: TrajectoryPoint[] }> = ({ trajectory }) => {
  if (!trajectory.length) return null;
  const W = 360;
  const H = 148;
  const padL = 34;
  const padR = 10;
  const padT = 14;
  const padB = 22;

  const allMw = trajectory.flatMap((t) => [t.baseline_mw, t.candidate_mw]);
  const minMw = Math.max(0, Math.min(...allMw) - 1.5);
  const maxMw = Math.max(...allMw, 12.5) + 1.0;
  const span = Math.max(4, maxMw - minMw);

  const xOf = (i: number) => padL + (i / Math.max(1, trajectory.length - 1)) * (W - padL - padR);
  const yOf = (mw: number) => padT + (1 - (mw - minMw) / span) * (H - padT - padB);

  const basePts = trajectory.map((t, i) => `${xOf(i).toFixed(1)},${yOf(t.baseline_mw).toFixed(1)}`).join(" ");
  const candPts = trajectory.map((t, i) => `${xOf(i).toFixed(1)},${yOf(t.candidate_mw).toFixed(1)}`).join(" ");

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
      <text x="2" y={padT + 6} fill="#64748b" fontSize="8.5" fontFamily="monospace">{maxMw.toFixed(1)}</text>
      <text x="2" y={H - padB} fill="#64748b" fontSize="8.5" fontFamily="monospace">{minMw.toFixed(1)}</text>

      <polyline fill="none" stroke="#64748b" strokeWidth="1.6" strokeDasharray="4,3" points={basePts} />
      <polyline fill="none" stroke="#10b981" strokeWidth="2.2" points={candPts} />

      <text x={padL + 4} y={padT + 10} fill="#94a3b8" fontSize="8.5" fontFamily="monospace">--- Hold Baseline (MW)</text>
      <text x={padL + 132} y={padT + 10} fill="#34d399" fontSize="8.5" fontWeight="700" fontFamily="monospace">─── Proposed Trajectory (MW)</text>

      <text x={padL} y={H - 6} fill="#64748b" fontSize="8.5" fontFamily="monospace">+15m</text>
      <text x={W / 2 - 10} y={H - 6} fill="#64748b" fontSize="8.5" fontFamily="monospace">+2h</text>
      <text x={W - padR - 22} y={H - 6} fill="#64748b" fontSize="8.5" fontFamily="monospace">+4h</text>
    </svg>
  );
};

export const MiniSparkline: React.FC<{ samples: number[]; status: string }> = ({ samples, status }) => {
  if (!samples.length) return null;
  const W = 76;
  const H = 22;
  const minV = Math.min(...samples);
  const maxV = Math.max(...samples);
  const span = maxV - minV;
  const pts = samples
    .map((v, i) => {
      const x = 3 + (i / Math.max(1, samples.length - 1)) * (W - 6);
      const y = span < 1e-5 ? H / 2 : 3 + (1 - (v - minV) / span) * (H - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const color = status === "GOOD" ? "#38bdf8" : "#ef4444";
  return (
    <svg width={W} height={H} style={{ display: "block" }}>
      <polyline fill="none" stroke={color} strokeWidth="1.6" points={pts} />
    </svg>
  );
};
