import React, { useEffect, useMemo, useRef, useState } from "react";
import { EpexMarketChart, MiniSparkline, RealHistorianChart, TrajectoryChart } from "./Charts";
import { DataLineagePanel, OriginBadgeType } from "./DataLineagePanel";
import { Kiln3DScene } from "./Kiln3DScene";
import { LiveTelemetryPanel, type LiveTicker } from "./LiveTelemetryPanel";
import { MultiVerticalPanel } from "./MultiVerticalPanel";
import { SynopticFlow } from "./SynopticFlow";
import { Actuators, BootstrapPayload, VerificationResult } from "./types";

type TabId = "control" | "live" | "workbench" | "multivertical" | "provenance";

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
  fcao_arx15: "Cement quality in 15 min (free lime)",
  inlet_arx15: "Kiln inlet temp in 15 min",
  draft_arx15: "Furnace suction in 15 min",
  soft_secondary_air_c: "Cooler air backup sensor",
  soft_unit_power_kwh_t: "Kiln power backup sensor",
  soft_std_coal_kgce_t: "Coal rate backup sensor",
};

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
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [liveTicker, setLiveTicker] = useState<LiveTicker | null>(null);

  const [question, setQuestion] = useState("");
  const [qaReply, setQaReply] = useState<{ answer: string; mode: string; cited_sops: string[] } | null>(null);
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

  const handleScenario = async (scenarioId: string) => {
    setIsPlaying(false);
    setBusy(true);
    setQaReply(null);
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
          operator_note: isCustomWhatIf ? "Operator fine-tuned What-If vector" : "Approved AI Copilot proposal",
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        setLiveVer(payload.verification);
        setBanner(`Control Write Blocked by Safety Gate: ${(payload.verification?.blocked_reasons || []).join("; ")}`);
      } else {
        applyBundle(payload, "Verified setpoints applied & advanced +15 min in SCADA archive.");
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
        body: JSON.stringify({ reason: "Operator elected to hold real DCS trajectory." }),
      });
      const bundle: BootstrapPayload = await res.json();
      applyBundle(bundle, "Proposal rejected — logged to operator feedback memory & SQLite audit trail.");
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

  if (!data || !draftActuators || !liveVer) {
    return (
      <div className="app-shell">
        <div className="card mono">Loading 80,882 real 1-min rotary kiln SCADA rows &amp; fitting empirical Ridge ARX models...</div>
      </div>
    );
  }

  const { state, recommendation, ot, market, real_data_provenance: prov, story } = data;
  const efue = prov.ruedersdorf_live.efue_cems;
  const mastr = prov.ruedersdorf_live.mastr;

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
      {/* Header: name, one-line purpose, simple navigation */}
      <header className="topbar topbar-clean">
        <div className="brand-group">
          <div className="brand-mark">KP</div>
          <div>
            <div className="brand-title-clean">KilnPilot</div>
            <div className="brand-sub-clean">AI copilot for cement kilns, shown on real recorded plant data</div>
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
          {/* How it works in 3 steps */}
          <ol className="how-steps" aria-label="How it works">
            <li>
              <span className="how-num">1</span>
              <span>
                <strong>Pick a real factory moment</strong>
              </span>
            </li>
            <li>
              <span className="how-num">2</span>
              <span>
                <strong>See what the AI suggests</strong>
              </span>
            </li>
            <li>
              <span className="how-num">3</span>
              <span>
                <strong>7 safety rules check it first</strong>
              </span>
            </li>
          </ol>

          {/* Scenario picker */}
          <section className="scenario-bar scenario-bar-clean" aria-label="Real recorded moments">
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

            {/* Right: situation, suggestion, safety check */}
            <div className="card decision-card">
              <span className={`pill ${statusClass}`}>{statusLabel}</span>
              <h1 className="decision-headline">{story.headline_simple}</h1>

              <div className="decision-block">
                <div className="decision-label">What is happening</div>
                <p>{story.what_is_happening}</p>
              </div>
              <div className="decision-block">
                <div className="decision-label">Why it matters</div>
                <p>{story.why_it_matters}</p>
              </div>

              <div className="decision-block suggestion">
                <div className="decision-label">AI suggestion</div>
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
                      ? "Keep all settings unchanged until the faulty sensor is checked."
                      : "No change needed — current settings are already good."}
                  </p>
                )}
                <div className="forecast-row">
                  <div>
                    <div className="forecast-label">Quality in 1 h (Free lime · Safe ≤ 1.85 %)</div>
                    <div className="mono forecast-val">
                      {fcaoNow === 0 ? "no reading" : fcaoNow.toFixed(2)} →{" "}
                      <span style={{ color: fcaoNext <= 1.85 ? "#34d399" : "#f87171" }}>{fcaoNext.toFixed(2)} %</span>
                    </div>
                  </div>
                  <div>
                    <div className="forecast-label">Suction in 1 h (Draft · Safe ≤ −180 Pa)</div>
                    <div className="mono forecast-val">
                      {draftNow.toFixed(0)} →{" "}
                      <span style={{ color: draftNext <= -180 ? "#34d399" : "#f87171" }}>{draftNext.toFixed(0)} Pa</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="safety-summary">
                <div className="safety-dots" aria-label={`${liveVer.passed_count} of ${liveVer.total_rules} safety rules passed`}>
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
                          <strong>{ok} of {liveVer.rules.length}</strong> safety rules passed
                        </>
                      );
                    }
                    return (
                      <>
                        <strong>{ok} of {liveVer.rules.length}</strong> passed
                        {warn > 0 && `, ${warn} warning${warn > 1 ? "s" : ""}`}
                        {bad > 0 && `, ${bad} blocked`}
                        {!liveVer.approved_to_stage && " — change not allowed"}
                      </>
                    );
                  })()}
                </span>
              </div>

              <div className="decision-actions">
                <button className="btn btn-approve" disabled={busy || !liveVer.approved_to_stage} onClick={handleApprove}>
                  {!liveVer.approved_to_stage
                    ? "Blocked by safety rules"
                    : changes.length === 0
                      ? "Confirm: keep settings"
                      : "Approve change"}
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
            Plant numbers come from a real 2024 cement kiln log (80,882 one-minute readings, 20 sensors). Power prices and
            weather are fetched live. <button type="button" className="link-btn" onClick={() => setActiveTab("provenance")}>See all data sources →</button>
          </p>

          {/* Everything technical, folded away */}
          <button type="button" className="details-toggle" onClick={() => setShowDetails((v) => !v)} aria-expanded={showDetails}>
            {showDetails ? "▾ Hide engineering details" : "▸ Show engineering details"}
            <span>sliders, all 7 safety rules, charts, AI trace, Q&amp;A</span>
          </button>

          {showDetails && (
            <div className="details-body">
              <div className="control-grid">
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Try your own settings</h2>
                      <div className="card-subtitle">Move a slider — the 3D model and safety check update immediately.</div>
                    </div>
                    {isCustomWhatIf && (
                      <button className="btn" style={{ padding: "3px 8px", fontSize: 11 }} onClick={handleResetToAi}>
                        Reset to AI
                      </button>
                    )}
                  </div>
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
                      <h2 className="card-title">The 7 safety rules</h2>
                      <div className="card-subtitle">Plain code, checked before every change. The AI cannot override them.</div>
                    </div>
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
                  {qaReply && <div className="qa-reply">{qaReply.answer}</div>}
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
                  <h2 className="card-title">How Accurate Are the Forecasts?</h2>
                  <div className="card-subtitle">
                    Tested on later unseen weeks of the real kiln log vs. simply assuming nothing changes.
                  </div>
                </div>
              </div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Forecast</th>
                    <th>AI Error / R²</th>
                    <th>If Nothing Changes</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(prov.model_validation).map(([name, m]) => (
                    <tr key={name}>
                      <td style={{ color: "#7dd3fc", fontWeight: 600 }}>
                        {MODEL_PLAIN_LABELS[name] || name}
                      </td>
                      <td className="mono" style={{ fontWeight: 700 }}>
                        {m.test_mae} / {m.test_r2.toFixed(3)}
                      </td>
                      <td className="mono" style={{ color: "#94a3b8" }}>
                        {m.persistence_mae !== null && m.persistence_mae !== undefined
                          ? `${m.persistence_mae} / ${m.persistence_r2?.toFixed(3)}`
                          : "Average baseline"}
                      </td>
                      <td style={{ fontSize: 11.2, color: "#cbd5e1" }}>{m.modeling_note || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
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
          <DataLineagePanel dataLineage={data.data_lineage} modelValidation={prov.model_validation} />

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

            <div className="card">
              <div className="card-header">
                <h2 className="card-title">Saved Decision History ({data.audit_trail.length})</h2>
              </div>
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
      )}
    </div>
  );
};
