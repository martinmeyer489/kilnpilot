import React, { useEffect, useMemo, useRef, useState } from "react";
import { EpexMarketChart, MiniSparkline, RealHistorianChart, TrajectoryChart } from "./Charts";
import { DataLineagePanel, OriginBadgeType } from "./DataLineagePanel";
import { Kiln3DScene } from "./Kiln3DScene";
import { LiveTelemetryPanel, type LiveTicker } from "./LiveTelemetryPanel";
import { MultiVerticalPanel } from "./MultiVerticalPanel";
import { SynopticFlow } from "./SynopticFlow";
import { Actuators, BootstrapPayload, QaReply, VerificationResult } from "./types";

type TabId = "control" | "live" | "workbench" | "multivertical" | "provenance";
type WorkflowStep = "overview" | "detect" | "evidence" | "sops" | "tradeoffs" | "guardrails";

const WORKFLOW_STEPS: Array<{ id: WorkflowStep; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "detect", label: "1. Detect" },
  { id: "evidence", label: "2. Evidence" },
  { id: "sops", label: "3. SOPs" },
  { id: "tradeoffs", label: "4. Trade-Offs" },
  { id: "guardrails", label: "5. Guardrails" },
];

const NON_SIL_DISCLAIMER =
  "Application-level deterministic software guardrails for replay simulation — not a certified SIL/IEC 61508 safety system.";

const ORIGIN_CLASS: Record<OriginBadgeType, string> = {
  RECORDED_SCADA: "origin-badge origin-recorded",
  LIVE_API: "origin-badge origin-live",
  OFFICIAL_REGISTER: "origin-badge origin-register",
  MODEL_FORECAST: "origin-badge origin-model",
};

const ORIGIN_TEXT: Record<OriginBadgeType, string> = {
  RECORDED_SCADA: "RECORDED SCADA",
  LIVE_API: "LIVE API",
  OFFICIAL_REGISTER: "OFFICIAL REGISTER",
  MODEL_FORECAST: "MODEL FORECAST",
};

const UNIT_FRIENDLY_NAMES: Record<string, string> = {
  "PREHEATER-C2-C4": "1. Preheater Tower & Raw Meal Feed",
  "CALCINER-01": "2. Inline Calciner & Tail Exhaust Fan",
  "KILN-01": "3. Rotary Kiln Drum & Burner",
  "COOLER-ORC-01": "4. Clinker Cooler, ORC & 110 kV Grid",
};

const ACTUATOR_PLAIN_LABELS: Record<keyof Actuators, string> = {
  kiln_feed_tph: "Raw material feed",
  calciner_coal_tph: "Coal fuel",
  tail_fan_amps: "Main exhaust fan",
  head_fan_amps: "Cooler exhaust fan",
};

const MODEL_PLAIN_LABELS: Record<string, string> = {
  fcao_arx60: "Cement quality in 60 min (free lime — true assay horizon)",
  fcao_arx15: "Cement quality in 15 min (free lime)",
  inlet_arx15: "Kiln inlet temp in 15 min",
  inlet_arx60: "Kiln inlet temp in 60 min",
  draft_arx15: "Furnace suction in 15 min",
  draft_arx60: "Furnace suction in 60 min",
  soft_secondary_air_c: "Cooler air backup sensor",
  soft_unit_power_kwh_t: "Kiln power backup sensor",
  soft_std_coal_kgce_t: "Coal rate backup sensor",
};

function formatGuardrailStatus(status: string): { label: string; pillClass: string } {
  const upper = (status || "").toUpperCase();
  if (upper === "ALL_GUARDRAILS_PASSED" || upper === "VERIFIED_SAFE") {
    return { label: "All Guardrails Passed", pillClass: "pill-emerald" };
  }
  if (upper === "PASS_WITH_WARNINGS") {
    return { label: "Pass With Warnings", pillClass: "pill-amber" };
  }
  if (upper === "BLOCKED") {
    return { label: "Blocked", pillClass: "pill-red" };
  }
  return { label: status.replace(/_/g, " "), pillClass: "pill-cyan" };
}

function formatConfidencePct(val: number | undefined): string {
  if (val === undefined || !Number.isFinite(val)) return "—";
  const pct = val <= 1.0 ? val * 100 : val;
  return `${Math.round(pct)}%`;
}

function formatCoveragePct(val: number | undefined): string {
  if (val === undefined || !Number.isFinite(val)) return "—";
  const pct = val <= 1.0 ? val * 100 : val;
  return `${pct.toFixed(1)}%`;
}

function formatMetricNum(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 10) return value.toFixed(2);
  return value.toFixed(digits);
}

function r2BadgeClass(r2: number): string {
  if (!Number.isFinite(r2)) return "pill-amber";
  if (r2 >= 0.65) return "pill-emerald";
  if (r2 >= 0.0) return "pill-cyan";
  return "pill-red";
}

function finiteNumberOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function extractLiveTicker(raw: unknown): LiveTicker | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  if ("uk_elexon" in obj || "dk_energinet" in obj || "de_energy_charts" in obj) {
    const uk = (obj.uk_elexon ?? {}) as Record<string, unknown>;
    const dk = (obj.dk_energinet ?? {}) as Record<string, unknown>;
    const de = (obj.de_energy_charts ?? {}) as Record<string, unknown>;
    const ukFreq = (uk.frequency ?? {}) as Record<string, unknown>;
    return {
      uk_hz: uk.live ? finiteNumberOrNull(ukFreq.latest_hz) : null,
      dk_plants_mw: dk.live ? finiteNumberOrNull(dk.central_plants_mw) : null,
      dk_co2_g_kwh: dk.live ? finiteNumberOrNull(dk.co2_g_kwh) : null,
      de_price_eur_mwh: de.live ? finiteNumberOrNull(de.epex_price_eur_mwh) : null,
      live_count: typeof obj.live_source_count === "number" ? obj.live_source_count : 0,
      fetched_at_utc: typeof obj.fetched_at_utc === "string" ? obj.fetched_at_utc : "",
    };
  }

  const nested =
    obj.ticker && typeof obj.ticker === "object"
      ? obj.ticker
      : obj.live_ticker && typeof obj.live_ticker === "object"
        ? obj.live_ticker
        : obj;
  const candidate = nested as Record<string, unknown>;
  if (!("uk_hz" in candidate || "dk_plants_mw" in candidate || "de_price_eur_mwh" in candidate)) {
    return null;
  }
  return {
    uk_hz: finiteNumberOrNull(candidate.uk_hz),
    dk_plants_mw: finiteNumberOrNull(candidate.dk_plants_mw),
    dk_co2_g_kwh: finiteNumberOrNull(candidate.dk_co2_g_kwh),
    de_price_eur_mwh: finiteNumberOrNull(candidate.de_price_eur_mwh),
    live_count: typeof candidate.live_count === "number" ? candidate.live_count : 0,
    fetched_at_utc: typeof candidate.fetched_at_utc === "string" ? candidate.fetched_at_utc : "",
  };
}

export const App: React.FC = () => {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>("control");
  const [draftActuators, setDraftActuators] = useState<Actuators | null>(null);
  const [liveVer, setLiveVer] = useState<VerificationResult | null>(null);
  const [isCustomWhatIf, setIsCustomWhatIf] = useState(false);
  const [selectedUnit, setSelectedUnit] = useState<string>("KILN-01");
  const [show2DFallback, setShow2DFallback] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [workflowStep, setWorkflowStep] = useState<WorkflowStep>("overview");
  const [expandedModelRows, setExpandedModelRows] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [liveTicker, setLiveTicker] = useState<LiveTicker | null>(null);

  const [question, setQuestion] = useState("");
  const [qaReply, setQaReply] = useState<QaReply | null>(null);
  const [qaBusy, setQaBusy] = useState(false);

  const [shiftAuthor, setShiftAuthor] = useState("J. Weber (Control Room)");
  const [shiftArea, setShiftArea] = useState("Pyroprocessing");
  const [shiftNote, setShiftNote] = useState("");
  const simAbortRef = useRef<AbortController | null>(null);
  const replayInFlightRef = useRef(false);

  const applyBundle = (bundle: BootstrapPayload, toast?: string) => {
    setData(bundle);
    setDraftActuators(bundle.recommendation.proposed_actuators);
    setLiveVer(bundle.recommendation.verification);
    setIsCustomWhatIf(false);
    if (bundle.live_ticker) {
      setLiveTicker((prev) => prev ?? bundle.live_ticker ?? null);
    }
    if (toast) setBanner(toast);
  };

  useEffect(() => {
    // Every visitor starts on the same curated real moment (server state is shared).
    fetch("/api/scenario", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario_id: "real_fcao_excursion_43894" }),
    })
      .then((r) => (r.ok ? r.json() : fetch("/api/bootstrap").then((b) => b.json())))
      .then((b: BootstrapPayload) => applyBundle(b))
      .catch((err) => setBanner(`Failed to connect to plant gateway: ${String(err)}`));
  }, []);

  const isLiveTab = activeTab === "live";
  useEffect(() => {
    if (isLiveTab) return;
    let cancelled = false;
    const fetchTicker = async () => {
      try {
        const res = await fetch("/api/live-telemetry");
        if (!res.ok) return;
        const raw: unknown = await res.json();
        const ticker = extractLiveTicker(raw);
        if (!cancelled && ticker) {
          setLiveTicker(ticker);
        }
      } catch {
        // Ignore transient live-feed errors in background strip polling.
      }
    };
    void fetchTicker();
    const id = window.setInterval(() => {
      void fetchTicker();
    }, 30000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [isLiveTab]);

  useEffect(() => {
    if (activeTab !== "control" && isPlaying) {
      setIsPlaying(false);
    }
  }, [activeTab, isPlaying]);

  const handleScenario = async (scenarioId: string, nextStep: WorkflowStep = "overview") => {
    setIsPlaying(false);
    setBusy(true);
    setQaReply(null);
    setWorkflowStep(nextStep);
    try {
      const res = await fetch("/api/scenario", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario_id: scenarioId }),
      });
      const bundle: BootstrapPayload = await res.json();
      if (scenarioId === "real_frozen_sensor_2905" || scenarioId === "real_fcao_excursion_43894") {
        setSelectedUnit("COOLER-ORC-01");
      } else if (scenarioId === "real_draft_collapse_50989") {
        setSelectedUnit("CALCINER-01");
      } else {
        setSelectedUnit("KILN-01");
      }
      applyBundle(bundle);
      setBanner(null);
    } finally {
      setBusy(false);
    }
  };

  const handleReplay = async (minutes: number, silent = false) => {
    if (replayInFlightRef.current) return;
    replayInFlightRef.current = true;
    if (!silent) setBusy(true);
    try {
      const res = await fetch("/api/replay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ minutes }),
      });
      if (!res.ok) return;
      const bundle: BootstrapPayload = await res.json();
      applyBundle(bundle);
      setBanner(null);
    } finally {
      replayInFlightRef.current = false;
      if (!silent) setBusy(false);
    }
  };

  const replayRef = useRef(handleReplay);
  replayRef.current = handleReplay;

  useEffect(() => {
    if (!isPlaying || activeTab !== "control") return;
    const id = window.setInterval(() => {
      void replayRef.current(1, true);
    }, 4000);
    return () => window.clearInterval(id);
  }, [isPlaying, activeTab]);

  const handleSliderChange = async (key: keyof Actuators, value: number) => {
    if (!draftActuators) return;
    const next = { ...draftActuators, [key]: value };
    setDraftActuators(next);
    setIsCustomWhatIf(true);
    if (simAbortRef.current) {
      simAbortRef.current.abort();
    }
    const ctrl = new AbortController();
    simAbortRef.current = ctrl;
    try {
      const res = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actuators: next }),
        signal: ctrl.signal,
      });
      if (res.ok) {
        const preview = await res.json();
        setLiveVer(preview.verification);
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setBanner(`Simulation preview error: ${String(err)}`);
      }
    }
  };

  const handleResetToAi = () => {
    if (!data) return;
    setDraftActuators(data.recommendation.proposed_actuators);
    setLiveVer(data.recommendation.verification);
    setIsCustomWhatIf(false);
  };

  const handleApprove = async () => {
    if (!draftActuators) return;
    setBusy(true);
    try {
      const res = await fetch("/api/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actuators: draftActuators,
          operator_note: isCustomWhatIf ? "Operator fine-tuned What-If replay vector" : "Approved AI replay proposal",
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        setLiveVer(payload.verification);
        setBanner(`Replay Guardrail Blocked: ${(payload.verification?.blocked_reasons || []).join("; ")}`);
      } else {
        applyBundle(payload, "Replay setpoints applied & simulation advanced +15 min in historical archive.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Operator elected to hold replay trajectory." }),
      });
      const bundle: BootstrapPayload = await res.json();
      applyBundle(bundle, "Replay proposal rejected — logged to operator feedback memory & SQLite audit trail.");
    } finally {
      setBusy(false);
    }
  };

  const handleAsk = async (qText?: string) => {
    const finalQ = (qText ?? question).trim();
    if (!finalQ) return;
    setQuestion(finalQ);
    setQaBusy(true);
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: finalQ }),
      });
      setQaReply(await res.json());
    } finally {
      setQaBusy(false);
    }
  };

  const handleAddShiftLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shiftNote.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/shift-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: shiftAuthor, area: shiftArea, note: shiftNote }),
      });
      const bundle: BootstrapPayload = await res.json();
      setShiftNote("");
      applyBundle(bundle, "Shift handover note ingested into semantic memory & copilot re-evaluated.");
    } finally {
      setBusy(false);
    }
  };

  const unitPackets = useMemo(() => {
    if (!data) return [];
    return data.ot.packets.filter((p) => p.unit_id === selectedUnit);
  }, [data, selectedUnit]);

  const sortedModelEntries = useMemo(() => {
    if (!data) return [];
    const entries = Object.entries(data.real_data_provenance.model_validation);
    entries.sort(([a], [b]) => {
      if (a === "fcao_arx60") return -1;
      if (b === "fcao_arx60") return 1;
      return 0;
    });
    return entries;
  }, [data]);

  if (!data || !draftActuators || !liveVer) {
    return (
      <div className="app-shell">
        <div className="sim-banner" role="region" aria-label="Simulation notice">
          <span className="sim-banner-badge">Historical Replay — Simulation Only</span>
          <span className="sim-banner-text">
            All kiln sensors are a 2024 historical archive paired with separate public grid &amp; site
            feeds. Approving setpoints updates only this replay simulation and never controls a
            physical plant.
          </span>
        </div>
        <div className="card mono">Loading 80,882 historical 1-min rotary kiln SCADA rows &amp; running rolling-origin Ridge CV models...</div>
      </div>
    );
  }

  const { state, recommendation, ot, market, real_data_provenance: prov, story } = data;
  const efue = prov.ruedersdorf_live.efue_cems;
  const mastr = prov.ruedersdorf_live.mastr;
  const guardrailStatus = formatGuardrailStatus(liveVer.overall_status);
  const structured = recommendation.structured_analysis;
  const proj1h = liveVer.impact.projected_1h;
  const faultyPackets = ot.packets.filter((p) => p.status !== "GOOD" || !p.in_normal_envelope);
  const criticalFaultPackets = ot.packets.filter((p) => p.status !== "GOOD");
  const guardrailDisclaimer = liveVer.guardrail_disclaimer || NON_SIL_DISCLAIMER;
  const sopInsufficient =
    Boolean(recommendation.sop_insufficient_evidence) ||
    Boolean(structured?.insufficient_evidence) ||
    recommendation.cited_sops.length === 0;
  const activeStepIdx = WORKFLOW_STEPS.findIndex((s) => s.id === workflowStep);
  const eligibleRowsDisplay = prov.kiln_eligible_active_rows ?? prov.kiln_clean_train_rows;
  const sampledRowsDisplay = prov.kiln_sampled_model_rows ?? prov.kiln_clean_train_rows;

  const renderOriginBadge = (badge: OriginBadgeType) => (
    <span className={ORIGIN_CLASS[badge]}>{ORIGIN_TEXT[badge]}</span>
  );

  const statusLabel =
    story.status_level === "locked"
      ? "Sensor fault — controls held"
      : story.status_level === "critical"
        ? "Action needed"
        : story.status_level === "warning"
          ? "Running well — watch cost"
          : "Normal";
  const statusClass =
    story.status_level === "healthy"
      ? "pill-emerald"
      : story.status_level === "warning"
        ? "pill-amber"
        : "pill-red";

  const changes = recommendation.setpoint_table
    .map((row) => ({ row, val: draftActuators[row.semantic_id] }))
    .filter(({ row, val }) => Math.abs(val - row.current) > 0.05);

  const fcaoNow = state.free_lime_pct;
  const fcaoNext = liveVer.impact.projected_1h.free_lime_pct;
  const draftNow = state.kiln_hood_draft_pa;
  const draftNext = liveVer.impact.projected_1h.kiln_hood_draft_pa;

  const tabs: Array<{ id: TabId; label: string; isLive?: boolean }> = [
    { id: "control", label: "Cement Plant" },
    { id: "live", label: "Live Plants", isLive: true },
    { id: "workbench", label: "Sensors" },
    { id: "multivertical", label: "Other Factories" },
    { id: "provenance", label: "Data Sources" },
  ];

  const hasTickerValues =
    liveTicker !== null &&
    (liveTicker.uk_hz !== null ||
      liveTicker.dk_plants_mw !== null ||
      liveTicker.de_price_eur_mwh !== null);

  return (
    <div className="app-shell">
      <div className="sim-banner" role="region" aria-label="Simulation notice">
        <span className="sim-banner-badge">Historical Replay — Simulation Only</span>
        <span className="sim-banner-text">
          All kiln sensors are a 2024 historical archive paired with separate public grid &amp; site
          feeds. Approving setpoints updates only this replay simulation and never controls a
          physical plant.
        </span>
      </div>

      {/* Header: name, one-line purpose, simple navigation */}
      <header className="topbar topbar-clean">
        <div className="brand-group">
          <div className="brand-mark">KP</div>
          <div>
            <div className="brand-title-clean">KilnPilot</div>
            <div className="brand-sub-clean">
              Industrial AI copilot for historical cement kiln diagnostics &amp; live European grid feeds
            </div>
          </div>
        </div>
        <nav className="nav-tabs" aria-label="Sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`nav-tab ${activeTab === t.id ? "active" : ""}`}
              onClick={() => setActiveTab(t.id)}
            >
              {t.isLive && <span className="live-dot" aria-hidden="true" />}
              {t.label}
            </button>
          ))}
          <a className="nav-tab nav-link" href="https://github.com/martinmeyer489/kilnpilot" target="_blank" rel="noreferrer">
            GitHub ↗
          </a>
        </nav>
      </header>

      <button type="button" className="live-strip" onClick={() => setActiveTab("live")}>
        <span className="live-strip-title">
          <span className="live-dot" aria-hidden="true" />
          LIVE EUROPEAN GRIDS RIGHT NOW
        </span>
        {hasTickerValues && liveTicker ? (
          <span className="live-strip-metrics">
            <span className="live-strip-item">
              UK Grid <strong>{liveTicker.uk_hz !== null ? `${liveTicker.uk_hz.toFixed(2)} Hz` : "— Hz"}</strong>
            </span>
            <span className="live-strip-sep" aria-hidden="true">·</span>
            <span className="live-strip-item">
              Denmark Plants{" "}
              <strong>
                {liveTicker.dk_plants_mw !== null ? `${liveTicker.dk_plants_mw.toFixed(0)} MW` : "— MW"}
                {liveTicker.dk_co2_g_kwh !== null ? ` (${liveTicker.dk_co2_g_kwh.toFixed(0)} gCO₂/kWh)` : ""}
              </strong>
            </span>
            <span className="live-strip-sep" aria-hidden="true">·</span>
            <span className="live-strip-item">
              Germany Power{" "}
              <strong>
                {liveTicker.de_price_eur_mwh !== null ? `${liveTicker.de_price_eur_mwh.toFixed(0)} €/MWh` : "— €/MWh"}
              </strong>
            </span>
          </span>
        ) : (
          <span className="live-strip-loading">Fetching live European grid &amp; plant telemetry...</span>
        )}
        <span className="live-strip-cta">Open live plant feed →</span>
      </button>

      {banner && (
        <div className="toast-banner">
          <span>{banner}</span>
          <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => setBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      {activeTab === "control" && (
        <>
          {/* How it works in 3 steps + Featured Incident Walkthrough */}
          <div className="how-steps-bar">
            <ol className="how-steps" aria-label="How it works">
              <li>
                <span className="how-num">1</span>
                <span>
                  <strong>Pick a recorded kiln moment</strong>
                </span>
              </li>
              <li>
                <span className="how-num">2</span>
                <span>
                  <strong>Inspect evidence, SOPs &amp; trade-offs</strong>
                </span>
              </li>
              <li>
                <span className="how-num">3</span>
                <span>
                  <strong>7 software guardrails check replay first</strong>
                </span>
              </li>
            </ol>
            <button
              type="button"
              className="btn featured-walkthrough-btn"
              disabled={busy}
              onClick={() => void handleScenario("real_frozen_sensor_2905", "detect")}
            >
              Walk through Featured Incident (Frozen Thermocouple #2,905) →
            </button>
          </div>

          {/* Scenario picker */}
          <section className="scenario-bar scenario-bar-clean" aria-label="Historical recorded moments">
            {data.scenarios.map((sc, i) => {
              const plain = story.scenario_plain_labels?.[sc.id];
              const isActive = state.scenario_id === sc.id;
              const title = (plain?.short_title || sc.title).replace(/^\d+\.\s*/, "");
              return (
                <button
                  key={sc.id}
                  className={`scenario-btn ${isActive ? "active" : ""}`}
                  onClick={() => handleScenario(sc.id)}
                  disabled={busy}
                >
                  <div className="scenario-name">
                    <span className="scenario-idx">{i + 1}</span>
                    {title}
                  </div>
                  {plain && <div className="scenario-sub">{plain.plain_sub}</div>}
                </button>
              );
            })}
          </section>

          <div className="hero-split">
            {/* Left: 3D model */}
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">The plant</h2>
                  <div className="card-subtitle">
                    Drag to rotate · click a part to see its sensors · recorded {state.scada_timestamp}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className={`btn ${isPlaying ? "btn-playing" : ""}`}
                    style={{ padding: "4px 10px", fontSize: 11 }}
                    onClick={() => setIsPlaying((v) => !v)}
                    aria-pressed={isPlaying}
                  >
                    {isPlaying ? "⏸ Pause" : "▶ Live replay"}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: "4px 9px", fontSize: 11 }}
                    onClick={() => setShow2DFallback((v) => !v)}
                  >
                    {show2DFallback ? "3D view" : "2D view"}
                  </button>
                </div>
              </div>
              {show2DFallback ? (
                <SynopticFlow state={state} proposed={draftActuators} otPackets={ot.packets} />
              ) : (
                <Kiln3DScene
                  state={state}
                  proposed={draftActuators}
                  otPackets={ot.packets}
                  interlockBlocked={!liveVer.approved_to_stage}
                  selectedUnit={selectedUnit}
                  onSelectUnit={(uid) => setSelectedUnit(uid)}
                />
              )}
              <div className="unit-caption">
                <strong>{(UNIT_FRIENDLY_NAMES[selectedUnit] || selectedUnit).replace(/^\d+\.\s*/, "")}</strong>
                <span>
                  {unitPackets
                    .slice(0, 3)
                    .map((p) => `${p.label}: ${p.value} ${p.eng_unit}${p.status !== "GOOD" ? " ⚠" : ""}`)
                    .join("  ·  ")}
                </span>
              </div>
            </div>

            {/* Right: 5-step guided incident diagnosis, suggestion & replay guardrails */}
            <div className="card decision-card">
              <div className="decision-top-badges">
                <span className={`pill ${statusClass}`}>{statusLabel}</span>
                <span className={`pill ${guardrailStatus.pillClass}`}>{guardrailStatus.label}</span>
              </div>
              <h1 className="decision-headline">{story.headline_simple}</h1>

              <div className="workflow-pills" role="tablist" aria-label="Guided incident workflow">
                {WORKFLOW_STEPS.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    role="tab"
                    aria-selected={workflowStep === st.id}
                    className={`workflow-pill ${workflowStep === st.id ? "active" : ""}`}
                    onClick={() => setWorkflowStep(st.id)}
                  >
                    {st.label}
                  </button>
                ))}
              </div>

              {workflowStep === "overview" && (
                <div className="workflow-panel">
                  <div className="decision-block">
                    <div className="decision-label">What is happening</div>
                    <p>{story.what_is_happening}</p>
                  </div>
                  <div className="decision-block">
                    <div className="decision-label">Why it matters</div>
                    <p>{story.why_it_matters}</p>
                  </div>

                  <div className="decision-block suggestion">
                    <div className="decision-label">AI replay suggestion</div>
                    {changes.length > 0 ? (
                      <ul className="change-list">
                        {changes.map(({ row, val }) => (
                          <li key={row.semantic_id}>
                            <span>{ACTUATOR_PLAIN_LABELS[row.semantic_id] || row.label}</span>
                            <span className="mono">
                              {row.current.toFixed(1)} → <strong>{val.toFixed(1)}</strong> {row.eng_unit}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="muted-line">
                        {story.status_level === "locked"
                          ? "Hold all replay settings unchanged until the faulty sensor is inspected."
                          : "No change needed — current replay settings are within target envelopes."}
                      </p>
                    )}
                    <div className="forecast-row">
                      <div>
                        <div className="forecast-label">Quality in 1 h (Free lime · Target ≤ 1.85 %)</div>
                        <div className="mono forecast-val">
                          {fcaoNow === 0 ? "no reading" : fcaoNow.toFixed(2)} →{" "}
                          <span style={{ color: fcaoNext <= 1.85 ? "#34d399" : "#f87171" }}>
                            {fcaoNext.toFixed(2)} %
                          </span>
                          {proj1h.free_lime_pi80 !== undefined && (
                            <span className="pi80-chip">±{proj1h.free_lime_pi80.toFixed(2)}% (PI80)</span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="forecast-label">Suction in 1 h (Draft · Target ≤ −180 Pa)</div>
                        <div className="mono forecast-val">
                          {draftNow.toFixed(0)} →{" "}
                          <span style={{ color: draftNext <= -180 ? "#34d399" : "#f87171" }}>
                            {draftNext.toFixed(0)} Pa
                          </span>
                          {proj1h.kiln_hood_draft_pi80 !== undefined && (
                            <span className="pi80-chip">±{proj1h.kiln_hood_draft_pi80.toFixed(0)} Pa</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="safety-summary">
                    <div
                      className="safety-dots"
                      aria-label={`${liveVer.passed_count} of ${liveVer.total_rules} software guardrails passed`}
                    >
                      {liveVer.rules.map((r) => (
                        <span
                          key={r.rule_id}
                          title={`${r.title}: ${r.status}`}
                          className={`safety-dot ${r.status === "PASS" ? "ok" : r.status === "WARN" ? "warn" : "bad"}`}
                        />
                      ))}
                    </div>
                    <span>
                      {(() => {
                        const ok = liveVer.rules.filter((r) => r.status === "PASS").length;
                        const warn = liveVer.rules.filter((r) => r.status === "WARN").length;
                        const bad = liveVer.rules.length - ok - warn;
                        if (warn === 0 && bad === 0 && liveVer.approved_to_stage) {
                          return (
                            <>
                              <strong>{ok} of {liveVer.rules.length}</strong> software guardrails passed (replay)
                            </>
                          );
                        }
                        return (
                          <>
                            <strong>{ok} of {liveVer.rules.length}</strong> passed
                            {warn > 0 && `, ${warn} warning${warn > 1 ? "s" : ""}`}
                            {bad > 0 && `, ${bad} blocked`}
                            {!liveVer.approved_to_stage && " — replay change blocked"}
                          </>
                        );
                      })()}
                    </span>
                  </div>
                </div>
              )}

              {workflowStep === "detect" && (
                <div className="workflow-panel">
                  <div className="workflow-subbox">
                    <div className="decision-label">Step 1 · Anomaly &amp; Telemetry Detection</div>
                    <p style={{ margin: 0, fontSize: 13, color: "#e2e8f0", lineHeight: 1.5 }}>
                      {structured?.diagnosis || recommendation.diagnosis}
                    </p>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                      <span className="pill pill-cyan">
                        {ot.summary.good_tags}/{ot.summary.total_tags} Good
                      </span>
                      <span className={`pill ${ot.summary.frozen_count > 0 ? "pill-red" : "pill-emerald"}`}>
                        {ot.summary.frozen_count} Frozen
                      </span>
                      <span className={`pill ${ot.summary.dropout_count > 0 ? "pill-red" : "pill-emerald"}`}>
                        {ot.summary.dropout_count} Dropout
                      </span>
                      <span className={`pill ${ot.summary.excursion_count > 0 ? "pill-amber" : "pill-emerald"}`}>
                        {ot.summary.excursion_count} Excursion
                      </span>
                    </div>
                  </div>

                  <div className="workflow-subbox">
                    <div className="decision-label">Flagged Tags &amp; Envelope Alerts</div>
                    {faultyPackets.length > 0 ? (
                      <div style={{ display: "grid", gap: 6 }}>
                        {faultyPackets.map((pkt) => (
                          <div
                            key={pkt.semantic_id}
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                              flexWrap: "wrap",
                              padding: "6px 8px",
                              background: "#060a11",
                              border: "1px solid var(--border)",
                              borderRadius: 6,
                              fontSize: 12,
                            }}
                          >
                            <div>
                              <strong style={{ color: "#e2e8f0" }}>{pkt.label}</strong>{" "}
                              <span className="mono" style={{ fontSize: 10.5, color: "#64748b" }}>
                                ({pkt.ot_tag})
                              </span>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span className="mono" style={{ fontSize: 11.5, color: "#cbd5e1" }}>
                                {pkt.value} {pkt.eng_unit}
                              </span>
                              <span className={`pill ${pkt.status !== "GOOD" ? "pill-red" : "pill-amber"}`}>
                                {pkt.status !== "GOOD" ? pkt.status : "OUT OF ENVELOPE"}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="muted-line" style={{ margin: 0, fontSize: 12.2 }}>
                        All 20 historical PLC/AutoLab sensors are GOOD and within nominal ranges.
                      </p>
                    )}
                  </div>

                  {structured?.recommended_next_steps && structured.recommended_next_steps.length > 0 && (
                    <div className="workflow-subbox">
                      <div className="decision-label">Recommended Next Steps</div>
                      <ul className="workflow-bullets">
                        {structured.recommended_next_steps.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {recommendation.read_only_tools_available &&
                    recommendation.read_only_tools_available.length > 0 && (
                      <div style={{ display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}>
                        <span className="mono" style={{ fontSize: 10.5, color: "var(--muted)" }}>
                          Read-only tools:
                        </span>
                        {recommendation.read_only_tools_available.map((tool) => (
                          <span key={tool} className="pill pill-cyan" style={{ fontSize: 10 }}>
                            {tool}
                          </span>
                        ))}
                      </div>
                    )}
                </div>
              )}

              {workflowStep === "evidence" && (
                <div className="workflow-panel">
                  <div className="workflow-subbox">
                    <div className="decision-label">Step 2 · Historical CSV Evidence &amp; Soft Sensors</div>
                    <div className="mono" style={{ fontSize: 11.5, color: "#7dd3fc" }}>
                      CSV Row #{state.scada_row_idx.toLocaleString()} · {state.scada_timestamp} ·{" "}
                      {state.scenario_id}
                    </div>
                    {criticalFaultPackets.length > 0 ? (
                      <div style={{ display: "grid", gap: 6, marginTop: 4 }}>
                        {criticalFaultPackets.map((pkt) => (
                          <div
                            key={pkt.semantic_id}
                            style={{
                              padding: "7px 9px",
                              background: "#060a11",
                              border: "1px solid rgba(239, 68, 68, 0.42)",
                              borderRadius: 6,
                              fontSize: 11.8,
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                              <strong>
                                {pkt.label} ({pkt.ot_tag})
                              </strong>
                              <span className="mono" style={{ color: "#fca5a5" }}>
                                {pkt.status} · σ₈ = {pkt.sigma_8.toFixed(3)} · {pkt.opc_quality}
                              </span>
                            </div>
                            <div style={{ color: "#cbd5e1", marginTop: 3 }}>{pkt.diagnostic}</div>
                            {pkt.soft_sensor_value !== null && (
                              <div className="mono" style={{ color: "#fbbf24", marginTop: 3, fontSize: 11.2 }}>
                                Soft-sensor reconstruction: {pkt.soft_sensor_value} {pkt.eng_unit}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div style={{ fontSize: 12.2, color: "#cbd5e1" }}>
                        Zero frozen thermocouples or 0.00 Modbus dropouts at Row #
                        {state.scada_row_idx.toLocaleString()}.
                      </div>
                    )}
                    <div className="mono" style={{ fontSize: 11.2, color: "#94a3b8", marginTop: 2 }}>
                      Soft-sensor baselines: Sec. Air {ot.summary.soft_sensors.secondary_air_temp_c} °C ·
                      Unit Power {ot.summary.soft_sensors.kiln_unit_power_kwh_t} kWh/t · Coal Rate{" "}
                      {ot.summary.soft_sensors.std_coal_kgce_t} kgce/t
                    </div>
                  </div>

                  <div className="workflow-subbox">
                    <div className="decision-label">Structured Evidence</div>
                    <ul className="workflow-bullets">
                      {(structured?.evidence && structured.evidence.length > 0
                        ? structured.evidence
                        : [recommendation.deterministic_rationale]
                      ).map((ev, i) => (
                        <li key={i}>{ev}</li>
                      ))}
                    </ul>
                  </div>

                  {structured?.possible_causes && structured.possible_causes.length > 0 && (
                    <div className="workflow-subbox">
                      <div className="decision-label">Possible Root Causes</div>
                      <ul className="workflow-bullets">
                        {structured.possible_causes.map((cause, i) => (
                          <li key={i}>{cause}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {workflowStep === "sops" && (
                <div className="workflow-panel">
                  <div className="decision-label">Step 3 · BM25 SOP Passage Retrieval &amp; Citations</div>
                  {sopInsufficient && (
                    <div className="insufficient-evidence-alert" role="alert">
                      <strong>Insufficient Evidence:</strong> SOP retrieval returned low confidence
                      or incomplete passage coverage for this operating state. Human engineering review
                      is required before changing setpoints.
                    </div>
                  )}

                  {recommendation.cited_sops.length > 0 ? (
                    <div style={{ display: "grid", gap: 8 }}>
                      {recommendation.cited_sops.map((sop, idx) => (
                        <div key={`${sop.sop_id}-${sop.section_id ?? idx}`} className="sop-card">
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 6,
                              flexWrap: "wrap",
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <span className="pill pill-cyan">{sop.sop_id}</span>
                              <strong style={{ fontSize: 12.5, color: "#e2e8f0" }}>{sop.title}</strong>
                            </div>
                            <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                              {sop.confidence !== undefined && (
                                <span
                                  className={`pill ${
                                    (sop.confidence <= 1 ? sop.confidence * 100 : sop.confidence) >= 60
                                      ? "pill-emerald"
                                      : "pill-amber"
                                  }`}
                                >
                                  Conf. {formatConfidencePct(sop.confidence)}
                                </span>
                              )}
                              {sop.bm25_score !== undefined && (
                                <span className="mono" style={{ fontSize: 10.5, color: "var(--muted)" }}>
                                  BM25 {sop.bm25_score.toFixed(2)}
                                </span>
                              )}
                            </div>
                          </div>

                          {(sop.section_id || sop.heading || sop.source_doc) && (
                            <div className="mono" style={{ fontSize: 10.8, color: "#7dd3fc" }}>
                              {[sop.source_doc, sop.section_id, sop.heading].filter(Boolean).join(" · ")}
                            </div>
                          )}

                          {sop.passage_excerpt && (
                            <p className="sop-excerpt">“{sop.passage_excerpt}”</p>
                          )}

                          <div style={{ fontSize: 11.8, color: "#94a3b8" }}>
                            <strong style={{ color: "#cbd5e1" }}>Constraint:</strong> {sop.safety_constraint}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="workflow-subbox" style={{ fontSize: 12.2, color: "#cbd5e1" }}>
                      No matching SOP passages cleared the retrieval threshold.
                    </div>
                  )}
                </div>
              )}

              {workflowStep === "tradeoffs" && (
                <div className="workflow-panel">
                  <div className="workflow-subbox">
                    <div className="decision-label">Step 4 · 4-Tier Lexicographic Candidate Trade-Offs</div>
                    <div style={{ fontSize: 11.8, color: "#cbd5e1", lineHeight: 1.45 }}>
                      {recommendation.optimization_method ||
                        "4-Tier Lexicographic Ranking: Tier 1 Hard Feasibility → Tier 2 Constraint Margin → Tier 3 Cost/CO₂ Delta → Tier 4 Minimum Intervention %."}
                    </div>
                  </div>

                  {recommendation.candidate_tradeoffs && recommendation.candidate_tradeoffs.length > 0 ? (
                    <div className="tradeoff-cards">
                      {recommendation.candidate_tradeoffs.map((cand) => (
                        <div
                          key={cand.strategy_id}
                          className={`tradeoff-card ${
                            cand.selected ? "selected" : !cand.tier1_feasible ? "blocked" : ""
                          }`}
                        >
                          <div className="tradeoff-card-head">
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <strong style={{ fontSize: 12.6, color: "#e2e8f0" }}>{cand.label}</strong>
                              {cand.selected && (
                                <span className="pill pill-emerald" style={{ fontSize: 9.5 }}>
                                  SELECTED
                                </span>
                              )}
                            </div>
                            <span
                              className={`pill ${cand.tier1_feasible ? "pill-emerald" : "pill-red"}`}
                            >
                              {cand.guardrails_passed}/{cand.total_rules}{" "}
                              {cand.tier1_feasible ? "OK" : "BLOCKED"}
                            </span>
                          </div>

                          <div className="tradeoff-card-metrics">
                            <div>
                              <div className="tradeoff-m-label">1h Quality</div>
                              <div className="mono tradeoff-m-val">{cand.projected_1h_fcao.toFixed(2)}% f-CaO</div>
                            </div>
                            <div>
                              <div className="tradeoff-m-label">1h Suction</div>
                              <div className="mono tradeoff-m-val">{cand.projected_1h_draft.toFixed(0)} Pa</div>
                            </div>
                            <div>
                              <div className="tradeoff-m-label">Cost / CO₂ Δ</div>
                              <div className="mono tradeoff-m-val">
                                {cand.tier3_cost_delta_eur_h >= 0 ? "+" : ""}
                                {cand.tier3_cost_delta_eur_h.toFixed(1)} €/h
                                <span style={{ color: "var(--muted)", fontWeight: 400, marginLeft: 4 }}>
                                  ({cand.tier3_co2_delta_kg_h >= 0 ? "+" : ""}
                                  {cand.tier3_co2_delta_kg_h.toFixed(0)} kg)
                                </span>
                              </div>
                            </div>
                            <div>
                              <div className="tradeoff-m-label">Intervention</div>
                              <div className="mono tradeoff-m-val">{cand.tier4_intervention_pct.toFixed(1)}%</div>
                            </div>
                          </div>

                          <div className="tradeoff-why">{cand.why_ranked}</div>
                          {cand.blocked_reasons.length > 0 && (
                            <div className="tradeoff-blocked-reason">{cand.blocked_reasons[0]}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="workflow-subbox" style={{ fontSize: 12.2, color: "#cbd5e1" }}>
                      Evaluated {recommendation.candidates_evaluated} replay candidates under the
                      7-rule software guardrail suite.
                    </div>
                  )}
                </div>
              )}

              {workflowStep === "guardrails" && (
                <div className="workflow-panel">
                  <div className="disclaimer-box" role="note">
                    <strong>Non-SIL Notice:</strong> {guardrailDisclaimer}
                  </div>

                  <div className="workflow-subbox">
                    <div className="decision-label">1h Forecast Uncertainty (±80% Conformal PI)</div>
                    <div className="forecast-row" style={{ marginTop: 2, paddingTop: 0, borderTop: "none" }}>
                      <div>
                        <div className="forecast-label">Free Lime 1h</div>
                        <div className="mono forecast-val" style={{ fontSize: 13.5 }}>
                          {proj1h.free_lime_pct.toFixed(2)}%
                          {proj1h.free_lime_pi80 !== undefined && (
                            <span className="pi80-chip">±{proj1h.free_lime_pi80.toFixed(2)}%</span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="forecast-label">Kiln Inlet / Draft 1h</div>
                        <div className="mono forecast-val" style={{ fontSize: 13.5 }}>
                          {proj1h.kiln_inlet_temp_c.toFixed(1)} °C
                          {proj1h.kiln_inlet_pi80 !== undefined && (
                            <span className="pi80-chip">±{proj1h.kiln_inlet_pi80.toFixed(1)}°</span>
                          )}
                          {" · "}
                          {proj1h.kiln_hood_draft_pa.toFixed(0)} Pa
                          {proj1h.kiln_hood_draft_pi80 !== undefined && (
                            <span className="pi80-chip">±{proj1h.kiln_hood_draft_pi80.toFixed(0)}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {structured?.uncertainties && structured.uncertainties.length > 0 && (
                    <div className="workflow-subbox">
                      <div className="decision-label">Model &amp; Measurement Uncertainties</div>
                      <ul className="workflow-bullets">
                        {structured.uncertainties.map((u, i) => (
                          <li key={i}>{u}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="interlock-list">
                    {liveVer.rules.map((r) => (
                      <div
                        key={r.rule_id}
                        className={`interlock-row ${r.status === "BLOCKED" ? "blocked" : r.status === "WARN" ? "warn" : ""}`}
                      >
                        <span
                          className={`pill ${r.status === "PASS" ? "pill-emerald" : r.status === "WARN" ? "pill-amber" : "pill-red"}`}
                        >
                          {r.status}
                        </span>
                        <div>
                          <div style={{ fontWeight: 600 }}>{r.title}</div>
                          <div className="mono" style={{ fontSize: 10.5, color: "#94a3b8" }}>
                            {r.measured_or_projected}
                          </div>
                        </div>
                        <span className="mono" style={{ fontSize: 10, color: "#64748b" }}>
                          {r.rule_id}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {workflowStep !== "overview" && (
                <div className="workflow-step-nav">
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: "5px 10px", fontSize: 11.5 }}
                    onClick={() =>
                      setWorkflowStep(WORKFLOW_STEPS[Math.max(0, activeStepIdx - 1)].id)
                    }
                  >
                    ← {WORKFLOW_STEPS[Math.max(0, activeStepIdx - 1)].label}
                  </button>
                  {activeStepIdx < WORKFLOW_STEPS.length - 1 ? (
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: "5px 10px", fontSize: 11.5, borderColor: "rgba(56, 189, 248, 0.45)", color: "#bae6fd" }}
                      onClick={() => setWorkflowStep(WORKFLOW_STEPS[activeStepIdx + 1].id)}
                    >
                      Next: {WORKFLOW_STEPS[activeStepIdx + 1].label} →
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: "5px 10px", fontSize: 11.5 }}
                      onClick={() => setWorkflowStep("overview")}
                    >
                      Back to Overview
                    </button>
                  )}
                </div>
              )}

              <div className="decision-actions">
                <button
                  className="btn btn-approve"
                  disabled={busy || !liveVer.approved_to_stage}
                  onClick={handleApprove}
                >
                  {!liveVer.approved_to_stage
                    ? "Blocked by Replay Guardrails"
                    : changes.length === 0
                      ? "Confirm Safe Hold in Replay"
                      : "Approve & Apply to Replay"}
                </button>
                <button className="btn btn-reject" disabled={busy} onClick={handleReject}>
                  Reject
                </button>
              </div>
            </div>
          </div>

          {/* 4 key numbers */}
          <section className="kpi-ribbon kpi-ribbon-clean" aria-label="Key numbers">
            <div className={`kpi-card ${fcaoNow > 1.85 ? "kpi-alert" : ""}`}>
              <div className="kpi-label">Cement quality</div>
              <div className="kpi-val">{fcaoNow === 0 ? "no reading" : `${fcaoNow.toFixed(2)} %`}</div>
              <div className="kpi-foot">Free lime · safe below 1.85 %</div>
            </div>
            <div className={`kpi-card ${draftNow > -180 ? "kpi-alert" : ""}`}>
              <div className="kpi-label">Furnace suction</div>
              <div className="kpi-val">{draftNow.toFixed(0)} Pa</div>
              <div className="kpi-foot">More negative = safer · plant sensor</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Material &amp; fuel</div>
              <div className="kpi-val">{state.actuators.kiln_feed_tph.toFixed(0)} t/h</div>
              <div className="kpi-foot">Coal fuel: {state.actuators.calciner_coal_tph.toFixed(1)} t/h</div>
            </div>
            <div className={`kpi-card ${state.epex_price_eur_mwh >= 150 ? "kpi-warn" : ""}`}>
              <div className="kpi-label">German power price · live</div>
              <div className="kpi-val">{state.epex_price_eur_mwh.toFixed(0)} €/MWh</div>
              <div className="kpi-foot">Plant draws {state.net_grid_power_mw.toFixed(1)} MW from the grid</div>
            </div>
          </section>

          <p className="data-note">
            Kiln numbers come from a historical 2024 archive (80,882 one-minute readings, 20 sensors) paired with
            separate public power prices, weather, and asset registers.{" "}
            <button type="button" className="link-btn" onClick={() => setActiveTab("provenance")}>
              See all data sources →
            </button>
          </p>

          {/* Everything technical, folded away */}
          <button type="button" className="details-toggle" onClick={() => setShowDetails((v) => !v)} aria-expanded={showDetails}>
            {showDetails ? "▾ Hide engineering details" : "▸ Show engineering details"}
            <span>sliders, all 7 software guardrails, charts, AI trace, Q&amp;A</span>
          </button>

          {showDetails && (
            <div className="details-body">
              <div className="control-grid">
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Try your own replay settings</h2>
                      <div className="card-subtitle">Move a slider — the 3D replay model and software guardrails update immediately.</div>
                    </div>
                    {isCustomWhatIf && (
                      <button className="btn" style={{ padding: "3px 8px", fontSize: 11 }} onClick={handleResetToAi}>
                        Reset to AI
                      </button>
                    )}
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table className="sp-table">
                      <thead>
                        <tr>
                          <th>Setting</th>
                          <th>Now</th>
                          <th>New</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {recommendation.setpoint_table.map((row) => {
                          const val = draftActuators[row.semantic_id];
                          const delta = val - row.current;
                          return (
                            <tr key={row.semantic_id}>
                              <td>
                                <div style={{ fontSize: 12, fontWeight: 600, color: "#e2e8f0" }}>{row.label}</div>
                                <div className="mono" style={{ fontSize: 10.2, color: "#64748b" }}>
                                  {row.ot_tag}
                                </div>
                              </td>
                              <td className="mono">
                                {row.current.toFixed(1)} {row.eng_unit}
                              </td>
                              <td className="mono" style={{ fontWeight: 700, color: Math.abs(delta) > 0.05 ? "#38bdf8" : "#94a3b8" }}>
                                {val.toFixed(1)} {row.eng_unit}
                              </td>
                              <td>
                                <input
                                  type="range"
                                  className="sp-slider"
                                  aria-label={`What-if ${row.label}`}
                                  min={row.hard_min}
                                  max={row.hard_max}
                                  step={row.semantic_id === "calciner_coal_tph" ? 0.1 : 0.5}
                                  value={val}
                                  onChange={(e) => handleSliderChange(row.semantic_id, parseFloat(e.target.value))}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="replay-row">
                    <span className="mono">
                      Log row #{state.scada_row_idx.toLocaleString()} · {state.scada_timestamp}
                    </span>
                    <button className="btn" onClick={() => handleReplay(1)} disabled={busy}>
                      +1 min
                    </button>
                    <button className="btn" onClick={() => handleReplay(15)} disabled={busy}>
                      +15 min
                    </button>
                  </div>
                </div>

                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">The 7 Software Guardrails</h2>
                      <div className="card-subtitle">
                        {guardrailDisclaimer}
                      </div>
                    </div>
                    <span className={`pill ${guardrailStatus.pillClass}`}>{guardrailStatus.label}</span>
                  </div>
                  <div className="interlock-list">
                    {liveVer.rules.map((r) => (
                      <div key={r.rule_id} className={`interlock-row ${r.status === "BLOCKED" ? "blocked" : r.status === "WARN" ? "warn" : ""}`}>
                        <span className={`pill ${r.status === "PASS" ? "pill-emerald" : r.status === "WARN" ? "pill-amber" : "pill-red"}`}>
                          {r.status}
                        </span>
                        <div>
                          <div style={{ fontWeight: 600 }}>{r.title}</div>
                          <div className="mono" style={{ fontSize: 10.8, color: "#94a3b8" }}>
                            {r.measured_or_projected}
                          </div>
                        </div>
                        <span className="mono" style={{ fontSize: 10.2, color: "#64748b" }}>
                          {r.rule_id}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="control-grid">
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">History and forecast</h2>
                      <div className="card-subtitle">Last 60 min of recorded suction · 4 h forecast of free lime · live power price</div>
                    </div>
                  </div>
                  <div className="charts-row">
                    <div className="chart-box">
                      <div className="chart-label">Kiln suction, last 60 min (recorded)</div>
                      <RealHistorianChart history={data.real_history_60m} />
                    </div>
                    <div className="chart-box">
                      <div className="chart-label">Free lime, next 4 h (model forecast)</div>
                      <TrajectoryChart trajectory={liveVer.trajectory_4h} />
                    </div>
                  </div>
                  <div className="chart-box" style={{ marginTop: 10 }}>
                    <div className="chart-label">German day-ahead power price (live)</div>
                    <EpexMarketChart slots={market.slots} cursorIdx={market.cursor_idx} activePrice={state.epex_price_eur_mwh} />
                  </div>
                </div>

                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">How the AI reached its suggestion</h2>
                      <div className="card-subtitle">{recommendation.diagnosis}</div>
                    </div>
                  </div>
                  <div className="trace-list">
                    {recommendation.tool_trace.map((t) => (
                      <div key={t.step} className="trace-item">
                        <span className={`pill ${t.status === "OK" ? "pill-emerald" : t.status === "WARN" ? "pill-amber" : "pill-red"}`}>
                          {t.step}
                        </span>
                        <div>
                          <strong style={{ color: "#7dd3fc" }}>{t.tool}:</strong> <span style={{ color: "#cbd5e1" }}>{t.output}</span>
                        </div>
                      </div>
                    ))}
                  </div>

                  <h2 className="card-title" style={{ marginTop: 16 }}>
                    Ask a question
                  </h2>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "6px 0 8px" }}>
                    {["Which data sources are live?", "Is any sensor faulty right now?", "Why this suggestion?"].map((q) => (
                      <button key={q} className="btn" style={{ fontSize: 11.3, padding: "5px 9px" }} onClick={() => handleAsk(q)} disabled={qaBusy}>
                        {q}
                      </button>
                    ))}
                  </div>
                  <div className="input-row">
                    <input
                      className="text-input"
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      placeholder="Ask about the plant or the data…"
                      onKeyDown={(e) => e.key === "Enter" && handleAsk()}
                    />
                    <button className="btn" onClick={() => handleAsk()} disabled={qaBusy}>
                      {qaBusy ? "Thinking…" : "Ask"}
                    </button>
                  </div>
                  {qaReply && (
                    <div className="qa-reply">
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 6 }}>
                        <span className="pill pill-cyan">{qaReply.mode}</span>
                        {(qaReply.insufficient_evidence || qaReply.structured_answer?.insufficient_evidence) && (
                          <span className="pill pill-amber">Insufficient Evidence</span>
                        )}
                        {qaReply.cited_sops.map((sid) => (
                          <span key={sid} className="pill pill-emerald">
                            {sid}
                          </span>
                        ))}
                      </div>
                      <div>{qaReply.answer}</div>
                      {qaReply.structured_answer?.uncertainties &&
                        qaReply.structured_answer.uncertainties.length > 0 && (
                          <ul className="workflow-bullets" style={{ marginTop: 6 }}>
                            {qaReply.structured_answer.uncertainties.map((u, idx) => (
                              <li key={idx}>{u}</li>
                            ))}
                          </ul>
                        )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* TAB 2: LIVE EUROPEAN GRIDS & PLANTS */}
      {activeTab === "live" && <LiveTelemetryPanel onTickerUpdate={setLiveTicker} />}

      {/* TAB 3: 20 PLANT SENSORS & FORECAST ACCURACY */}
      {activeTab === "workbench" && (
        <div className="control-grid">
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">20 Plant Sensors</h2>
                <div className="card-subtitle">
                  1-minute readings recorded at {state.scada_timestamp}.
                </div>
              </div>
              <span className={`pill ${ot.summary.fault_count > 0 ? "pill-red" : "pill-emerald"}`}>
                {ot.summary.good_tags}/20 SENSORS OK
              </span>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Sensor</th>
                    <th>Normal range</th>
                    <th>Reading</th>
                    <th>Last 12 min</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {ot.packets.map((pkt) => {
                    const statusText =
                      pkt.status === "FROZEN"
                        ? "Frozen"
                        : pkt.status === "DROPOUT"
                          ? "Dropped out"
                          : pkt.in_normal_envelope
                            ? "OK"
                            : "Watch";
                    const pillCls =
                      pkt.status === "GOOD"
                        ? pkt.in_normal_envelope
                          ? "pill-emerald"
                          : "pill-amber"
                        : "pill-red";
                    return (
                      <tr key={pkt.semantic_id}>
                        <td>
                          <div style={{ fontWeight: 600, color: "#e2e8f0" }}>{pkt.label}</div>
                          <div className="mono" style={{ fontSize: 10.5, color: "#64748b" }}>
                            {pkt.ot_tag}
                          </div>
                        </td>
                        <td>
                          <div className="mono" style={{ fontSize: 11.5, color: "#cbd5e1" }}>
                            [{pkt.normal_min}, {pkt.normal_max}] {pkt.eng_unit}
                          </div>
                          <div style={{ fontSize: 11, color: "#8b9bb4" }}>
                            {(UNIT_FRIENDLY_NAMES[pkt.unit_id] || pkt.unit_id).replace(/^\d+\.\s*/, "")}
                          </div>
                        </td>
                        <td className="mono" style={{ fontWeight: 700 }}>
                          {pkt.value} {pkt.eng_unit}
                          {pkt.soft_sensor_value !== null && (
                            <div style={{ color: "#fbbf24", fontSize: 10.5 }}>
                              Backup estimate: {pkt.soft_sensor_value} {pkt.eng_unit}
                            </div>
                          )}
                        </td>
                        <td>
                          <MiniSparkline samples={pkt.samples} status={pkt.status} />
                        </td>
                        <td>
                          <span className={`pill ${pillCls}`}>{statusText}</span>
                          <div className="mono" style={{ fontSize: 10.5, color: "#8b9bb4", marginTop: 3 }}>
                            {pkt.is_sampled_hold ? "Hourly lab reading" : `8-min Δσ ${pkt.sigma_8.toFixed(2)}`}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Rolling-Origin Forecast Validation &amp; Unfloored Baselines</h2>
                  <div className="card-subtitle">
                    4-fold rolling-origin CV · 240-min purge gap · unfloored R² ·{" "}
                    <span className="mono">
                      {eligibleRowsDisplay.toLocaleString()} eligible active rows ·{" "}
                      {sampledRowsDisplay.toLocaleString()} sampled model rows
                    </span>
                    . Click a row with ▸ to compare candidate models.
                  </div>
                </div>
              </div>
              <div style={{ overflowX: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Forecast</th>
                      <th>CV Error / R² (Unfloored)</th>
                      <th>±PI80 (Cal. Cov.)</th>
                      <th>Baseline</th>
                      <th>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedModelEntries.map(([name, m]) => {
                      const comparisons = Array.isArray(m.model_comparison) ? m.model_comparison : [];
                      const canExpand = comparisons.length > 0;
                      const isExpanded = Boolean(expandedModelRows[name]);
                      return (
                        <React.Fragment key={name}>
                          <tr
                            className={canExpand ? "model-row-clickable" : undefined}
                            onClick={
                              canExpand
                                ? () =>
                                    setExpandedModelRows((prev) => ({
                                      ...prev,
                                      [name]: !prev[name],
                                    }))
                                : undefined
                            }
                          >
                            <td style={{ color: "#7dd3fc", fontWeight: 600 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                {canExpand && <span className="mono">{isExpanded ? "▾" : "▸"}</span>}
                                <span>{MODEL_PLAIN_LABELS[name] || name}</span>
                                {name === "fcao_arx60" && (
                                  <span className="pill pill-cyan" style={{ fontSize: 9.5 }}>
                                    fcao_arx60
                                  </span>
                                )}
                              </div>
                              <div className="mono" style={{ fontSize: 10.2, color: "var(--muted)", marginTop: 2 }}>
                                {(m.eligible_rows ?? eligibleRowsDisplay).toLocaleString()} elig. ·{" "}
                                {(m.sampled_rows ?? sampledRowsDisplay).toLocaleString()} samp.
                                {m.cv_folds ? ` · ${m.cv_folds}f` : ""}
                                {m.purge_gap_min ? ` · ${m.purge_gap_min}m gap` : ""}
                              </div>
                            </td>
                            <td className="mono" style={{ fontWeight: 700, whiteSpace: "nowrap" }}>
                              <div>MAE {formatMetricNum(m.test_mae)}</div>
                              <div style={{ marginTop: 2 }}>
                                <span className={`pill ${r2BadgeClass(m.test_r2)}`}>
                                  R² {Number.isFinite(m.test_r2) ? m.test_r2.toFixed(3) : "—"}
                                </span>
                              </div>
                            </td>
                            <td className="mono" style={{ whiteSpace: "nowrap" }}>
                              {m.pi80_halfwidth !== undefined ? (
                                <>
                                  <div style={{ color: "#d8b4fe", fontWeight: 700 }}>
                                    ±{formatMetricNum(m.pi80_halfwidth)}
                                  </div>
                                  <div style={{ fontSize: 10.5, color: "var(--muted)" }}>
                                    {m.pi80_empirical_coverage !== undefined
                                      ? `${formatCoveragePct(m.pi80_empirical_coverage)} cov.`
                                      : "80% PI"}
                                  </div>
                                </>
                              ) : (
                                <span style={{ color: "var(--muted)" }}>—</span>
                              )}
                            </td>
                            <td className="mono" style={{ color: "#94a3b8", whiteSpace: "nowrap" }}>
                              {m.persistence_mae !== null && m.persistence_mae !== undefined
                                ? `${formatMetricNum(m.persistence_mae)}${
                                    m.persistence_r2 !== null && m.persistence_r2 !== undefined
                                      ? ` / ${m.persistence_r2.toFixed(3)}`
                                      : ""
                                  }`
                                : m.mean_baseline_mae !== null && m.mean_baseline_mae !== undefined
                                  ? `Mean ${formatMetricNum(m.mean_baseline_mae)}`
                                  : "Average baseline"}
                            </td>
                            <td style={{ fontSize: 11.2, color: "#cbd5e1" }}>{m.modeling_note || "—"}</td>
                          </tr>
                          {canExpand && isExpanded && (
                            <tr className="model-expand-row">
                              <td colSpan={5} style={{ padding: "8px 12px" }}>
                                <div className="mono" style={{ fontSize: 10.5, color: "#7dd3fc", marginBottom: 6 }}>
                                  MODEL BENCHMARK COMPARISON — {name}
                                </div>
                                <div style={{ overflowX: "auto" }}>
                                  <table className="data-table" style={{ background: "#090f19" }}>
                                    <thead>
                                      <tr>
                                        <th>Model</th>
                                        <th>MAE</th>
                                        <th>RMSE</th>
                                        <th>R² (Unfloored)</th>
                                        <th>±PI80</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {comparisons.map((cmp) => (
                                        <tr key={cmp.model}>
                                          <td style={{ fontWeight: 600, color: "#e2e8f0" }}>{cmp.model}</td>
                                          <td className="mono">{formatMetricNum(cmp.mae)}</td>
                                          <td className="mono">{formatMetricNum(cmp.rmse)}</td>
                                          <td className="mono">
                                            <span className={`pill ${r2BadgeClass(cmp.r2)}`}>
                                              {Number.isFinite(cmp.r2) ? cmp.r2.toFixed(3) : "—"}
                                            </span>
                                          </td>
                                          <td className="mono">
                                            {cmp.pi80_halfwidth !== undefined
                                              ? `±${formatMetricNum(cmp.pi80_halfwidth)}`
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

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Operator Shift Notes</h2>
                  <div className="card-subtitle">
                    Notes left by operators are checked by the AI before its next suggestion.
                  </div>
                </div>
              </div>
              <form onSubmit={handleAddShiftLog}>
                <div className="input-row">
                  <input
                    className="text-input"
                    style={{ maxWidth: 185 }}
                    value={shiftAuthor}
                    onChange={(e) => setShiftAuthor(e.target.value)}
                  />
                  <select
                    className="text-input"
                    style={{ maxWidth: 165 }}
                    value={shiftArea}
                    onChange={(e) => setShiftArea(e.target.value)}
                  >
                    <option value="Pyroprocessing">Pyroprocessing</option>
                    <option value="Draft & Exhaust">Draft &amp; Exhaust</option>
                    <option value="Instrumentation">Instrumentation</option>
                  </select>
                </div>
                <div className="input-row">
                  <input
                    className="text-input"
                    value={shiftNote}
                    onChange={(e) => setShiftNote(e.target.value)}
                    placeholder="Add a shift handover note for the next operator..."
                  />
                  <button type="submit" className="btn btn-approve" disabled={busy}>
                    Save Note
                  </button>
                </div>
              </form>
              <div style={{ display: "grid", gap: 7, marginTop: 10 }}>
                {data.shift_logs.map((log, i) => (
                  <div key={log.id ?? i} style={{ padding: "8px 10px", background: "#080d16", border: "1px solid #1e2b3e", borderRadius: 7 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.3, color: "#7dd3fc" }}>
                      <strong>{log.author}</strong>
                      <span className="mono">{log.area} · {log.timestamp}</span>
                    </div>
                    <div style={{ marginTop: 3, color: "#cbd5e1", fontSize: 12.2 }}>{log.note}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: OTHER REAL FACTORIES */}
      {activeTab === "multivertical" && (
        <div style={{ marginTop: 12 }}>
          <MultiVerticalPanel data={data.multi_vertical} />
        </div>
      )}

      {/* TAB 5: DATA SOURCES */}
      {activeTab === "provenance" && (
        <div style={{ marginTop: 12 }}>
          <DataLineagePanel
            dataLineage={data.data_lineage}
            modelValidation={prov.model_validation}
            kilnEligibleActiveRows={prov.kiln_eligible_active_rows}
            kilnSampledModelRows={prov.kiln_sampled_model_rows}
          />

          <div className="control-grid" style={{ marginTop: 12 }}>
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">CEMEX Rüdersdorf Waste-Heat Turbines (MaStR)</h2>
                  <div className="card-subtitle">
                    Registered waste-heat generators ({mastr.target_operator_abr}) and 17. BImSchV stack portal ({efue.live_reachable ? `PNG ${efue.png_dimensions}` : "limits active"}).
                  </div>
                </div>
                {renderOriginBadge("OFFICIAL_REGISTER")}
              </div>
              <div style={{ overflowX: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>MaStR Nr.</th>
                      <th>Unit Name</th>
                      <th>Operator (15562 Rüdersdorf)</th>
                      <th>Net MW</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mastr.units.slice(0, 8).map((u) => (
                      <tr key={u.mastr_nr}>
                        <td className="mono" style={{ color: "#7dd3fc" }}>{u.mastr_nr}</td>
                        <td>{u.name} ({u.subtype})</td>
                        <td>{u.operator}</td>
                        <td className="mono">{u.netto_mw} MW</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <h2 className="card-title">Saved Decision History ({data.audit_trail.length})</h2>
              </div>
              <div style={{ overflowX: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>Event</th>
                      <th>Actor</th>
                      <th>Trace</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.audit_trail.slice(0, 12).map((ev) => (
                      <tr key={ev.id}>
                        <td className="mono" style={{ whiteSpace: "nowrap", color: "#8b9bb4" }}>{ev.created_at}</td>
                        <td>
                          <span
                            className={`pill ${
                              ev.event_type === "PROPOSAL_APPROVED"
                                ? "pill-emerald"
                                : ev.event_type === "INTERLOCK_BLOCKED" || ev.event_type === "PROPOSAL_REJECTED"
                                  ? "pill-red"
                                  : "pill-cyan"
                            }`}
                          >
                            {ev.event_type}
                          </span>
                        </td>
                        <td>{ev.actor}</td>
                        <td style={{ color: "#cbd5e1" }}>{ev.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
