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
  data_type?: string;
  status_category?: string;
  data_timestamp?: string;
  retrieved_at_utc?: string;
  fallback_active?: boolean;
}

export interface DataLineagePayload {
  why_combined: {
    headline: string;
    explanation: string;
    pillars: Array<{ badge: OriginBadgeType; title: string; summary: string }>;
  };
  sources: LineageSourceItem[];
}

export interface ModelComparisonEntry {
  model: string;
  mae: number;
  rmse: number;
  r2: number;
  pi80_halfwidth?: number;
}

export interface ModelValidationMetric {
  eligible_rows?: number;
  sampled_rows?: number;
  train_rows: number;
  test_rows: number;
  cv_folds?: number;
  purge_gap_min?: number;
  horizon_min?: number;
  test_mae: number;
  test_rmse: number;
  test_r2: number;
  baseline_type?: string;
  persistence_mae?: number | null;
  persistence_r2?: number | null;
  mean_baseline_mae?: number | null;
  mean_baseline_r2?: number | null;
  pi80_halfwidth?: number;
  pi90_halfwidth?: number;
  pi80_empirical_coverage?: number;
  model_comparison?: ModelComparisonEntry[];
  modeling_note?: string;
}

export interface DataLineagePanelProps {
  dataLineage?: DataLineagePayload | null;
  modelValidation?: Record<string, ModelValidationMetric> | null;
  kilnEligibleActiveRows?: number;
  kilnSampledModelRows?: number;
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

const MODEL_DISPLAY_META: Record<string, { label: string; unit: string; featured?: boolean }> = {
  fcao_arx60: { label: "Free Lime (f_CaO) 60-min ARX (Assay Horizon)", unit: "% CaO", featured: true },
  fcao_arx15: { label: "Free Lime (f_CaO) 15-min ARX", unit: "% CaO" },
  inlet_arx15: { label: "Kiln Inlet Temp 15-min ARX", unit: "°C" },
  inlet_arx60: { label: "Kiln Inlet Temp 60-min ARX", unit: "°C" },
  draft_arx15: { label: "Kiln Hood Draft 15-min ARX", unit: "Pa" },
  draft_arx60: { label: "Kiln Hood Draft 60-min ARX", unit: "Pa" },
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
  if (r2 >= 0.65) return "pill-emerald";
  if (r2 >= 0.0) return "pill-cyan";
  return "pill-red";
}

function formatCoveragePct(cov: number | null | undefined): string {
  if (cov === null || cov === undefined || !Number.isFinite(cov)) return "—";
  const pct = cov <= 1.0 ? cov * 100 : cov;
  return `${pct.toFixed(1)}%`;
}

function deriveStatusCategory(src: LineageSourceItem): { label: string; pillClass: string } {
  const rawCat = (src.status_category || "").trim();
  const upperCat = rawCat.toUpperCase();
  const upperStatus = (src.status_text || "").toUpperCase();
  const isFallback =
    src.fallback_active === true ||
    upperCat.includes("FALLBACK") ||
    upperStatus.includes("FALLBACK") ||
    upperStatus.includes("CACH") ||
    upperStatus.includes("OFFLINE");

  if (isFallback) {
    return { label: rawCat || "Fallback", pillClass: "pill-amber" };
  }
  if (upperCat.includes("LIVE") || (!rawCat && src.origin_badge === "LIVE_API")) {
    return { label: rawCat || "Live", pillClass: "pill-emerald" };
  }
  if (upperCat.includes("HIST") || upperCat.includes("RECORD") || (!rawCat && src.origin_badge === "RECORDED_SCADA")) {
    return { label: rawCat || "Historical", pillClass: "pill-cyan" };
  }
  if (upperCat.includes("REG") || upperCat.includes("OFFICIAL") || (!rawCat && src.origin_badge === "OFFICIAL_REGISTER")) {
    return { label: rawCat || "Official Register", pillClass: "pill-amber" };
  }
  return { label: rawCat || "Verified", pillClass: "pill-cyan" };
}

const DataFlowDiagram: React.FC = () => {
  const externalNodes: Array<{
    title: string;
    detail: string;
    dot: string;
    border: string;
  }> = [
    {
      title: "Kiln CSV (Hebei)",
      detail: "80,882 × 1m · 2024 Archive",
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
      title: "eFÜ Stack Portal",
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
      title: "DE Energy-Charts",
      detail: "EPEX €/MWh + gCO₂/kWh",
      dot: "#10b981",
      border: "rgba(16, 185, 129, 0.38)",
    },
    {
      title: "UK Elexon BMRS",
      detail: "15s Hz · 1m BOALF Dispatch",
      dot: "#10b981",
      border: "rgba(16, 185, 129, 0.38)",
    },
    {
      title: "DK Energinet",
      detail: "1m Grid SCADA · Flows",
      dot: "#10b981",
      border: "rgba(16, 185, 129, 0.38)",
    },
  ];

  return (
    <div style={{ width: "100%", overflowX: "auto" }}>
      <svg
        viewBox="0 0 1040 318"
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
        aria-label="Data flow from 10 external sources through Python ingestion, rolling-origin CV Ridge ARX and 7-rule software guardrail gate into the replay Control Room, Multi-Vertical OS and Audit Trail"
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

        {/* Stage 1: 10 External Sources */}
        <g transform="translate(16, 14)">
          <rect
            width="368"
            height="290"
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
            1 · 10 EXTERNAL DATA SOURCES
          </text>
          <text x="14" y="36" fill="#8b9bb4" fontSize="9.2" fontFamily="sans-serif">
            3 Historical SCADA CSVs · 3 German Registers · 4 Live APIs
          </text>

          {externalNodes.map((node, idx) => {
            const col = idx % 2;
            const row = Math.floor(idx / 2);
            const x = 12 + col * 174;
            const y = 46 + row * 47;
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
          y1="158"
          x2="420"
          y2="158"
          stroke="#38bdf8"
          strokeWidth="2"
          markerEnd="url(#dlp-arrow-cyan)"
        />
        <text
          x="403"
          y="148"
          textAnchor="middle"
          fill="#7dd3fc"
          fontSize="8.5"
          fontWeight="700"
          fontFamily="monospace"
        >
          INGEST
        </text>

        {/* Stage 2: Python Ingestion & Empirical Ridge ARX + 7-Rule Software Guardrails */}
        <g transform="translate(424, 14)">
          <rect
            width="284"
            height="290"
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
            2 · INGESTION, CV &amp; GUARDRAIL GATE
          </text>
          <text x="14" y="36" fill="#8b9bb4" fontSize="9.2" fontFamily="sans-serif">
            Rolling-Origin CV + Lexicographic Optimizer + Guardrails
          </text>

          <g transform="translate(12, 52)">
            <rect
              width="260"
              height="66"
              rx="6"
              fill="#09101d"
              stroke="rgba(56, 189, 248, 0.42)"
            />
            <text
              x="11"
              y="19"
              fill="#7dd3fc"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              PYTHON INGESTION &amp; QUIRK GUARDS
            </text>
            <text x="11" y="36" fill="#cbd5e1" fontSize="9.2" fontFamily="monospace">
              GB18030 · Sample-and-Hold Mask
            </text>
            <text x="11" y="51" fill="#8b9bb4" fontSize="8.8" fontFamily="monospace">
              eFÜ PNG Probe · BM25 SOP Retrieval
            </text>
          </g>

          <g transform="translate(12, 130)">
            <rect
              width="260"
              height="70"
              rx="6"
              fill="rgba(168, 85, 247, 0.08)"
              stroke="rgba(168, 85, 247, 0.48)"
            />
            <text
              x="11"
              y="19"
              fill="#d8b4fe"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              4-FOLD ROLLING CV &amp; ±PI80 INTERVALS
            </text>
            <text x="11" y="36" fill="#e6edf7" fontSize="9.2" fontFamily="monospace">
              240-Min Purge Gap · Unfloored R²
            </text>
            <text x="11" y="52" fill="#c4b5fd" fontSize="8.8" fontFamily="monospace">
              4-Tier Lexicographic Optimization
            </text>
          </g>

          <g transform="translate(12, 212)">
            <rect
              width="260"
              height="66"
              rx="6"
              fill="rgba(16, 185, 129, 0.1)"
              stroke="rgba(16, 185, 129, 0.52)"
            />
            <text
              x="11"
              y="19"
              fill="#34d399"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              7-RULE SOFTWARE GUARDRAIL GATE
            </text>
            <text x="11" y="36" fill="#ecfdf5" fontSize="9.2" fontFamily="monospace">
              Bounds · Ramp · Sensor Health · Draft
            </text>
            <text x="11" y="51" fill="#6ee7b7" fontSize="8.8" fontFamily="monospace">
              Replay Simulation Only (Non-SIL)
            </text>
          </g>
        </g>

        {/* Connector 2 -> 3 */}
        <line
          x1="710"
          y1="158"
          x2="744"
          y2="158"
          stroke="#10b981"
          strokeWidth="2"
          markerEnd="url(#dlp-arrow-emerald)"
        />
        <text
          x="727"
          y="148"
          textAnchor="middle"
          fill="#34d399"
          fontSize="8.5"
          fontWeight="700"
          fontFamily="monospace"
        >
          GATE
        </text>

        {/* Stage 3: Replay Control Room, Multi-Vertical OS & Audit Trail */}
        <g transform="translate(748, 14)">
          <rect
            width="276"
            height="290"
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
            3 · REPLAY &amp; AUDIT SURFACES
          </text>
          <text x="14" y="36" fill="#8b9bb4" fontSize="9.2" fontFamily="sans-serif">
            5-Step Guided Workflow, Live Grids &amp; Audit Ledger
          </text>

          <g transform="translate(12, 52)">
            <rect
              width="252"
              height="66"
              rx="6"
              fill="#09101d"
              stroke="rgba(56, 189, 248, 0.4)"
            />
            <text
              x="11"
              y="19"
              fill="#7dd3fc"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              REPLAY CONTROL ROOM &amp; WHAT-IF
            </text>
            <text x="11" y="36" fill="#e6edf7" fontSize="9.2" fontFamily="monospace">
              5-Step Guided Incident Diagnosis
            </text>
            <text x="11" y="51" fill="#8b9bb4" fontSize="8.8" fontFamily="monospace">
              Trade-Offs, ±PI80 &amp; EPEX 4h Cost
            </text>
          </g>

          <g transform="translate(12, 130)">
            <rect
              width="252"
              height="70"
              rx="6"
              fill="#09101d"
              stroke="rgba(56, 189, 248, 0.4)"
            />
            <text
              x="11"
              y="19"
              fill="#7dd3fc"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              LIVE GRIDS &amp; OTHER FACTORIES
            </text>
            <text x="11" y="36" fill="#e6edf7" fontSize="9.2" fontFamily="monospace">
              UK / DK / DE Live Grid Telemetry
            </text>
            <text x="11" y="52" fill="#8b9bb4" fontSize="8.8" fontFamily="monospace">
              Paper Sheet-Break + 110 kV Substation
            </text>
          </g>

          <g transform="translate(12, 212)">
            <rect
              width="252"
              height="66"
              rx="6"
              fill="#09101d"
              stroke="rgba(16, 185, 129, 0.42)"
            />
            <text
              x="11"
              y="19"
              fill="#34d399"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              PROVENANCE &amp; AUDIT LEDGER
            </text>
            <text x="11" y="36" fill="#e6edf7" fontSize="9.2" fontFamily="monospace">
              SQLite Decision &amp; Feedback Trail
            </text>
            <text x="11" y="51" fill="#8b9bb4" fontSize="8.8" fontFamily="monospace">
              Strict Historical vs. Live Separation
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
  kilnEligibleActiveRows,
  kilnSampledModelRows,
}) => {
  const [activeFilter, setActiveFilter] = useState<FilterKey>("ALL");
  const [expandedSamples, setExpandedSamples] = useState<Record<string, boolean>>({});
  const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>({});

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
    const entries = Object.entries(modelValidation);
    entries.sort(([a], [b]) => {
      if (a === "fcao_arx60") return -1;
      if (b === "fcao_arx60") return 1;
      return 0;
    });
    return entries;
  }, [modelValidation]);

  const toggleSample = (key: string) => {
    setExpandedSamples((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const toggleModelComparison = (key: string) => {
    setExpandedModels((prev) => ({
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
      {/* Explicit Provenance Separation Notice */}
      <div className="provenance-warning-box" role="note">
        <strong>Important Provenance Separation:</strong> Historical Zhang &amp; Hao (Hebei, 2024)
        kiln SCADA is paired for simulation with separate public CEMEX Rüdersdorf registers &amp; eFÜ
        limits — never interpret Hebei SCADA as actual CEMEX operating data.
      </div>

      {/* 1. Top Provenance Summary & Matrix Table */}
      {dataLineage ? (
        <div className="card" style={{ marginTop: 0, minWidth: 0 }}>
          <div className="card-header">
            <div style={{ maxWidth: 920 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <h2 className="card-title" style={{ fontSize: 15 }}>
                  Data Provenance Matrix — Historical Archive, Live European Feeds &amp; Official Registers
                </h2>
                <span className="pill pill-emerald">
                  {sources.length} SOURCES CATALOGED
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
                Every numeric stream in KilnPilot is tracked below by origin category, live vs.
                historical status, source timestamp, retrieval UTC timestamp, and whether fallback
                data is currently active.
              </p>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <OriginBadge badge="LIVE_API" />
              <OriginBadge badge="RECORDED_SCADA" />
              <OriginBadge badge="OFFICIAL_REGISTER" />
              <OriginBadge badge="MODEL_FORECAST" />
            </div>
          </div>

          {sources.length > 0 && (
            <div style={{ overflowX: "auto", marginTop: 6 }}>
              <table className="data-table provenance-matrix-table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Data Type</th>
                    <th>Status</th>
                    <th>Data Timestamp</th>
                    <th>Retrieved UTC</th>
                    <th>Fallback?</th>
                    <th>License</th>
                  </tr>
                </thead>
                <tbody>
                  {sources.map((src, idx) => {
                    const statusInfo = deriveStatusCategory(src);
                    const fallbackActive =
                      src.fallback_active === true || statusInfo.label.toLowerCase().includes("fallback");
                    return (
                      <tr key={src.id || `${src.name}-${idx}`}>
                        <td>
                          <div style={{ fontWeight: 600, color: "var(--text)" }}>{src.name}</div>
                          <div style={{ fontSize: 11, color: "var(--muted)" }}>{src.geography}</div>
                        </td>
                        <td className="mono" style={{ fontSize: 11.5, color: "#cbd5e1" }}>
                          {src.data_type || getOriginMeta(src.origin_badge).label}
                        </td>
                        <td>
                          <span className={`pill ${statusInfo.pillClass}`}>{statusInfo.label}</span>
                        </td>
                        <td className="mono" style={{ fontSize: 11.3, color: "#cbd5e1" }}>
                          {src.data_timestamp || src.time_coverage || "—"}
                        </td>
                        <td className="mono" style={{ fontSize: 11.3, color: "var(--muted)" }}>
                          {src.retrieved_at_utc || (src.origin_badge === "RECORDED_SCADA" ? "Bundled archive" : "—")}
                        </td>
                        <td>
                          {fallbackActive ? (
                            <span className="pill pill-amber">Yes (Fallback)</span>
                          ) : (
                            <span className="mono" style={{ fontSize: 11.3, color: "var(--muted)" }}>
                              No
                            </span>
                          )}
                        </td>
                        <td className="mono" style={{ fontSize: 11.2, color: "#94a3b8" }}>
                          {src.license || "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))",
              gap: 10,
              marginTop: 12,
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
            <h2 className="card-title">End-to-End Real Data Flow &amp; Replay Guardrail Architecture</h2>
            <div className="card-subtitle">
              {sources.length || 10} External Sources (3 Historical SCADA CSVs · 3 German Registers ·
              4 Live Grid/Site APIs) → Rolling-Origin CV &amp; 4-Tier Lexicographic Optimization +
              7-Rule Software Guardrail Gate → Replay Control Room &amp; Audit Ledger
            </div>
          </div>
          <span className="pill pill-cyan">REPLAY GUARDRAIL GATE</span>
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
                            DATA TYPE / STATUS
                          </div>
                          <div className="mono" style={{ fontSize: 11.5, color: "#cbd5e1" }}>
                            {src.data_type || getOriginMeta(src.origin_badge).label} ·{" "}
                            {deriveStatusCategory(src).label}
                            {src.fallback_active ? " (Fallback)" : ""}
                          </div>
                        </div>
                        <div>
                          <div
                            className="mono"
                            style={{ fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}
                          >
                            DATA TIMESTAMP / COVERAGE
                          </div>
                          <div className="mono" style={{ fontSize: 11.5, color: "#cbd5e1" }}>
                            {src.data_timestamp || src.time_coverage || "—"}
                          </div>
                        </div>
                        <div>
                          <div
                            className="mono"
                            style={{ fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}
                          >
                            RETRIEVED UTC
                          </div>
                          <div className="mono" style={{ fontSize: 11.5, color: "#cbd5e1" }}>
                            {src.retrieved_at_utc || (src.origin_badge === "RECORDED_SCADA" ? "Bundled archive" : "—")}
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

      {/* 4. Rolling-Origin Model Validation & Conformal Uncertainty Table */}
      {modelEntries.length > 0 && (
        <div className="card" style={{ marginTop: 0 }}>
          <div className="card-header">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <h2 className="card-title">
                  Rolling-Origin Model Validation &amp; Unfloored Baseline Comparison
                </h2>
                <OriginBadge badge="MODEL_FORECAST" />
              </div>
              <div className="card-subtitle" style={{ marginTop: 3 }}>
                4-fold rolling-origin CV with 240-min purge gap · unfloored R² · 80% conformal
                prediction intervals (±PI80)
                {kilnEligibleActiveRows !== undefined && (
                  <>
                    {" · "}
                    <span className="mono">
                      {kilnEligibleActiveRows.toLocaleString()} eligible active rows
                      {kilnSampledModelRows !== undefined
                        ? ` / ${kilnSampledModelRows.toLocaleString()} sampled model rows`
                        : ""}
                    </span>
                  </>
                )}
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
            SCADA rows, so short 15-minute persistence looks artificially strong. Evaluating{" "}
            <span className="mono">fcao_arx60</span> (60-min horizon) across 4 expanding CV folds
            with a 240-min purge gap and reporting <strong>unfloored R²</strong> +{" "}
            <span className="mono">±PI80</span> shows honest generalization against Naive
            Persistence, Linear OLS, Delta/Huber-Ridge, and Physical-Prior Hybrid models. Click any
            model row with a <span className="mono">▸</span> toggle to inspect its full benchmark.
          </div>

          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Rows / CV</th>
                  <th>MAE / Unfloored R²</th>
                  <th>±PI80 (Coverage)</th>
                  <th>Baselines (Persistence / Mean)</th>
                  <th>Notes</th>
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
                  const meanMae = metric.mean_baseline_mae;
                  const hasMeanMae = typeof meanMae === "number" && Number.isFinite(meanMae);
                  const meanR2 = metric.mean_baseline_r2;
                  const hasMeanR2 = typeof meanR2 === "number" && Number.isFinite(meanR2);

                  const comparisons = Array.isArray(metric.model_comparison)
                    ? metric.model_comparison
                    : [];
                  const hasComparisons = comparisons.length > 0;
                  const isExpanded = Boolean(expandedModels[modelKey]);

                  const eligibleRows = metric.eligible_rows ?? kilnEligibleActiveRows;
                  const sampledRows = metric.sampled_rows ?? kilnSampledModelRows;

                  return (
                    <React.Fragment key={modelKey}>
                      <tr
                        onClick={hasComparisons ? () => toggleModelComparison(modelKey) : undefined}
                        style={hasComparisons ? { cursor: "pointer" } : undefined}
                      >
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            {hasComparisons && (
                              <span className="mono" style={{ fontSize: 11, color: "var(--cyan)" }}>
                                {isExpanded ? "▾" : "▸"}
                              </span>
                            )}
                            <span style={{ fontWeight: 600, color: "var(--text)" }}>
                              {display ? display.label : modelKey}
                            </span>
                            {display?.featured && (
                              <span className="pill pill-cyan" style={{ fontSize: 9.5 }}>
                                60m HORIZON
                              </span>
                            )}
                          </div>
                          <div className="mono" style={{ fontSize: 11, color: "#7dd3fc" }}>
                            {modelKey}
                            {display ? ` · ${display.unit}` : ""}
                            {metric.horizon_min ? ` · ${metric.horizon_min}m` : ""}
                          </div>
                        </td>

                        <td className="mono" style={{ whiteSpace: "nowrap" }}>
                          <div>
                            {formatInteger(metric.train_rows)} / {formatInteger(metric.test_rows)}
                          </div>
                          <div style={{ fontSize: 10.5, color: "var(--muted)" }}>
                            {metric.cv_folds ? `${metric.cv_folds}-fold CV` : "Holdout"}
                            {metric.purge_gap_min ? ` · ${metric.purge_gap_min}m gap` : ""}
                          </div>
                          {(eligibleRows !== undefined || sampledRows !== undefined) && (
                            <div style={{ fontSize: 10.2, color: "#94a3b8" }}>
                              {eligibleRows !== undefined ? `${formatInteger(eligibleRows)} elig.` : ""}
                              {sampledRows !== undefined ? ` → ${formatInteger(sampledRows)} samp.` : ""}
                            </div>
                          )}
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

                        <td className="mono" style={{ whiteSpace: "nowrap" }}>
                          {metric.pi80_halfwidth !== undefined ? (
                            <>
                              <div style={{ fontWeight: 700, color: "#d8b4fe" }}>
                                ±{formatMetric(metric.pi80_halfwidth)}
                              </div>
                              <div style={{ fontSize: 10.5, color: "var(--muted)" }}>
                                {metric.pi80_empirical_coverage !== undefined
                                  ? `cal. ${formatCoveragePct(metric.pi80_empirical_coverage)}`
                                  : "80% PI"}
                                {metric.pi90_halfwidth !== undefined
                                  ? ` · 90% ±${formatMetric(metric.pi90_halfwidth)}`
                                  : ""}
                              </div>
                            </>
                          ) : (
                            <span style={{ color: "var(--muted)" }}>—</span>
                          )}
                        </td>

                        <td className="mono">
                          <div style={{ fontSize: 11.2, color: "#cbd5e1", fontWeight: 600 }}>
                            {metric.baseline_type || "Persistence / Mean"}
                          </div>
                          <div style={{ fontSize: 10.8, color: "var(--muted)", marginTop: 2 }}>
                            {hasPersistMae || hasPersistR2 ? (
                              <span>
                                Persist:{" "}
                                {typeof persistMae === "number" && Number.isFinite(persistMae)
                                  ? `MAE ${formatMetric(persistMae)}`
                                  : ""}
                                {typeof persistR2 === "number" && Number.isFinite(persistR2)
                                  ? ` R² ${persistR2.toFixed(3)}`
                                  : ""}
                              </span>
                            ) : (
                              <span>No persistence</span>
                            )}
                          </div>
                          {(hasMeanMae || hasMeanR2) && (
                            <div style={{ fontSize: 10.5, color: "#94a3b8" }}>
                              Mean:{" "}
                              {typeof meanMae === "number" && Number.isFinite(meanMae)
                                ? `MAE ${formatMetric(meanMae)}`
                                : ""}
                              {typeof meanR2 === "number" && Number.isFinite(meanR2)
                                ? ` R² ${meanR2.toFixed(3)}`
                                : ""}
                            </div>
                          )}
                        </td>

                        <td style={{ color: "#cbd5e1", maxWidth: 360, lineHeight: 1.45 }}>
                          {metric.modeling_note ||
                            "Rolling-origin cross-validation on active SCADA rows."}
                        </td>
                      </tr>

                      {hasComparisons && isExpanded && (
                        <tr style={{ background: "#080d16" }}>
                          <td colSpan={6} style={{ padding: "8px 14px" }}>
                            <div
                              className="mono"
                              style={{ fontSize: 10.5, color: "#7dd3fc", marginBottom: 6 }}
                            >
                              MODEL BENCHMARK COMPARISON — {modelKey}
                            </div>
                            <div style={{ overflowX: "auto" }}>
                              <table className="data-table" style={{ background: "#090f19" }}>
                                <thead>
                                  <tr>
                                    <th>Candidate Model</th>
                                    <th>MAE</th>
                                    <th>RMSE</th>
                                    <th>R² (Unfloored)</th>
                                    <th>±PI80 Half-Width</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {comparisons.map((cmp) => (
                                    <tr key={cmp.model}>
                                      <td style={{ fontWeight: 600, color: "var(--text)" }}>
                                        {cmp.model}
                                      </td>
                                      <td className="mono">{formatMetric(cmp.mae)}</td>
                                      <td className="mono">{formatMetric(cmp.rmse)}</td>
                                      <td className="mono">
                                        <span className={`pill ${r2BadgeClass(cmp.r2)}`}>
                                          {Number.isFinite(cmp.r2) ? cmp.r2.toFixed(3) : "—"}
                                        </span>
                                      </td>
                                      <td className="mono">
                                        {cmp.pi80_halfwidth !== undefined
                                          ? `±${formatMetric(cmp.pi80_halfwidth)}`
                                          : "—"}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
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
