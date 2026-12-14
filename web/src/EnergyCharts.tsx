import React, { useMemo, useState } from "react";
import {
  InvestigationBeforeAfterSnapshot,
  InvestigationSeriesPoint,
} from "./types";

function safeNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function formatTickTime(raw: string): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.length >= 16 && trimmed[10] === " ") {
    return trimmed.slice(11, 16);
  }
  return trimmed.slice(-5);
}

function findOnsetIndex(
  series: InvestigationSeriesPoint[],
  onsetTimestamp?: string,
): number {
  if (!series.length) return -1;
  if (onsetTimestamp) {
    const exact = series.findIndex(
      (pt) => pt.t === onsetTimestamp || pt.t.endsWith(onsetTimestamp),
    );
    if (exact >= 0) return exact;
  }
  return series.findIndex((pt) => Boolean(pt.is_anomaly));
}

export interface EnergyAnomalyChartProps {
  series?: InvestigationSeriesPoint[] | null;
  onsetTimestamp?: string;
  modelName?: string;
  hoverIdx?: number | null;
  onHoverIdxChange?: (idx: number | null) => void;
}

export const EnergyAnomalyChart: React.FC<EnergyAnomalyChartProps> = ({
  series,
  onsetTimestamp,
  modelName,
  hoverIdx,
  onHoverIdxChange,
}) => {
  const [localHoverIdx, setLocalHoverIdx] = useState<number | null>(null);
  const pts = Array.isArray(series) ? series : [];

  const activeIdx =
    hoverIdx !== undefined ? hoverIdx : localHoverIdx;

  const setHovered = (idx: number | null) => {
    if (onHoverIdxChange) {
      onHoverIdxChange(idx);
    } else {
      setLocalHoverIdx(idx);
    }
  };

  const onsetIdx = useMemo(
    () => findOnsetIndex(pts, onsetTimestamp),
    [pts, onsetTimestamp],
  );

  if (pts.length === 0) {
    return (
      <div className="chart-empty">
        No 6-hour thermal energy time series available for this replay step.
      </div>
    );
  }

  const W = 760;
  const H = 252;
  const padL = 56;
  const padR = 54;
  const padT = 26;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const actuals = pts.map((p) => safeNum(p.actual_gj_t));
  const expected = pts.map((p) => safeNum(p.expected_gj_t));
  const uppers = pts.map((p) =>
    Math.max(safeNum(p.expected_upper_gj_t), safeNum(p.expected_gj_t)),
  );
  const lowers = pts.map((_, i) => {
    const half = Math.max(0, uppers[i] - expected[i]);
    return Math.max(0, expected[i] - half);
  });

  const allVals = [...actuals, ...expected, ...uppers, ...lowers];
  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const padY = Math.max(0.15, (rawMax - rawMin) * 0.14);
  const minY = Math.max(0, rawMin - padY);
  const maxY = rawMax + padY;
  const spanY = Math.max(0.25, maxY - minY);

  const xOf = (i: number): number =>
    pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW;
  const yOf = (v: number): number =>
    padT + (1 - (v - minY) / spanY) * plotH;

  const bandPolygon = [
    ...pts.map((_, i) => `${xOf(i).toFixed(1)},${yOf(uppers[i]).toFixed(1)}`),
    ...pts
      .slice()
      .reverse()
      .map((_, revIdx) => {
        const i = pts.length - 1 - revIdx;
        return `${xOf(i).toFixed(1)},${yOf(lowers[i]).toFixed(1)}`;
      }),
  ].join(" ");

  const expectedLine = pts
    .map((_, i) => `${xOf(i).toFixed(1)},${yOf(expected[i]).toFixed(1)}`)
    .join(" ");
  const upperLine = pts
    .map((_, i) => `${xOf(i).toFixed(1)},${yOf(uppers[i]).toFixed(1)}`)
    .join(" ");
  const actualLine = pts
    .map((_, i) => `${xOf(i).toFixed(1)},${yOf(actuals[i]).toFixed(1)}`)
    .join(" ");

  // Highlight anomaly excess area where actual > upper PI80 or flagged anomaly
  const anomalySegments: string[] = [];
  let curSeg: number[] = [];
  pts.forEach((p, i) => {
    if (p.is_anomaly || actuals[i] > uppers[i]) {
      curSeg.push(i);
    } else if (curSeg.length > 0) {
      if (curSeg.length > 1) {
        anomalySegments.push(
          curSeg
            .map((idx) => `${xOf(idx).toFixed(1)},${yOf(actuals[idx]).toFixed(1)}`)
            .join(" "),
        );
      }
      curSeg = [];
    }
  });
  if (curSeg.length > 1) {
    anomalySegments.push(
      curSeg
        .map((idx) => `${xOf(idx).toFixed(1)},${yOf(actuals[idx]).toFixed(1)}`)
        .join(" "),
    );
  }

  const yTicks = [minY, minY + spanY * 0.33, minY + spanY * 0.67, maxY];
  const xTickIndices = Array.from(
    new Set([
      0,
      Math.floor((pts.length - 1) * 0.25),
      Math.floor((pts.length - 1) * 0.5),
      Math.floor((pts.length - 1) * 0.75),
      pts.length - 1,
    ]),
  );

  const inspectedIdx =
    activeIdx !== null && activeIdx >= 0 && activeIdx < pts.length
      ? activeIdx
      : pts.length - 1;
  const inspectedPt = pts[inspectedIdx];
  const inspectedDelta =
    safeNum(inspectedPt.actual_gj_t) - safeNum(inspectedPt.expected_gj_t);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    const ratio = Math.max(0, Math.min(1, (svgX - padL) / plotW));
    const idx = Math.round(ratio * Math.max(0, pts.length - 1));
    setHovered(idx);
  };

  return (
    <div className="energy-chart-card">
      <div className="energy-chart-head">
        <div>
          <div className="energy-chart-title">
            Thermal Energy Intensity: Actual vs. {modelName || "Hist-GBDT"} Expected Baseline
          </div>
          <div className="energy-chart-legend">
            <span className="legend-item">
              <span className="legend-swatch swatch-actual" /> Actual Measured (GJ/t)
            </span>
            <span className="legend-item">
              <span className="legend-swatch swatch-expected" /> Expected Baseline
            </span>
            <span className="legend-item">
              <span className="legend-swatch swatch-pi80" /> ±PI80 Band
            </span>
            <span className="legend-item">
              <span className="legend-swatch swatch-anomaly" /> Excess Energy Window
            </span>
          </div>
        </div>
        <div className="chart-hover-readout num">
          <span>{formatTickTime(inspectedPt.t)}</span>
          <span>
            Actual <strong>{safeNum(inspectedPt.actual_gj_t).toFixed(2)}</strong> GJ/t
          </span>
          <span>
            Expected <strong>{safeNum(inspectedPt.expected_gj_t).toFixed(2)}</strong> GJ/t
          </span>
          <span className={inspectedDelta > 0.08 ? "text-crimson" : "text-teal"}>
            Δ {inspectedDelta >= 0 ? "+" : ""}
            {inspectedDelta.toFixed(2)} GJ/t
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="telemetry-svg"
        role="img"
        aria-label="6-hour actual thermal energy versus expected baseline and PI80 uncertainty band"
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHovered(null)}
      >
        {yTicks.map((val, idx) => {
          const y = yOf(val);
          return (
            <g key={idx}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke="#e2e8f0"
                strokeWidth="1"
              />
              <text
                x={padL - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="#64748b"
                fontSize="10"
                fontFamily="var(--mono)"
              >
                {val.toFixed(2)}
              </text>
            </g>
          );
        })}

        {/* Y axis unit label */}
        <text
          x={14}
          y={padT + plotH / 2}
          textAnchor="middle"
          transform={`rotate(-90 14 ${padT + plotH / 2})`}
          fill="#475569"
          fontSize="10"
          fontWeight="600"
          fontFamily="var(--sans)"
        >
          GJ / t clinker
        </text>

        {/* Shaded PI80 band */}
        {pts.length > 1 && (
          <polygon points={bandPolygon} fill="rgba(15, 118, 110, 0.11)" />
        )}

        {/* Upper PI80 boundary */}
        {pts.length > 1 && (
          <polyline
            fill="none"
            stroke="rgba(15, 118, 110, 0.45)"
            strokeWidth="1.1"
            strokeDasharray="3,3"
            points={upperLine}
          />
        )}

        {/* Expected baseline */}
        {pts.length > 1 && (
          <polyline
            fill="none"
            stroke="#0f766e"
            strokeWidth="1.8"
            strokeDasharray="6,3"
            points={expectedLine}
          />
        )}

        {/* Onset vertical marker */}
        {onsetIdx >= 0 && (() => {
          const onsetX = xOf(onsetIdx);
          const badgeW = 114;
          const badgeX = Math.min(W - padR - badgeW, Math.max(padL, onsetX - badgeW / 2));
          return (
            <g>
              <line
                x1={onsetX}
                y1={padT}
                x2={onsetX}
                y2={H - padB}
                stroke="#b91c1c"
                strokeWidth="1.4"
                strokeDasharray="4,3"
              />
              <rect
                x={badgeX}
                y={4}
                width={badgeW}
                height="18"
                rx="4"
                fill="#fef2f2"
                stroke="#fecaca"
              />
              <text
                x={badgeX + badgeW / 2}
                y={16}
                textAnchor="middle"
                fill="#b91c1c"
                fontSize="9.5"
                fontWeight="700"
                fontFamily="var(--mono)"
              >
                Onset {formatTickTime(pts[onsetIdx].t)}
              </text>
            </g>
          );
        })()}

        {/* Actual measured curve */}
        {pts.length > 1 && (
          <polyline
            fill="none"
            stroke="#0f172a"
            strokeWidth="2.1"
            strokeLinejoin="round"
            points={actualLine}
          />
        )}

        {/* Anomaly highlight segments */}
        {anomalySegments.map((segPts, idx) => (
          <polyline
            key={idx}
            fill="none"
            stroke="#b91c1c"
            strokeWidth="2.6"
            strokeLinejoin="round"
            points={segPts}
          />
        ))}

        {/* Hover hairline + focus dots */}
        {activeIdx !== null && activeIdx >= 0 && activeIdx < pts.length && (
          <g>
            <line
              x1={xOf(activeIdx)}
              y1={padT}
              x2={xOf(activeIdx)}
              y2={H - padB}
              stroke="#94a3b8"
              strokeWidth="1"
            />
            <circle
              cx={xOf(activeIdx)}
              cy={yOf(expected[activeIdx])}
              r="3.5"
              fill="#0f766e"
              stroke="#ffffff"
              strokeWidth="1.5"
            />
            <circle
              cx={xOf(activeIdx)}
              cy={yOf(actuals[activeIdx])}
              r="4.2"
              fill={pts[activeIdx].is_anomaly ? "#b91c1c" : "#0f172a"}
              stroke="#ffffff"
              strokeWidth="1.5"
            />
          </g>
        )}

        {/* X axis ticks */}
        {xTickIndices.map((idx) => (
          <text
            key={idx}
            x={xOf(idx)}
            y={H - 8}
            textAnchor={
              idx === 0 ? "start" : idx === pts.length - 1 ? "end" : "middle"
            }
            fill="#64748b"
            fontSize="10"
            fontFamily="var(--mono)"
          >
            {formatTickTime(pts[idx].t)}
          </text>
        ))}
      </svg>
    </div>
  );
};

export interface OutputVsDriversChartProps {
  series?: InvestigationSeriesPoint[] | null;
  onsetTimestamp?: string;
  hoverIdx?: number | null;
  onHoverIdxChange?: (idx: number | null) => void;
}

export const OutputVsDriversChart: React.FC<OutputVsDriversChartProps> = ({
  series,
  onsetTimestamp,
  hoverIdx,
  onHoverIdxChange,
}) => {
  const [localHoverIdx, setLocalHoverIdx] = useState<number | null>(null);
  const pts = Array.isArray(series) ? series : [];

  const activeIdx =
    hoverIdx !== undefined ? hoverIdx : localHoverIdx;

  const setHovered = (idx: number | null) => {
    if (onHoverIdxChange) {
      onHoverIdxChange(idx);
    } else {
      setLocalHoverIdx(idx);
    }
  };

  const onsetIdx = useMemo(
    () => findOnsetIndex(pts, onsetTimestamp),
    [pts, onsetTimestamp],
  );

  if (pts.length === 0) {
    return null;
  }

  const W = 760;
  const H = 264;
  const padL = 56;
  const padR = 54;
  const plotW = W - padL - padR;

  // Strip 1: Clinker Output (t/h)
  const s1Top = 20;
  const s1H = 82;
  const s1Bot = s1Top + s1H;

  // Strip 2: Calciner Coal (t/h) & C4A Temp (°C)
  const s2Top = 132;
  const s2H = 100;
  const s2Bot = s2Top + s2H;

  const clinker = pts.map((p) => safeNum(p.clinker_tph));
  const cMinRaw = Math.min(...clinker);
  const cMaxRaw = Math.max(...clinker);
  const cMean = clinker.reduce((acc, v) => acc + v, 0) / Math.max(1, clinker.length);
  const cMargin = Math.max(15, (cMaxRaw - cMinRaw) * 0.4, cMean * 0.08);
  const cMin = Math.max(0, cMean - cMargin);
  const cMax = cMean + cMargin;
  const cSpan = Math.max(10, cMax - cMin);

  const coal = pts.map((p) => safeNum(p.calciner_coal_tph));
  const coalMin = Math.max(0, Math.min(...coal) - Math.max(1.2, (Math.max(...coal) - Math.min(...coal)) * 0.2));
  const coalMax = Math.max(...coal) + Math.max(1.2, (Math.max(...coal) - Math.min(...coal)) * 0.2);
  const coalSpan = Math.max(1, coalMax - coalMin);

  const c4a = pts.map((p) => safeNum(p.c4a_temp_c));
  const c4aMin = Math.min(...c4a) - Math.max(15, (Math.max(...c4a) - Math.min(...c4a)) * 0.2);
  const c4aMax = Math.max(...c4a) + Math.max(15, (Math.max(...c4a) - Math.min(...c4a)) * 0.2);
  const c4aSpan = Math.max(10, c4aMax - c4aMin);

  const xOf = (i: number): number =>
    pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW;
  const yClinker = (v: number): number =>
    s1Top + (1 - (v - cMin) / cSpan) * s1H;
  const yCoal = (v: number): number =>
    s2Top + (1 - (v - coalMin) / coalSpan) * s2H;
  const yC4a = (v: number): number =>
    s2Top + (1 - (v - c4aMin) / c4aSpan) * s2H;

  const clinkerLine = pts
    .map((_, i) => `${xOf(i).toFixed(1)},${yClinker(clinker[i]).toFixed(1)}`)
    .join(" ");
  const coalLine = pts
    .map((_, i) => `${xOf(i).toFixed(1)},${yCoal(coal[i]).toFixed(1)}`)
    .join(" ");
  const c4aLine = pts
    .map((_, i) => `${xOf(i).toFixed(1)},${yC4a(c4a[i]).toFixed(1)}`)
    .join(" ");

  const xTickIndices = Array.from(
    new Set([
      0,
      Math.floor((pts.length - 1) * 0.25),
      Math.floor((pts.length - 1) * 0.5),
      Math.floor((pts.length - 1) * 0.75),
      pts.length - 1,
    ]),
  );

  const inspectedIdx =
    activeIdx !== null && activeIdx >= 0 && activeIdx < pts.length
      ? activeIdx
      : pts.length - 1;
  const inspectedPt = pts[inspectedIdx];

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    const ratio = Math.max(0, Math.min(1, (svgX - padL) / plotW));
    const idx = Math.round(ratio * Math.max(0, pts.length - 1));
    setHovered(idx);
  };

  return (
    <div className="energy-chart-card">
      <div className="energy-chart-head">
        <div>
          <div className="energy-chart-title">
            Synchronized Process Context: Clinker Output vs. Fuel &amp; Preheater Temperature
          </div>
          <div className="energy-chart-legend">
            <span className="legend-item">
              <span className="legend-swatch swatch-clinker" /> Clinker Output (t/h)
            </span>
            <span className="legend-item">
              <span className="legend-swatch swatch-coal" /> Calciner Coal (t/h)
            </span>
            <span className="legend-item">
              <span className="legend-swatch swatch-c4a" /> Preheater C4A Temp (°C)
            </span>
          </div>
        </div>
        <div className="chart-hover-readout num">
          <span>
            Clinker <strong>{safeNum(inspectedPt.clinker_tph).toFixed(1)}</strong> t/h
          </span>
          <span>
            Coal <strong>{safeNum(inspectedPt.calciner_coal_tph).toFixed(2)}</strong> t/h
          </span>
          <span>
            C4A <strong>{safeNum(inspectedPt.c4a_temp_c).toFixed(1)}</strong> °C
          </span>
          <span>
            Draft <strong>{safeNum(inspectedPt.draft_pa).toFixed(0)}</strong> Pa
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="telemetry-svg"
        role="img"
        aria-label="Synchronized 6-hour clinker output, calciner coal, and preheater C4A temperature"
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHovered(null)}
      >
        {/* Top strip: Clinker output */}
        <text
          x={padL}
          y={13}
          fill="#0369a1"
          fontSize="10"
          fontWeight="700"
          fontFamily="var(--sans)"
        >
          Clinker Production (t/h) — Flat Stability Band
        </text>
        {[cMin, cMean, cMax].map((val, idx) => {
          const y = yClinker(val);
          return (
            <g key={`c-${idx}`}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke={idx === 1 ? "#cbd5e1" : "#e2e8f0"}
                strokeDasharray={idx === 1 ? "3,3" : undefined}
              />
              <text
                x={padL - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="#64748b"
                fontSize="10"
                fontFamily="var(--mono)"
              >
                {val.toFixed(0)}
              </text>
            </g>
          );
        })}

        {pts.length > 1 && (
          <polyline
            fill="none"
            stroke="#0369a1"
            strokeWidth="2.1"
            strokeLinejoin="round"
            points={clinkerLine}
          />
        )}

        {/* Divider */}
        <line x1={padL} y1={s1Bot + 12} x2={W - padR} y2={s1Bot + 12} stroke="#e2e8f0" />

        {/* Bottom strip: Coal (left) & C4A (right) */}
        <text
          x={padL}
          y={s2Top - 7}
          fill="#b45309"
          fontSize="10"
          fontWeight="700"
          fontFamily="var(--sans)"
        >
          Calciner Coal (t/h, left)
        </text>
        <text
          x={W - padR}
          y={s2Top - 7}
          textAnchor="end"
          fill="#be123c"
          fontSize="10"
          fontWeight="700"
          fontFamily="var(--sans)"
        >
          Preheater C4A Temp (°C, right)
        </text>

        {[0, 0.5, 1].map((frac, idx) => {
          const y = s2Top + (1 - frac) * s2H;
          const coalTick = coalMin + frac * coalSpan;
          const c4aTick = c4aMin + frac * c4aSpan;
          return (
            <g key={`d-${idx}`}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#e2e8f0" />
              <text
                x={padL - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="#b45309"
                fontSize="10"
                fontFamily="var(--mono)"
              >
                {coalTick.toFixed(1)}
              </text>
              <text
                x={W - padR + 8}
                y={y + 3.5}
                textAnchor="start"
                fill="#be123c"
                fontSize="10"
                fontFamily="var(--mono)"
              >
                {c4aTick.toFixed(0)}°
              </text>
            </g>
          );
        })}

        {/* Onset vertical line across both strips */}
        {onsetIdx >= 0 && (
          <g>
            <line
              x1={xOf(onsetIdx)}
              y1={s1Top}
              x2={xOf(onsetIdx)}
              y2={s1Bot}
              stroke="#b91c1c"
              strokeWidth="1.2"
              strokeDasharray="4,3"
            />
            <line
              x1={xOf(onsetIdx)}
              y1={s2Top}
              x2={xOf(onsetIdx)}
              y2={s2Bot}
              stroke="#b91c1c"
              strokeWidth="1.2"
              strokeDasharray="4,3"
            />
          </g>
        )}

        {pts.length > 1 && (
          <>
            <polyline
              fill="none"
              stroke="#b45309"
              strokeWidth="2"
              strokeLinejoin="round"
              points={coalLine}
            />
            <polyline
              fill="none"
              stroke="#be123c"
              strokeWidth="1.8"
              strokeDasharray="5,2"
              strokeLinejoin="round"
              points={c4aLine}
            />
          </>
        )}

        {/* Synchronized hover hairline */}
        {activeIdx !== null && activeIdx >= 0 && activeIdx < pts.length && (
          <g>
            <line
              x1={xOf(activeIdx)}
              y1={s1Top}
              x2={xOf(activeIdx)}
              y2={s2Bot}
              stroke="#94a3b8"
              strokeWidth="1"
            />
            <circle
              cx={xOf(activeIdx)}
              cy={yClinker(clinker[activeIdx])}
              r="3.8"
              fill="#0369a1"
              stroke="#ffffff"
              strokeWidth="1.5"
            />
            <circle
              cx={xOf(activeIdx)}
              cy={yCoal(coal[activeIdx])}
              r="3.8"
              fill="#b45309"
              stroke="#ffffff"
              strokeWidth="1.5"
            />
            <circle
              cx={xOf(activeIdx)}
              cy={yC4a(c4a[activeIdx])}
              r="3.8"
              fill="#be123c"
              stroke="#ffffff"
              strokeWidth="1.5"
            />
          </g>
        )}

        {xTickIndices.map((idx) => (
          <text
            key={idx}
            x={xOf(idx)}
            y={H - 8}
            textAnchor={
              idx === 0 ? "start" : idx === pts.length - 1 ? "end" : "middle"
            }
            fill="#64748b"
            fontSize="10"
            fontFamily="var(--mono)"
          >
            {formatTickTime(pts[idx].t)}
          </text>
        ))}
      </svg>
    </div>
  );
};

export const BeforeAfterImpactChart: React.FC<{
  before?: InvestigationBeforeAfterSnapshot | null;
  after?: InvestigationBeforeAfterSnapshot | null;
}> = ({ before, after }) => {
  if (!before || !after) {
    return (
      <div className="chart-empty">
        Before / after impact comparison is unavailable for this scenario state.
      </div>
    );
  }

  const metrics = [
    {
      label: "Specific Thermal Energy",
      unit: "GJ/t",
      b: safeNum(before.thermal_gj_t),
      a: safeNum(after.thermal_gj_t),
      digits: 3,
    },
    {
      label: "Total Energy Cost",
      unit: "€/h",
      b: safeNum(before.total_energy_cost_eur_h),
      a: safeNum(after.total_energy_cost_eur_h),
      digits: 1,
    },
    {
      label: "CO₂ Emission Rate",
      unit: "t/h",
      b: safeNum(before.co2_t_h),
      a: safeNum(after.co2_t_h),
      digits: 2,
    },
    {
      label: "Net Grid Power",
      unit: "MW",
      b: safeNum(before.net_power_mw),
      a: safeNum(after.net_power_mw),
      digits: 2,
    },
  ];

  const W = 720;
  const rowH = 56;
  const H = metrics.length * rowH + 34;
  const labelW = 178;
  const barX = labelW + 10;
  const barMaxW = 315;

  return (
    <div className="energy-chart-card">
      <div className="energy-chart-head">
        <div className="energy-chart-title">
          Before (Measured/Calculated) vs. After (Simulated) Operating Profile
        </div>
        <div className="energy-chart-legend">
          <span className="legend-item">
            <span className="legend-swatch swatch-before" /> Before ({before.origin || "Measured"})
          </span>
          <span className="legend-item">
            <span className="legend-swatch swatch-after" /> After ({after.origin || "Simulated"})
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="telemetry-svg"
        role="img"
        aria-label="Before versus simulated after comparison for thermal energy, cost, CO2, and power"
      >
        {metrics.map((m, idx) => {
          const top = 12 + idx * rowH;
          const maxVal = Math.max(m.b, m.a, 0.0001) * 1.12;
          const wB = Math.max(2, (m.b / maxVal) * barMaxW);
          const wA = Math.max(2, (m.a / maxVal) * barMaxW);
          const delta = m.a - m.b;
          const pct = m.b > 0 ? (delta / m.b) * 100 : 0;
          const isReduction = delta < -1e-6;
          const isIncrease = delta > 1e-6;

          return (
            <g key={m.label}>
              {idx > 0 && (
                <line x1={8} y1={top - 6} x2={W - 8} y2={top - 6} stroke="#f1f5f9" />
              )}
              <text
                x={8}
                y={top + 16}
                fill="#0f172a"
                fontSize="11.5"
                fontWeight="600"
                fontFamily="var(--sans)"
              >
                {m.label}
              </text>
              <text
                x={8}
                y={top + 32}
                fill="#64748b"
                fontSize="10"
                fontFamily="var(--mono)"
              >
                {m.unit}
              </text>

              {/* Before bar */}
              <rect
                x={barX}
                y={top + 4}
                width={wB}
                height={14}
                rx="3"
                fill="#64748b"
              />
              <text
                x={barX + wB + 8}
                y={top + 15}
                fill="#334155"
                fontSize="10.5"
                fontWeight="600"
                fontFamily="var(--mono)"
              >
                {m.b.toFixed(m.digits)} {m.unit}
              </text>

              {/* After bar */}
              <rect
                x={barX}
                y={top + 23}
                width={wA}
                height={14}
                rx="3"
                fill="#0f766e"
              />
              <text
                x={barX + wA + 8}
                y={top + 34}
                fill="#0f766e"
                fontSize="10.5"
                fontWeight="700"
                fontFamily="var(--mono)"
              >
                {m.a.toFixed(m.digits)} {m.unit}{" "}
                <tspan fill={isReduction ? "#0f766e" : isIncrease ? "#b45309" : "#64748b"}>
                  ({delta >= 0 ? "+" : ""}
                  {delta.toFixed(m.digits)} / {pct >= 0 ? "+" : ""}
                  {pct.toFixed(1)}%)
                </tspan>
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};
