import React, { useEffect, useState } from "react";

export interface MultiVerticalEpisode {
  row_idx: number;
  timestamp: string;
  break_in_minutes: number;
  risk_score_pct: number;
  top_drifting_sensors: Array<{
    tag: string;
    value: number;
    baseline_mean: number;
    z_score: number;
  }>;
  agent_action: string;
  trend_20_ticks: Array<{ t: string; signal: number; break_flag: number }>;
}

export interface MultiVerticalItem {
  id: string;
  name: string;
  dataset_title: string;
  total_rows: number;
  resolution: string;
  event_count: number;
  kpis: Array<{ label: string; value: string }>;
  featured_episodes: MultiVerticalEpisode[];
}

export interface MultiVerticalPayload {
  verticals: MultiVerticalItem[];
}

export interface MultiVerticalPanelProps {
  data?: MultiVerticalPayload | null;
  payload?: MultiVerticalPayload | null;
}

function formatReading(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1000) {
    return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  }
  if (abs >= 10) return value.toFixed(2);
  return value.toFixed(3);
}

function zScorePillClass(zScore: number): string {
  const absZ = Math.abs(zScore);
  if (absZ >= 2.0) return "pill-red";
  if (absZ >= 1.2) return "pill-amber";
  return "pill-cyan";
}

function riskPillClass(riskPct: number): string {
  if (riskPct >= 75) return "pill-red";
  if (riskPct >= 45) return "pill-amber";
  return "pill-emerald";
}

function verticalBadgeLabel(id: string): string {
  if (id === "pulp_paper_mill") return "PULP & PAPER · SHEET-BREAK SCADA";
  if (id === "steel_substation_15m") return "HEAVY INDUSTRY · 110 kV SUBSTATION";
  return id.toUpperCase();
}

interface TrendChartProps {
  ticks: Array<{ t: string; signal: number; break_flag: number }>;
  verticalName: string;
}

const Trend20TicksChart: React.FC<TrendChartProps> = ({ ticks, verticalName }) => {
  if (!ticks || ticks.length === 0) {
    return (
      <div className="chart-box" style={{ color: "var(--muted)", fontSize: 12 }}>
        No 20-tick telemetry window available for this episode.
      </div>
    );
  }

  const W = 540;
  const H = 196;
  const padL = 48;
  const padR = 14;
  const padT = 22;
  const padB = 26;

  const signals = ticks.map((item) => (Number.isFinite(item.signal) ? item.signal : 0));
  const rawMin = Math.min(...signals);
  const rawMax = Math.max(...signals);
  const rawSpan = rawMax - rawMin;
  const padY = rawSpan < 1e-6 ? 1 : rawSpan * 0.14;
  const minVal = rawMin - padY;
  const maxVal = rawMax + padY;
  const span = Math.max(1e-6, maxVal - minVal);

  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xOf = (idx: number): number =>
    ticks.length === 1 ? padL + plotW / 2 : padL + (idx / (ticks.length - 1)) * plotW;
  const yOf = (val: number): number => padT + (1 - (val - minVal) / span) * plotH;

  const linePoints = ticks
    .map((_, idx) => `${xOf(idx).toFixed(1)},${yOf(signals[idx]).toFixed(1)}`)
    .join(" ");

  const baselineY = H - padB;
  const areaPoints = `${xOf(0).toFixed(1)},${baselineY.toFixed(1)} ${linePoints} ${xOf(
    ticks.length - 1
  ).toFixed(1)},${baselineY.toFixed(1)}`;

  const midVal = (minVal + maxVal) / 2;
  const breakTicks = ticks
    .map((tick, idx) => ({ tick, idx, val: signals[idx] }))
    .filter((entry) => entry.tick.break_flag === 1);

  const firstLabel = ticks[0]?.t ?? "";
  const midLabel = ticks[Math.floor((ticks.length - 1) / 2)]?.t ?? "";
  const lastLabel = ticks[ticks.length - 1]?.t ?? "";

  let lastLabelX = -Infinity;

  return (
    <div className="chart-box">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          marginBottom: 6,
          flexWrap: "wrap",
        }}
      >
        <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
          20-TICK REAL TELEMETRY WINDOW ({verticalName})
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="mono" style={{ fontSize: 10.5, color: "#7dd3fc" }}>
            ─── Primary Signal
          </span>
          <span className="mono" style={{ fontSize: 10.5, color: "#f87171" }}>
            ● Break / Event Flag ({breakTicks.length})
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: "100%", height: "auto", display: "block" }}
        role="img"
        aria-label={`20-tick real telemetry trend chart for ${verticalName}`}
      >
        <defs>
          <linearGradient id="mvSignalFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(56, 189, 248, 0.25)" />
            <stop offset="100%" stopColor="rgba(56, 189, 248, 0.02)" />
          </linearGradient>
        </defs>

        {[maxVal, midVal, minVal].map((gridVal, gIdx) => {
          const gy = yOf(gridVal);
          return (
            <g key={gIdx}>
              <line
                x1={padL}
                y1={gy}
                x2={W - padR}
                y2={gy}
                stroke="rgba(148, 163, 184, 0.14)"
                strokeDasharray="3,3"
              />
              <text
                x={padL - 6}
                y={gy + 3}
                textAnchor="end"
                fill="#64748b"
                fontSize="9"
                fontFamily="monospace"
              >
                {formatReading(gridVal)}
              </text>
            </g>
          );
        })}

        <polygon points={areaPoints} fill="url(#mvSignalFill)" />
        <polyline
          fill="none"
          stroke="#38bdf8"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={linePoints}
        />

        {ticks.map((tick, idx) => {
          if (tick.break_flag === 1) return null;
          return (
            <circle
              key={`pt-${idx}`}
              cx={xOf(idx)}
              cy={yOf(signals[idx])}
              r="2.1"
              fill="#38bdf8"
              opacity={0.85}
            />
          );
        })}

        {breakTicks.map(({ idx, val, tick }) => {
          const cx = xOf(idx);
          const cy = yOf(val);
          const showBadge = cx - lastLabelX >= 48;
          if (showBadge) lastLabelX = cx;
          return (
            <g key={`brk-${idx}-${tick.t}`}>
              <line
                x1={cx}
                y1={padT}
                x2={cx}
                y2={H - padB}
                stroke="rgba(239, 68, 68, 0.65)"
                strokeWidth="1.5"
                strokeDasharray="3,2"
              />
              <circle
                cx={cx}
                cy={cy}
                r="7.2"
                fill="rgba(239, 68, 68, 0.22)"
                stroke="rgba(239, 68, 68, 0.55)"
                strokeWidth="1"
              />
              <circle
                cx={cx}
                cy={cy}
                r="4"
                fill="#ef4444"
                stroke="#fecaca"
                strokeWidth="1.2"
              />
              {showBadge && (
                <text
                  x={Math.min(W - padR - 18, Math.max(padL + 18, cx))}
                  y={padT - 6}
                  textAnchor="middle"
                  fill="#f87171"
                  fontSize="8.5"
                  fontWeight="700"
                  fontFamily="monospace"
                >
                  BREAK
                </text>
              )}
            </g>
          );
        })}

        <text x={padL} y={H - 7} fill="#64748b" fontSize="9" fontFamily="monospace">
          {firstLabel}
        </text>
        <text
          x={padL + plotW / 2}
          y={H - 7}
          textAnchor="middle"
          fill="#94a3b8"
          fontSize="9"
          fontFamily="monospace"
        >
          {midLabel}
        </text>
        <text
          x={W - padR}
          y={H - 7}
          textAnchor="end"
          fill="#e2e8f0"
          fontSize="9"
          fontFamily="monospace"
        >
          {lastLabel}
        </text>
      </svg>
    </div>
  );
};

export const MultiVerticalPanel: React.FC<MultiVerticalPanelProps> = ({ data, payload }) => {
  const resolved = data ?? payload ?? null;
  const verticals = resolved?.verticals ?? [];

  const [selectedVerticalId, setSelectedVerticalId] = useState<string>(
    verticals[0]?.id ?? ""
  );
  const [selectedEpisodeIdx, setSelectedEpisodeIdx] = useState<number>(0);

  useEffect(() => {
    if (verticals.length === 0) {
      if (selectedVerticalId !== "") setSelectedVerticalId("");
      return;
    }
    const stillExists = verticals.some((v) => v.id === selectedVerticalId);
    if (!stillExists) {
      setSelectedVerticalId(verticals[0].id);
      setSelectedEpisodeIdx(0);
    }
  }, [verticals, selectedVerticalId]);

  if (verticals.length === 0) {
    return (
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Agentic Factory OS — Cross-Vertical Portability</h2>
            <div className="card-subtitle">
              Same semantic tag mapper, statistical anomaly detector, and safety-gated action engine
              across Pulp &amp; Paper SCADA, Heavy-Industry 110 kV Substation SCADA, and the 80,882-row
              Rotary Cement Kiln.
            </div>
          </div>
          <span className="pill pill-amber">AWAITING TELEMETRY PAYLOAD</span>
        </div>
        <div className="mono" style={{ fontSize: 12, color: "var(--muted)" }}>
          No cross-vertical SCADA datasets loaded.
        </div>
      </div>
    );
  }

  const activeVertical =
    verticals.find((v) => v.id === selectedVerticalId) ?? verticals[0];
  const episodes = activeVertical.featured_episodes ?? [];
  const safeEpisodeIdx =
    episodes.length > 0 ? Math.min(selectedEpisodeIdx, episodes.length - 1) : 0;
  const activeEpisode: MultiVerticalEpisode | null = episodes[safeEpisodeIdx] ?? null;

  const handleSelectVertical = (id: string) => {
    setSelectedVerticalId(id);
    setSelectedEpisodeIdx(0);
  };

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div className="card">
        <div className="card-header">
          <div style={{ maxWidth: 880 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
                style={{ flexShrink: 0 }}
              >
                <rect
                  x="2.5"
                  y="2.5"
                  width="8"
                  height="8"
                  rx="2"
                  stroke="#38bdf8"
                  strokeWidth="1.8"
                />
                <rect
                  x="13.5"
                  y="2.5"
                  width="8"
                  height="8"
                  rx="2"
                  stroke="#10b981"
                  strokeWidth="1.8"
                />
                <rect
                  x="8"
                  y="13.5"
                  width="8"
                  height="8"
                  rx="2"
                  stroke="#f59e0b"
                  strokeWidth="1.8"
                />
                <path
                  d="M6.5 10.5V12.5H12M17.5 10.5V12.5H12M12 12.5V13.5"
                  stroke="#94a3b8"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
              <h2 className="card-title">
                Juna AI Agentic Factory OS — Cross-Vertical Portability
              </h2>
              <span className="pill pill-cyan">SAME SEMANTIC TAG MAPPER</span>
              <span className="pill pill-emerald">SAME ANOMALY DETECTOR &amp; SAFETY GATE</span>
            </div>
            <div className="card-subtitle" style={{ marginTop: 5 }}>
              Identical statistical anomaly engine, ISA-95 semantic tag mapper, and safety-gated
              action policy running zero-rewrite on real{" "}
              <strong style={{ color: "var(--text)" }}>
                Pulp &amp; Paper Machine Sheet-Break SCADA
              </strong>{" "}
              and real{" "}
              <strong style={{ color: "var(--text)" }}>
                Heavy-Industry 110 kV Substation 15-Min Smart-Meter SCADA
              </strong>{" "}
              alongside the{" "}
              <strong style={{ color: "var(--text)" }}>80,882-row Rotary Cement Kiln</strong>.
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {verticals.map((vertical) => {
              const isActive = vertical.id === activeVertical.id;
              return (
                <button
                  key={vertical.id}
                  type="button"
                  className="btn"
                  onClick={() => handleSelectVertical(vertical.id)}
                  aria-pressed={isActive}
                  style={
                    isActive
                      ? {
                          borderColor: "var(--cyan)",
                          background:
                            "linear-gradient(180deg, rgba(56, 189, 248, 0.18), rgba(13, 20, 32, 0.96))",
                          color: "#e0f2fe",
                          boxShadow: "inset 0 0 0 1px rgba(56, 189, 248, 0.3)",
                        }
                      : undefined
                  }
                >
                  <span
                    className="mono"
                    style={{
                      fontSize: 10.5,
                      color: isActive ? "#38bdf8" : "var(--muted)",
                    }}
                  >
                    {vertical.id}
                  </span>
                  <span>{vertical.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            padding: "8px 10px",
            borderRadius: 8,
            background: "#090f19",
            border: "1px solid var(--border)",
            marginBottom: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="pill pill-cyan">{verticalBadgeLabel(activeVertical.id)}</span>
            <span style={{ fontWeight: 600, fontSize: 12.5 }}>{activeVertical.dataset_title}</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="pill pill-emerald">
              {activeVertical.total_rows.toLocaleString()} REAL ROWS
            </span>
            <span className="pill pill-cyan">CADENCE: {activeVertical.resolution}</span>
            <span
              className={`pill ${
                activeVertical.event_count > 0 ? "pill-amber" : "pill-emerald"
              }`}
            >
              {activeVertical.event_count.toLocaleString()} LABELED EVENTS
            </span>
          </div>
        </div>

        {activeVertical.kpis && activeVertical.kpis.length > 0 && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
              gap: 8,
            }}
          >
            {activeVertical.kpis.slice(0, 4).map((kpi, idx) => (
              <div key={`${kpi.label}-${idx}`} className="kpi-card">
                <div className="kpi-label">{kpi.label}</div>
                <div className="kpi-val mono" style={{ fontSize: 17 }}>
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {!activeEpisode ? (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Featured Anomaly Episodes</h3>
            <span className="pill pill-amber">0 EPISODES AVAILABLE</span>
          </div>
          <div className="mono" style={{ fontSize: 12, color: "var(--muted)" }}>
            No featured anomaly episodes present for {activeVertical.name}.
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="card-header">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <h3 className="card-title">
                  Episode Replay · Row #{activeEpisode.row_idx.toLocaleString()}
                </h3>
                <span className="pill pill-cyan">{activeEpisode.timestamp}</span>
                <span
                  className={`pill ${
                    activeEpisode.break_in_minutes <= 15 ? "pill-red" : "pill-amber"
                  }`}
                >
                  EVENT IN {activeEpisode.break_in_minutes} MIN
                </span>
                <span className={`pill ${riskPillClass(activeEpisode.risk_score_pct)}`}>
                  RISK {activeEpisode.risk_score_pct.toFixed(1)}%
                </span>
              </div>
              <div className="card-subtitle" style={{ marginTop: 3 }}>
                Real multi-tag drift snapshot and 20-tick pre-event trajectory from{" "}
                {activeVertical.dataset_title}.
              </div>
            </div>

            {episodes.length > 1 && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span className="mono" style={{ fontSize: 10.5, color: "var(--muted)" }}>
                  EPISODES:
                </span>
                {episodes.map((ep, idx) => {
                  const selected = idx === safeEpisodeIdx;
                  return (
                    <button
                      key={`${ep.row_idx}-${ep.timestamp}-${idx}`}
                      type="button"
                      className={`pill ${
                        selected ? "pill-cyan" : riskPillClass(ep.risk_score_pct)
                      }`}
                      onClick={() => setSelectedEpisodeIdx(idx)}
                      style={{
                        cursor: "pointer",
                        opacity: selected ? 1 : 0.72,
                        boxShadow: selected
                          ? "0 0 0 1px rgba(56, 189, 248, 0.55)"
                          : "none",
                      }}
                    >
                      #{idx + 1} · {ep.timestamp} ({ep.risk_score_pct.toFixed(0)}%)
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
              padding: "11px 13px",
              marginBottom: 12,
              borderRadius: 8,
              background:
                "linear-gradient(90deg, rgba(16, 185, 129, 0.14) 0%, rgba(56, 189, 248, 0.08) 100%)",
              border: "1px solid rgba(16, 185, 129, 0.45)",
            }}
          >
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10, flex: "1 1 320px" }}>
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
                style={{ flexShrink: 0, marginTop: 2 }}
              >
                <path
                  d="M12 2.5L4.5 5.8V11.5C4.5 16.4 7.7 20.8 12 22C16.3 20.8 19.5 16.4 19.5 11.5V5.8L12 2.5Z"
                  stroke="#34d399"
                  strokeWidth="1.8"
                  fill="rgba(16, 185, 129, 0.18)"
                />
                <path
                  d="M9 12.2L11.1 14.3L15.3 9.8"
                  stroke="#6ee7b7"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <div>
                <div
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    letterSpacing: "0.05em",
                    color: "#34d399",
                    marginBottom: 3,
                  }}
                >
                  SAFETY-GATED AGENT ACTION
                </div>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#ecfdf5", lineHeight: 1.4 }}>
                  {activeEpisode.agent_action || "Hold baseline setpoints; monitor drift envelope."}
                </div>
              </div>
            </div>
            <span className="pill pill-emerald">INTERLOCK GATED</span>
          </div>

          <div className="control-grid" style={{ marginTop: 0 }}>
            <Trend20TicksChart
              ticks={activeEpisode.trend_20_ticks ?? []}
              verticalName={activeVertical.name}
            />

            <div className="chart-box" style={{ padding: "10px 12px" }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 6,
                }}
              >
                <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
                  TOP DRIFTING SENSORS (Z-SCORE ANOMALY RANK)
                </span>
                <span className="pill pill-cyan">
                  {activeEpisode.top_drifting_sensors?.length ?? 0} TAGS
                </span>
              </div>

              {!activeEpisode.top_drifting_sensors ||
              activeEpisode.top_drifting_sensors.length === 0 ? (
                <div className="mono" style={{ fontSize: 12, color: "var(--muted)", padding: 8 }}>
                  No drifting sensors reported for this episode.
                </div>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Tag</th>
                        <th>Real Reading</th>
                        <th>Normal Baseline</th>
                        <th>Z-Score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeEpisode.top_drifting_sensors.map((sensor, sIdx) => (
                        <tr key={`${sensor.tag}-${sIdx}`}>
                          <td className="mono" style={{ color: "#7dd3fc", fontWeight: 600 }}>
                            {sensor.tag}
                          </td>
                          <td className="mono" style={{ fontWeight: 700 }}>
                            {formatReading(sensor.value)}
                          </td>
                          <td className="mono" style={{ color: "var(--muted)" }}>
                            {formatReading(sensor.baseline_mean)}
                          </td>
                          <td>
                            <span className={`pill ${zScorePillClass(sensor.z_score)}`}>
                              {sensor.z_score >= 0 ? "+" : ""}
                              {Number.isFinite(sensor.z_score)
                                ? sensor.z_score.toFixed(2)
                                : "0.00"}
                              σ
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
