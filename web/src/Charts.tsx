import React from "react";
import { RealHistoryPoint, TrajectoryPoint } from "./types";

export const RealHistorianChart: React.FC<{ history: RealHistoryPoint[] }> = ({ history }) => {
  if (!history.length) return null;
  const W = 360;
  const H = 148;
  const padL = 36;
  const padR = 10;
  const padT = 14;
  const padB = 22;

  const drafts = history.map((h) => h.kiln_hood_draft_pa);
  const minD = Math.min(-450, ...drafts) - 15;
  const maxD = Math.max(-50, ...drafts) + 15;
  const span = Math.max(50, maxD - minD);

  const xOf = (i: number) => padL + (i / Math.max(1, history.length - 1)) * (W - padL - padR);
  const yOf = (v: number) => padT + (1 - (v - minD) / span) * (H - padT - padB);

  const pts = history.map((h, i) => `${xOf(i).toFixed(1)},${yOf(h.kiln_hood_draft_pa).toFixed(1)}`).join(" ");

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
      <line x1={padL} y1={yOf(-110)} x2={W - padR} y2={yOf(-110)} stroke="rgba(239, 68, 68, 0.45)" strokeDasharray="3,3" />
      <text x={padL + 4} y={yOf(-110) - 3} fill="#f87171" fontSize="8.3" fontFamily="monospace">-110 Pa Blowback Interlock</text>

      <text x="2" y={padT + 6} fill="#64748b" fontSize="8.3" fontFamily="monospace">{Math.round(maxD)}</text>
      <text x="2" y={H - padB} fill="#64748b" fontSize="8.3" fontFamily="monospace">{Math.round(minD)}</text>

      <polyline fill="none" stroke="#38bdf8" strokeWidth="1.9" points={pts} />

      <text x={padL} y={H - 6} fill="#64748b" fontSize="8.3" fontFamily="monospace">{history[0]?.timestamp}</text>
      <text x={W / 2 - 28} y={H - 6} fill="#94a3b8" fontSize="8.3" fontFamily="monospace">Real 60m Draft (Pa)</text>
      <text x={W - padR - 28} y={H - 6} fill="#e2e8f0" fontSize="8.3" fontFamily="monospace">{history[history.length - 1]?.timestamp}</text>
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

  const vals = trajectory.flatMap((t) => [t.baseline_free_lime, t.candidate_free_lime]);
  const minF = Math.min(0.75, ...vals) - 0.08;
  const maxF = Math.max(1.95, ...vals) + 0.08;
  const span = Math.max(0.4, maxF - minF);

  const xOf = (i: number) => padL + (i / Math.max(1, trajectory.length - 1)) * (W - padL - padR);
  const yOf = (v: number) => padT + (1 - (v - minF) / span) * (H - padT - padB);

  const basePts = trajectory.map((t, i) => `${xOf(i).toFixed(1)},${yOf(t.baseline_free_lime).toFixed(1)}`).join(" ");
  const candPts = trajectory.map((t, i) => `${xOf(i).toFixed(1)},${yOf(t.candidate_free_lime).toFixed(1)}`).join(" ");

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
      <line x1={padL} y1={yOf(1.85)} x2={W - padR} y2={yOf(1.85)} stroke="rgba(239, 68, 68, 0.45)" strokeDasharray="3,3" />
      <text x={padL + 4} y={yOf(1.85) + 9} fill="#f87171" fontSize="8.3" fontFamily="monospace">1.85% EN 197-1 Limit</text>

      <text x="2" y={padT + 6} fill="#64748b" fontSize="8.3" fontFamily="monospace">{maxF.toFixed(2)}</text>
      <text x="2" y={H - padB} fill="#64748b" fontSize="8.3" fontFamily="monospace">{minF.toFixed(2)}</text>

      <polyline fill="none" stroke="#64748b" strokeWidth="1.6" strokeDasharray="4,3" points={basePts} />
      <polyline fill="none" stroke="#10b981" strokeWidth="2.2" points={candPts} />

      <text x={padL + 4} y={padT + 8} fill="#94a3b8" fontSize="8.3" fontFamily="monospace">--- Hold DCS</text>
      <text x={padL + 92} y={padT + 8} fill="#34d399" fontSize="8.3" fontWeight="700" fontFamily="monospace">─── Ridge ARX f-CaO (wt%)</text>

      <text x={padL} y={H - 6} fill="#64748b" fontSize="8.3" fontFamily="monospace">+15m</text>
      <text x={W / 2 - 10} y={H - 6} fill="#64748b" fontSize="8.3" fontFamily="monospace">+2h</text>
      <text x={W - padR - 22} y={H - 6} fill="#64748b" fontSize="8.3" fontFamily="monospace">+4h</text>
    </svg>
  );
};

export const EpexMarketChart: React.FC<{
  slots: Array<{ idx: number; label: string; price_eur_mwh: number }>;
  cursorIdx: number;
  activePrice: number;
}> = ({ slots, cursorIdx, activePrice }) => {
  if (!slots.length) return null;
  const W = 360;
  const H = 128;
  const padL = 34;
  const padR = 10;
  const padT = 12;
  const padB = 20;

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
      <polygon points={areaPts} fill="rgba(56, 189, 248, 0.14)" />
      <polyline fill="none" stroke="#38bdf8" strokeWidth="1.7" points={pts} />
      <line x1={cx} y1={padT} x2={cx} y2={H - padB} stroke="#f59e0b" strokeWidth="1.2" strokeDasharray="2,2" />
      <circle cx={cx} cy={cy} r="3.8" fill="#f59e0b" />
      <text x="2" y={padT + 6} fill="#64748b" fontSize="8.3" fontFamily="monospace">{Math.round(maxP)}</text>
      <text x="2" y={H - padB} fill="#64748b" fontSize="8.3" fontFamily="monospace">{Math.round(minP)}</text>
      <text x={padL} y={H - 5} fill="#64748b" fontSize="8.3" fontFamily="monospace">{slots[0]?.label}</text>
      <text x={W / 2 - 22} y={H - 5} fill="#94a3b8" fontSize="8.3" fontFamily="monospace">DE-LU {activePrice.toFixed(0)} €/MWh</text>
      <text x={W - padR - 28} y={H - 5} fill="#64748b" fontSize="8.3" fontFamily="monospace">{slots[slots.length - 1]?.label}</text>
    </svg>
  );
};

export const MiniSparkline: React.FC<{ samples: number[]; status: string }> = ({ samples, status }) => {
  if (!samples.length) return null;
  const W = 82;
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
