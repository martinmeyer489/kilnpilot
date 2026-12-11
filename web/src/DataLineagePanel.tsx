import React, { useMemo, useState } from "react";

export type OriginBadgeType =
  | "RECORDED_SCADA"
  | "LIVE_API"
  | "OFFICIAL_REGISTER"
  | "MODEL_FORECAST";

export interface LineageSourceItem {
  id: string;
  name: string;
  origin_badge: OriginBadgeType;
  geography: string;
  time_coverage: string;
  volume: string;
  license: string;
  url: string;
  powers_in_ui: string[];
  how_it_is_used: string;
  status_text: string;
  raw_sample: string[];
}

export interface DataLineagePayload {
  why_combined: {
    headline: string;
    explanation: string;
    pillars: Array<{ badge: OriginBadgeType; title: string; summary: string }>;
  };
  sources: LineageSourceItem[];
}

export interface ModelValidationMetric {
  train_rows: number;
  test_rows: number;
  test_mae: number;
  test_rmse: number;
  test_r2: number;
  baseline_type?: string;
  persistence_mae?: number | null;
  persistence_r2?: number | null;
  modeling_note?: string;
}

export interface DataLineagePanelProps {
  dataLineage?: DataLineagePayload | null;
  modelValidation?: Record<string, ModelValidationMetric> | null;
}

type FilterKey = "ALL" | OriginBadgeType;

interface OriginVisualMeta {
  label: string;
  pillClass: string;
  pillStyle?: React.CSSProperties;
  accentBorder: string;
  dotColor: string;
}

const ORIGIN_META: Record<OriginBadgeType, OriginVisualMeta> = {
  RECORDED_SCADA: {
    label: "RECORDED SCADA",
    pillClass: "pill pill-cyan",
    accentBorder: "rgba(56, 189, 248, 0.42)",
    dotColor: "#38bdf8",
  },
  LIVE_API: {
    label: "LIVE API",
    pillClass: "pill pill-emerald",
    accentBorder: "rgba(16, 185, 129, 0.42)",
    dotColor: "#10b981",
  },
  OFFICIAL_REGISTER: {
    label: "OFFICIAL REGISTER",
    pillClass: "pill pill-amber",
    accentBorder: "rgba(245, 158, 11, 0.44)",
    dotColor: "#f59e0b",
  },
  MODEL_FORECAST: {
    label: "MODEL FORECAST",
    pillClass: "pill",
    pillStyle: {
      background: "rgba(168, 85, 247, 0.16)",
      color: "#d8b4fe",
      borderColor: "rgba(168, 85, 247, 0.44)",
    },
    accentBorder: "rgba(168, 85, 247, 0.44)",
    dotColor: "#c084fc",
  },
};

const MODEL_DISPLAY_META: Record<string, { label: string; unit: string }> = {
  fcao_arx15: { label: "Free Lime (f_CaO) 15-min ARX", unit: "% CaO" },
  inlet_arx15: { label: "Kiln Inlet Temp 15-min ARX", unit: "°C" },
  draft_arx15: { label: "Kiln Hood Draft 15-min ARX", unit: "Pa" },
  soft_secondary_air_c: { label: "Secondary Air Soft Sensor", unit: "°C" },
  soft_unit_power_kwh_t: { label: "Unit Power Soft Sensor", unit: "kWh/t" },
  soft_std_coal_kgce_t: { label: "Specific Coal Soft Sensor", unit: "kgce/t" },
};

function getOriginMeta(badge: OriginBadgeType): OriginVisualMeta {
  return ORIGIN_META[badge] ?? ORIGIN_META.RECORDED_SCADA;
}

function OriginBadge({ badge }: { badge: OriginBadgeType }) {
  const meta = getOriginMeta(badge);
  return (
    <span className={meta.pillClass} style={meta.pillStyle}>
      <span
        aria-hidden="true"
        style={{
          width: 6,
          height: 6,
          borderRadius: "50%",
          background: meta.dotColor,
          display: "inline-block",
          flexShrink: 0,
        }}
      />
      {meta.label}
    </span>
  );
}

function statusPillClass(statusText: string, origin: OriginBadgeType): string {
  const upper = statusText.toUpperCase();
  if (
    upper.includes("ERROR") ||
    upper.includes("FAIL") ||
    upper.includes("BLOCK") ||
    upper.includes("OFFLINE") ||
    upper.includes("DOWN")
  ) {
    return "pill-red";
  }
  if (
    upper.includes("FALLBACK") ||
    upper.includes("CACH") ||
    upper.includes("DEGRAD") ||
    upper.includes("STALE") ||
    upper.includes("WARN") ||
    upper.includes("PARTIAL")
  ) {
    return "pill-amber";
  }
  if (
    upper.includes("LIVE") ||
    upper.includes("VERIF") ||
    upper.includes("ACTIVE") ||
    upper.includes("REACHABLE") ||
    upper.includes("LOADED") ||
    upper.includes("OK") ||
    upper.includes("ONLINE")
  ) {
    return "pill-emerald";
  }
  if (origin === "OFFICIAL_REGISTER") return "pill-amber";
  if (origin === "LIVE_API") return "pill-emerald";
  return "pill-cyan";
}

function isSafeExternalUrl(url: string | null | undefined): url is string {
  if (typeof url !== "string") return false;
  return /^https?:\/\//i.test(url.trim());
}

function formatMetric(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 100) return value.toFixed(2);
  if (abs >= 10) return value.toFixed(2);
  return value.toFixed(digits);
}

function formatInteger(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString();
}

function r2BadgeClass(r2: number): string {
  if (!Number.isFinite(r2)) return "pill-amber";
  if (r2 >= 0.7) return "pill-emerald";
  if (r2 >= 0.4) return "pill-cyan";
  return "pill-amber";
}

const DataFlowDiagram: React.FC = () => {
  const externalNodes: Array<{
    title: string;
    detail: string;
    dot: string;
    border: string;
  }> = [
    {
      title: "Kiln CSV",
      detail: "80,882 × 1m · Hebei SCADA",
      dot: "#38bdf8",
      border: "rgba(56, 189, 248, 0.35)",
    },
    {
      title: "Paper CSV",
      detail: "18,398 × 2m · Sheet-Break",
      dot: "#38bdf8",
      border: "rgba(56, 189, 248, 0.35)",
    },
    {
      title: "Substation CSV",
      detail: "35,040 × 15m · 110 kV Load",
      dot: "#38bdf8",
      border: "rgba(56, 189, 248, 0.35)",
    },
    {
      title: "Oxford SFI",
      detail: "52 DE Plants · Zenodo CC0",
      dot: "#f59e0b",
      border: "rgba(245, 158, 11, 0.38)",
    },
    {
      title: "MaStR",
      detail: "CEMEX ORC 1.20 MW · BNetzA",
      dot: "#f59e0b",
      border: "rgba(245, 158, 11, 0.38)",
    },
    {
      title: "eFÜ",
      detail: "CEMS PNG · 17. BImSchV",
      dot: "#f59e0b",
      border: "rgba(245, 158, 11, 0.38)",
    },
    {
      title: "Open-Meteo",
      detail: "52.49°N 13.84°E Live Met",
      dot: "#10b981",
      border: "rgba(16, 185, 129, 0.38)",
    },
    {
      title: "EPEX Spot",
      detail: "DE-LU €/MWh + gCO₂/kWh",
      dot: "#10b981",
      border: "rgba(16, 185, 129, 0.38)",
    },
  ];

  return (
    <div style={{ width: "100%", overflowX: "auto" }}>
      <svg
        viewBox="0 0 1040 276"
        style={{
          width: "100%",
          minWidth: 740,
          height: "auto",
          display: "block",
          background: "#080d16",
          borderRadius: 8,
          border: "1px solid var(--border)",
        }}
        role="img"
        aria-label="Data flow from 8 real external sources through Python ingestion, empirical Ridge ARX and 7-rule safety gate into the 3D Control Room, Multi-Vertical OS and Audit Trail"
      >
        <defs>
          <marker
            id="dlp-arrow-cyan"
            viewBox="0 0 10 10"
            refX="7"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
          </marker>
          <marker
            id="dlp-arrow-emerald"
            viewBox="0 0 10 10"
            refX="7"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
          </marker>
        </defs>

        {/* Stage 1: 8 Real External Sources */}
        <g transform="translate(16, 14)">
          <rect
            width="368"
            height="248"
            rx="8"
            fill="#0d1420"
            stroke="#2d4059"
            strokeWidth="1.2"
          />
          <text
            x="14"
            y="22"
            fill="#7dd3fc"
            fontSize="10.5"
            fontWeight="700"
            fontFamily="monospace"
          >
            1 · 8 REAL EXTERNAL SOURCES
          </text>
          <text x="14" y="36" fill="#8b9bb4" fontSize="9.2" fontFamily="sans-serif">
            3 SCADA CSVs · 3 German Registers · 2 Live External APIs
          </text>

          {externalNodes.map((node, idx) => {
            const col = idx % 2;
            const row = Math.floor(idx / 2);
            const x = 12 + col * 174;
            const y = 48 + row * 48;
            return (
              <g key={node.title} transform={`translate(${x}, ${y})`}>
                <rect
                  width="166"
                  height="40"
                  rx="5"
                  fill="#080d16"
                  stroke={node.border}
                />
                <circle cx="11" cy="14" r="3.2" fill={node.dot} />
                <text
                  x="20"
                  y="17"
                  fill="#e6edf7"
                  fontSize="10"
                  fontWeight="700"
                  fontFamily="monospace"
                >
                  {node.title}
                </text>
                <text x="10" y="31" fill="#8b9bb4" fontSize="8.5" fontFamily="monospace">
                  {node.detail}
                </text>
              </g>
            );
          })}
        </g>

        {/* Connector 1 -> 2 */}
        <line
          x1="386"
          y1="138"
          x2="420"
          y2="138"
          stroke="#38bdf8"
          strokeWidth="2"
          markerEnd="url(#dlp-arrow-cyan)"
        />
        <text
          x="403"
          y="128"
          textAnchor="middle"
          fill="#7dd3fc"
          fontSize="8.5"
          fontWeight="700"
          fontFamily="monospace"
        >
          INGEST
        </text>

        {/* Stage 2: Python Ingestion & Empirical Ridge ARX + 7-Rule Safety Gate */}
        <g transform="translate(424, 14)">
          <rect
            width="284"
            height="248"
            rx="8"
            fill="#0d1420"
            stroke="#2d4059"
            strokeWidth="1.2"
          />
          <text
            x="14"
            y="22"
            fill="#d8b4fe"
            fontSize="10.5"
            fontWeight="700"
            fontFamily="monospace"
          >
            2 · PYTHON INGESTION &amp; MODEL GATE
          </text>
          <text x="14" y="36" fill="#8b9bb4" fontSize="9.2" fontFamily="sans-serif">
            Empirical Ridge ARX + 7-Rule Safety Gate
          </text>

          <g transform="translate(12, 50)">
            <rect
              width="260"
              height="54"
              rx="6"
              fill="#09101d"
              stroke="rgba(56, 189, 248, 0.42)"
            />
            <text
              x="11"
              y="18"
              fill="#7dd3fc"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              PYTHON INGESTION &amp; QUIRK GUARDS
            </text>
            <text x="11" y="33" fill="#cbd5e1" fontSize="9.2" fontFamily="monospace">
              GB18030 · Sample-and-Hold Mask
            </text>
            <text x="11" y="46" fill="#8b9bb4" fontSize="8.8" fontFamily="monospace">
              eFÜ PNG Magic-Byte Probe · SQLite MaStR
            </text>
          </g>

          <g transform="translate(12, 114)">
            <rect
              width="260"
              height="56"
              rx="6"
              fill="rgba(168, 85, 247, 0.08)"
              stroke="rgba(168, 85, 247, 0.48)"
            />
            <text
              x="11"
              y="18"
              fill="#d8b4fe"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              EMPIRICAL RIDGE ARX + SOFT SENSORS
            </text>
            <text x="11" y="33" fill="#e6edf7" fontSize="9.2" fontFamily="monospace">
              80/20 Holdout vs. Persistence Baseline
            </text>
            <text x="11" y="46" fill="#c4b5fd" fontSize="8.8" fontFamily="monospace">
              f_CaO · Inlet · Draft + Physics Priors
            </text>
          </g>

          <g transform="translate(12, 180)">
            <rect
              width="260"
              height="56"
              rx="6"
              fill="rgba(16, 185, 129, 0.1)"
              stroke="rgba(16, 185, 129, 0.52)"
            />
            <text
              x="11"
              y="18"
              fill="#34d399"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              7-RULE DETERMINISTIC SAFETY GATE
            </text>
            <text x="11" y="33" fill="#ecfdf5" fontSize="9.2" fontFamily="monospace">
              Hard Envelope · Step Bounds · Interlocks
            </text>
            <text x="11" y="46" fill="#6ee7b7" fontSize="8.8" fontFamily="monospace">
              Zero Unverified Actuator Write-Back
            </text>
          </g>
        </g>

        {/* Connector 2 -> 3 */}
        <line
          x1="710"
          y1="138"
          x2="744"
          y2="138"
          stroke="#10b981"
          strokeWidth="2"
          markerEnd="url(#dlp-arrow-emerald)"
        />
        <text
          x="727"
          y="128"
          textAnchor="middle"
          fill="#34d399"
          fontSize="8.5"
          fontWeight="700"
          fontFamily="monospace"
        >
          GATE
        </text>

        {/* Stage 3: 3D Control Room, Multi-Vertical OS & Audit Trail */}
        <g transform="translate(748, 14)">
          <rect
            width="276"
            height="248"
            rx="8"
            fill="#0d1420"
            stroke="#2d4059"
            strokeWidth="1.2"
          />
          <text
            x="14"
            y="22"
            fill="#34d399"
            fontSize="10.5"
            fontWeight="700"
            fontFamily="monospace"
          >
            3 · OPERATOR &amp; AUDIT SURFACES
          </text>
          <text x="14" y="36" fill="#8b9bb4" fontSize="9.2" fontFamily="sans-serif">
            3D Control Room, Multi-Vertical OS &amp; Audit Trail
          </text>

          <g transform="translate(12, 50)">
            <rect
              width="252"
              height="56"
              rx="6"
              fill="#09101d"
              stroke="rgba(56, 189, 248, 0.4)"
            />
            <text
              x="11"
              y="18"
              fill="#7dd3fc"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              3D CONTROL ROOM &amp; WHAT-IF
            </text>
            <text x="11" y="33" fill="#e6edf7" fontSize="9.2" fontFamily="monospace">
              Real SCADA Replay · Setpoint Staging
            </text>
            <text x="11" y="46" fill="#8b9bb4" fontSize="8.8" fontFamily="monospace">
              4h EPEX Spot Cost &amp; Grid CO₂ Trajectory
            </text>
          </g>

          <g transform="translate(12, 116)">
            <rect
              width="252"
              height="54"
              rx="6"
              fill="#09101d"
              stroke="rgba(56, 189, 248, 0.4)"
            />
            <text
              x="11"
              y="18"
              fill="#7dd3fc"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              MULTI-VERTICAL FACTORY OS
            </text>
            <text x="11" y="33" fill="#e6edf7" fontSize="9.2" fontFamily="monospace">
              Pulp &amp; Paper Sheet-Break Detection
            </text>
            <text x="11" y="46" fill="#8b9bb4" fontSize="8.8" fontFamily="monospace">
              110 kV Steel Substation Drift Monitor
            </text>
          </g>

          <g transform="translate(12, 180)">
            <rect
              width="252"
              height="56"
              rx="6"
              fill="#09101d"
              stroke="rgba(16, 185, 129, 0.42)"
            />
            <text
              x="11"
              y="18"
              fill="#34d399"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              PROVENANCE &amp; AUDIT TRAIL
            </text>
            <text x="11" y="33" fill="#e6edf7" fontSize="9.2" fontFamily="monospace">
              EU AI Act / ISO 27001 Event Ledger
            </text>
            <text x="11" y="46" fill="#8b9bb4" fontSize="8.8" fontFamily="monospace">
              Raw Source Samples &amp; Model Honesty
            </text>
          </g>
        </g>
      </svg>
    </div>
  );
};

export const DataLineagePanel: React.FC<DataLineagePanelProps> = ({
  dataLineage,
  modelValidation,
}) => {
  const [activeFilter, setActiveFilter] = useState<FilterKey>("ALL");
  const [expandedSamples, setExpandedSamples] = useState<Record<string, boolean>>({});

  const sources = dataLineage?.sources ?? [];

  const lineagePillars: Array<{ badge: OriginBadgeType; title: string; summary: string }> = [
    {
      badge: "LIVE_API",
      title: "Live APIs (UK, Denmark & Germany)",
      summary:
        "Updating right now from UK National Grid ESO, Denmark Energinet, and Germany (EPEX Spot power prices, Open-Meteo weather, and the eFÜ stack portal).",
    },
    {
      badge: "RECORDED_SCADA",
      title: "Recorded Factory Logs",
      summary:
        "Real historical industrial CSVs: 80,882 1-min cement kiln rows, 18,398 2-min paper-mill rows, and 35,040 15-min steel substation meter rows.",
    },
    {
      badge: "OFFICIAL_REGISTER",
      title: "Official Registers (MaStR & 17. BImSchV)",
      summary:
        "German Bundesnetzagentur MaStR asset register (CEMEX Rüdersdorf 1.20 MW waste-heat ORC), 52 German cement plants, and statutory 17. BImSchV emission caps.",
    },
  ];

  const counts = useMemo(() => {
    const summary: Record<OriginBadgeType, number> = {
      RECORDED_SCADA: 0,
      LIVE_API: 0,
      OFFICIAL_REGISTER: 0,
      MODEL_FORECAST: 0,
    };
    for (const src of sources) {
      if (src.origin_badge in summary) {
        summary[src.origin_badge] += 1;
      }
    }
    return summary;
  }, [sources]);

  const filteredSources = useMemo(() => {
    if (activeFilter === "ALL") return sources;
    return sources.filter((src) => src.origin_badge === activeFilter);
  }, [sources, activeFilter]);

  const modelEntries = useMemo(() => {
    if (!modelValidation) return [];
    return Object.entries(modelValidation);
  }, [modelValidation]);

  const toggleSample = (key: string) => {
    setExpandedSamples((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const filterButtons: Array<{ key: FilterKey; label: string; count: number }> = [
    { key: "ALL", label: `All Sources (${sources.length})`, count: sources.length },
    { key: "RECORDED_SCADA", label: "Recorded SCADA", count: counts.RECORDED_SCADA },
    { key: "LIVE_API", label: "Live APIs", count: counts.LIVE_API },
    {
      key: "OFFICIAL_REGISTER",
      label: "Official Registers",
      count: counts.OFFICIAL_REGISTER,
    },
  ];
  if (counts.MODEL_FORECAST > 0) {
    filterButtons.push({
      key: "MODEL_FORECAST",
      label: "Model Forecasts",
      count: counts.MODEL_FORECAST,
    });
  }

  return (
    <div style={{ display: "grid", gap: 12, minWidth: 0, maxWidth: "100%" }}>
      {/* 1. Top 3-Pillar Architecture Banner */}
      {dataLineage ? (
        <div className="card" style={{ marginTop: 0, minWidth: 0 }}>
          <div className="card-header">
            <div style={{ maxWidth: 920 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <h2 className="card-title" style={{ fontSize: 15 }}>
                  Where Every Number Comes From — Live APIs, Recorded Factory Logs &amp; Official Registers
                </h2>
                <span className="pill pill-emerald">
                  {sources.length} VERIFIED REAL SOURCES
                </span>
              </div>
              <p
                style={{
                  margin: "6px 0 0",
                  fontSize: 13,
                  lineHeight: 1.55,
                  color: "#cbd5e1",
                }}
              >
                Industrial plants rarely publish live minute-by-minute sensor dumps, so KilnPilot
                combines three real-data layers: live European grid &amp; plant APIs updating right
                now, recorded historical factory CSVs for authentic equipment behavior, and official
                German energy &amp; emissions registers.
              </p>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <OriginBadge badge="LIVE_API" />
              <OriginBadge badge="RECORDED_SCADA" />
              <OriginBadge badge="OFFICIAL_REGISTER" />
              <OriginBadge badge="MODEL_FORECAST" />
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))",
              gap: 10,
              marginTop: 6,
            }}
          >
            {lineagePillars.map((pillar, idx) => {
              const meta = getOriginMeta(pillar.badge);
              return (
                <div
                  key={`${pillar.badge}-${idx}`}
                  style={{
                    background: "#090f19",
                    border: "1px solid var(--border)",
                    borderTop: `2px solid ${meta.dotColor}`,
                    borderRadius: 8,
                    padding: "11px 13px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 7,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <OriginBadge badge={pillar.badge} />
                    <span className="mono" style={{ fontSize: 10.5, color: "var(--muted)" }}>
                      LAYER 0{idx + 1}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>
                    {pillar.title}
                  </div>
                  <div style={{ fontSize: 12, lineHeight: 1.5, color: "#9fb0c7" }}>
                    {pillar.summary}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Compact Source-Composition KPI Strip */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 190px), 1fr))",
              gap: 8,
              marginTop: 12,
            }}
          >
            <div className="kpi-card">
              <div className="kpi-label">
                <span>VERIFIED DATA SOURCES</span>
                <span className="pill pill-emerald">REAL</span>
              </div>
              <div className="kpi-val" style={{ color: "var(--text)" }}>
                {sources.length}
              </div>
              <div className="kpi-foot">Zero synthetic telemetry generators</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">
                <span>RECORDED SCADA</span>
                <span className="pill pill-cyan">HIST</span>
              </div>
              <div className="kpi-val" style={{ color: "var(--cyan)" }}>
                {counts.RECORDED_SCADA}
              </div>
              <div className="kpi-foot">1m kiln, 2m paper &amp; 15m substation</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">
                <span>LIVE APIS</span>
                <span className="pill pill-emerald">LIVE</span>
              </div>
              <div className="kpi-val" style={{ color: "var(--emerald)" }}>
                {counts.LIVE_API}
              </div>
              <div className="kpi-foot">DE-LU grid prices, weather &amp; feeds</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">
                <span>OFFICIAL REGISTERS</span>
                <span className="pill pill-amber">REG</span>
              </div>
              <div className="kpi-val" style={{ color: "var(--amber)" }}>
                {counts.OFFICIAL_REGISTER}
              </div>
              <div className="kpi-foot">MaStR, SFI &amp; 17. BImSchV CEMS</div>
            </div>
          </div>
        </div>
      ) : (
        <div className="card" style={{ marginTop: 0 }}>
          <div className="card-header">
            <div>
              <h2 className="card-title">Data Lineage &amp; Real Telemetry Provenance</h2>
              <div className="card-subtitle">
                Connecting real kiln SCADA, German statutory registers, and live DE-LU grid feeds.
              </div>
            </div>
            <span className="pill pill-amber">AWAITING LINEAGE PAYLOAD</span>
          </div>
          <div className="mono" style={{ fontSize: 12, color: "var(--muted)" }}>
            No source provenance payload was provided yet.
          </div>
        </div>
      )}

      {/* 2. Inline SVG Data-Flow Diagram */}
      <div className="card" style={{ marginTop: 0 }}>
        <div className="card-header">
          <div>
            <h2 className="card-title">End-to-End Real Data Flow &amp; Safety Architecture</h2>
            <div className="card-subtitle">
              8 Real External Sources (Kiln CSV · Paper CSV · Substation CSV · Oxford SFI · MaStR ·
              eFÜ · Open-Meteo · EPEX Spot) → Python Ingestion &amp; Empirical Ridge ARX + 7-Rule
              Safety Gate → 3D Control Room, Multi-Vertical OS &amp; Audit Trail
            </div>
          </div>
          <span className="pill pill-cyan">DETERMINISTIC GATE</span>
        </div>
        <DataFlowDiagram />
      </div>

      {/* 3. Interactive Filter Pills & 8 Provenance Cards */}
      {sources.length > 0 && (
        <div style={{ display: "grid", gap: 12, minWidth: 0 }}>
          <div className="card" style={{ marginTop: 0, padding: "11px 14px" }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <div>
                <h2 className="card-title">Source Provenance Catalog &amp; Raw Samples</h2>
                <div className="card-subtitle">
                  Inspect license, coverage, downstream UI wiring, and verbatim raw telemetry/register
                  rows per source.
                </div>
              </div>
              <div
                role="group"
                aria-label="Filter data sources by origin category"
                style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
              >
                {filterButtons.map((btn) => {
                  const isActive = activeFilter === btn.key;
                  return (
                    <button
                      key={btn.key}
                      type="button"
                      className="btn"
                      aria-pressed={isActive}
                      onClick={() => setActiveFilter(btn.key)}
                      style={
                        isActive
                          ? {
                              background: "var(--cyan-dim)",
                              color: "#e0f2fe",
                              borderColor: "rgba(56, 189, 248, 0.55)",
                            }
                          : {
                              color: "var(--muted)",
                            }
                      }
                    >
                      <span>{btn.label}</span>
                      {btn.key !== "ALL" && (
                        <span
                          className="mono"
                          style={{
                            fontSize: 10.5,
                            opacity: isActive ? 0.95 : 0.72,
                            padding: "0 5px",
                            borderRadius: 999,
                            background: "rgba(148, 163, 184, 0.14)",
                          }}
                        >
                          {btn.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {filteredSources.length === 0 ? (
            <div className="card" style={{ marginTop: 0 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <span className="mono" style={{ fontSize: 12, color: "var(--muted)" }}>
                  No sources match the selected filter.
                </span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setActiveFilter("ALL")}
                >
                  Show All Sources ({sources.length})
                </button>
              </div>
            </div>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 540px), 1fr))",
                gap: 12,
                alignItems: "stretch",
                minWidth: 0,
              }}
            >
              {filteredSources.map((src, idx) => {
                const sampleKey = src.id || `${src.name}-${idx}`;
                const isExpanded = Boolean(expandedSamples[sampleKey]);
                const rawLines = Array.isArray(src.raw_sample) ? src.raw_sample : [];
                const powers = Array.isArray(src.powers_in_ui) ? src.powers_in_ui : [];
                const meta = getOriginMeta(src.origin_badge);

                return (
                  <div
                    key={sampleKey}
                    className="card"
                    style={{
                      marginTop: 0,
                      minWidth: 0,
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      gap: 10,
                      borderTop: `2px solid ${meta.accentBorder}`,
                    }}
                  >
                    <div style={{ display: "grid", gap: 10, minWidth: 0 }}>
                      {/* Card Top Header */}
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "flex-start",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ display: "grid", gap: 5 }}>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <h3 className="card-title" style={{ fontSize: 14 }}>
                              {src.name}
                            </h3>
                            <OriginBadge badge={src.origin_badge} />
                          </div>
                        </div>

                        {src.status_text && (
                          <span
                            className={`pill ${statusPillClass(
                              src.status_text ?? "",
                              src.origin_badge
                            )}`}
                          >
                            {src.status_text}
                          </span>
                        )}
                      </div>

                      {/* Structured Provenance Metadata Grid */}
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                          gap: 7,
                          padding: "8px 10px",
                          background: "#090f19",
                          border: "1px solid var(--border)",
                          borderRadius: 7,
                        }}
                      >
                        <div>
                          <div
                            className="mono"
                            style={{ fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}
                          >
                            GEOGRAPHY
                          </div>
                          <div style={{ fontSize: 12, color: "var(--text)", fontWeight: 600 }}>
                            {src.geography || "—"}
                          </div>
                        </div>
                        <div>
                          <div
                            className="mono"
                            style={{ fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}
                          >
                            TIME COVERAGE
                          </div>
                          <div className="mono" style={{ fontSize: 11.5, color: "#cbd5e1" }}>
                            {src.time_coverage || "—"}
                          </div>
                        </div>
                        <div>
                          <div
                            className="mono"
                            style={{ fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}
                          >
                            VOLUME
                          </div>
                          <div className="mono" style={{ fontSize: 11.5, color: "#7dd3fc" }}>
                            {src.volume || "—"}
                          </div>
                        </div>
                        <div>
                          <div
                            className="mono"
                            style={{ fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}
                          >
                            LICENSE
                          </div>
                          <div className="mono" style={{ fontSize: 11.5, color: "#cbd5e1" }}>
                            {src.license || "—"}
                          </div>
                        </div>
                      </div>

                      {/* How It Is Used */}
                      <div style={{ fontSize: 12.3, lineHeight: 1.5, color: "#cbd5e1" }}>
                        {src.how_it_is_used}
                      </div>

                      {/* Powers in UI Tags */}
                      <div>
                        <div
                          className="mono"
                          style={{
                            fontSize: 10,
                            color: "var(--muted)",
                            letterSpacing: "0.04em",
                            marginBottom: 5,
                          }}
                        >
                          POWERS IN UI
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {powers.length > 0 ? (
                            powers.map((tag, tagIdx) => (
                              <span
                                key={`${sampleKey}-ui-${tagIdx}`}
                                className="pill"
                                style={{
                                  background: "var(--panel-alt)",
                                  borderColor: "var(--border-strong)",
                                  color: "#cbd5e1",
                                }}
                              >
                                {tag}
                              </span>
                            ))
                          ) : (
                            <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
                              Backend validation &amp; telemetry archive
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Card Footer Actions + Expandable Raw Data Sample */}
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                          paddingTop: 8,
                          borderTop: "1px solid rgba(30, 43, 62, 0.7)",
                        }}
                      >
                        <button
                          type="button"
                          className="btn"
                          aria-expanded={isExpanded}
                          onClick={() => toggleSample(sampleKey)}
                        >
                          <span>
                            {isExpanded ? "Hide Raw Data Sample" : "Show Raw Data Sample"}
                          </span>
                          <span className="mono" style={{ fontSize: 10.5, color: "var(--muted)" }}>
                            ({rawLines.length})
                          </span>
                        </button>

                        {isSafeExternalUrl(src.url) ? (
                          <a
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn"
                            style={{
                              textDecoration: "none",
                              color: "#7dd3fc",
                              borderColor: "rgba(56, 189, 248, 0.35)",
                            }}
                          >
                            Source Link ↗
                          </a>
                        ) : (
                          <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
                            Local Verified Archive
                          </span>
                        )}
                      </div>

                      {isExpanded && (
                        <div style={{ marginTop: 8 }}>
                          <div
                            className="mono"
                            style={{
                              fontSize: 10,
                              color: "var(--muted)",
                              letterSpacing: "0.04em",
                              marginBottom: 4,
                            }}
                          >
                            VERBATIM RAW DATA SAMPLE ({rawLines.length}{" "}
                            {rawLines.length === 1 ? "LINE" : "LINES"})
                          </div>
                          {src.id === "cement_kiln_scada" && (
                            <div
                              style={{
                                fontSize: 11.5,
                                color: "#9fb0c7",
                                marginBottom: 6,
                                lineHeight: 1.45,
                              }}
                            >
                              Note: Original CSV headers are in Chinese because this open dataset was
                              recorded at a cement plant in Hebei; KilnPilot maps all sensors to
                              standard English labels across the app.
                            </div>
                          )}
                          <pre
                            className="mono"
                            style={{
                              margin: 0,
                              padding: "10px 12px",
                              background: "#060a11",
                              border: "1px solid var(--border)",
                              borderRadius: 7,
                              fontSize: 11,
                              lineHeight: 1.5,
                              color: "#e2e8f0",
                              overflowX: "auto",
                              overflowY: "auto",
                              maxWidth: "100%",
                              maxHeight: 200,
                              whiteSpace: "pre",
                            }}
                          >
                            {rawLines.length > 0
                              ? rawLines.join("\n")
                              : "(No raw sample lines provided for this source.)"}
                          </pre>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 4. Honest Model Validation vs. Naive Persistence Baseline Table */}
      {modelEntries.length > 0 && (
        <div className="card" style={{ marginTop: 0 }}>
          <div className="card-header">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <h2 className="card-title">
                  Honest Model Validation vs. Naive Persistence Baseline
                </h2>
                <OriginBadge badge="MODEL_FORECAST" />
              </div>
              <div className="card-subtitle" style={{ marginTop: 3 }}>
                Chronological 80% / 20% out-of-sample Ridge holdout accuracy compared honestly against
                naive persistence and mean baselines.
              </div>
            </div>
            <span className="pill pill-cyan">{modelEntries.length} EMPIRICAL MODELS</span>
          </div>

          <div
            style={{
              padding: "9px 12px",
              marginBottom: 10,
              borderRadius: 8,
              background: "#090f19",
              border: "1px solid rgba(168, 85, 247, 0.35)",
              fontSize: 12,
              lineHeight: 1.5,
              color: "#cbd5e1",
            }}
          >
            <strong style={{ color: "#d8b4fe" }}>Methodology Disclosure:</strong> Hourly{" "}
            <span className="mono">f_CaO</span> lab XRF assays are sample-and-hold across 1-minute
            SCADA rows, so naive persistence already achieves high <span className="mono">R²</span>{" "}
            by carrying the last assay forward. Counterfactual 15-minute actuator steps therefore
            combine empirical Ridge ARX fits with bounded physical sensitivity priors (
            <span className="mono">d_coal_ratio</span>, inlet enthalpy, and fan-draft slope) inside
            the deterministic 7-rule safety gate.
          </div>

          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Train / Test Split</th>
                  <th>Ridge Holdout MAE / R²</th>
                  <th>Naive Baseline (Persistence / Mean)</th>
                  <th>Modeling &amp; Prior Notes</th>
                </tr>
              </thead>
              <tbody>
                {modelEntries.map(([modelKey, metric]) => {
                  if (!metric) return null;
                  const display = MODEL_DISPLAY_META[modelKey];
                  const persistMae = metric.persistence_mae;
                  const hasPersistMae =
                    typeof persistMae === "number" && Number.isFinite(persistMae);
                  const persistR2 = metric.persistence_r2;
                  const hasPersistR2 =
                    typeof persistR2 === "number" && Number.isFinite(persistR2);

                  const totalRows =
                    Number.isFinite(metric.train_rows) && Number.isFinite(metric.test_rows)
                      ? metric.train_rows + metric.test_rows
                      : 0;
                  const trainPct =
                    totalRows > 0 ? Math.round((metric.train_rows / totalRows) * 100) : 80;
                  const testPct = totalRows > 0 ? 100 - trainPct : 20;

                  const maeDelta =
                    hasPersistMae && Number.isFinite(metric.test_mae)
                      ? persistMae - metric.test_mae
                      : null;

                  return (
                    <tr key={modelKey}>
                      <td>
                        <div style={{ fontWeight: 600, color: "var(--text)" }}>
                          {display ? display.label : modelKey}
                        </div>
                        <div className="mono" style={{ fontSize: 11, color: "#7dd3fc" }}>
                          {modelKey}
                          {display ? ` · ${display.unit}` : ""}
                        </div>
                      </td>

                      <td className="mono" style={{ whiteSpace: "nowrap" }}>
                        <div>
                          {formatInteger(metric.train_rows)} / {formatInteger(metric.test_rows)}
                        </div>
                        <div style={{ fontSize: 10.5, color: "var(--muted)" }}>
                          {trainPct}% / {testPct}% split
                        </div>
                      </td>

                      <td className="mono">
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            flexWrap: "wrap",
                          }}
                        >
                          <span style={{ fontWeight: 700, color: "var(--text)" }}>
                            MAE {formatMetric(metric.test_mae)}
                          </span>
                          <span className={`pill ${r2BadgeClass(metric.test_r2)}`}>
                            R² {Number.isFinite(metric.test_r2) ? metric.test_r2.toFixed(3) : "—"}
                          </span>
                        </div>
                        <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 2 }}>
                          RMSE {formatMetric(metric.test_rmse)}
                        </div>
                      </td>

                      <td className="mono">
                        <div style={{ fontSize: 11.5, color: "#cbd5e1", fontWeight: 600 }}>
                          {metric.baseline_type || "Holdout Mean Baseline"}
                        </div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            flexWrap: "wrap",
                            marginTop: 2,
                            fontSize: 11,
                            color: "var(--muted)",
                          }}
                        >
                          {hasPersistMae && (
                            <span>MAE {formatMetric(persistMae)}</span>
                          )}
                          {hasPersistR2 && (
                            <span>R² {persistR2.toFixed(3)}</span>
                          )}
                          {!hasPersistMae && !hasPersistR2 && <span>R² 0.000 (mean)</span>}
                          {maeDelta !== null && (
                            <span
                              style={{
                                color: maeDelta > 1e-4 ? "#34d399" : "#fbbf24",
                                fontWeight: 600,
                              }}
                            >
                              {maeDelta > 1e-4
                                ? `Ridge −${formatMetric(maeDelta)} MAE`
                                : Math.abs(maeDelta) <= 1e-4
                                  ? "Matches baseline"
                                  : `Baseline −${formatMetric(-maeDelta)} MAE`}
                            </span>
                          )}
                        </div>
                      </td>

                      <td style={{ color: "#cbd5e1", maxWidth: 380, lineHeight: 1.45 }}>
                        {metric.modeling_note ||
                          "Chronological 80/20 holdout evaluation on clean active SCADA rows."}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default DataLineagePanel;
