import React, { useEffect, useMemo, useRef, useState } from "react";
import { EpexMarketChart, MiniSparkline, RealHistorianChart, TrajectoryChart } from "./Charts";
import { DataLineagePanel, OriginBadgeType } from "./DataLineagePanel";
import { Kiln3DScene } from "./Kiln3DScene";
import { MultiVerticalPanel } from "./MultiVerticalPanel";
import { SynopticFlow } from "./SynopticFlow";
import { Actuators, BootstrapPayload, VerificationResult } from "./types";

type TabId = "control" | "workbench" | "multivertical" | "provenance";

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

export const App: React.FC = () => {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>("control");
  const [draftActuators, setDraftActuators] = useState<Actuators | null>(null);
  const [liveVer, setLiveVer] = useState<VerificationResult | null>(null);
  const [isCustomWhatIf, setIsCustomWhatIf] = useState(false);
  const [seekInput, setSeekInput] = useState<number>(43894);
  const [selectedUnit, setSelectedUnit] = useState<string>("KILN-01");
  const [show2DFallback, setShow2DFallback] = useState(false);
  const [showToolTrace, setShowToolTrace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const [question, setQuestion] = useState("");
  const [qaReply, setQaReply] = useState<{ answer: string; mode: string; cited_sops: string[] } | null>(null);
  const [qaBusy, setQaBusy] = useState(false);

  const [shiftAuthor, setShiftAuthor] = useState("J. Weber (Leitstand)");
  const [shiftArea, setShiftArea] = useState("Pyroprocessing");
  const [shiftNote, setShiftNote] = useState("");
  const simAbortRef = useRef<AbortController | null>(null);

  const applyBundle = (bundle: BootstrapPayload, toast?: string) => {
    setData(bundle);
    setDraftActuators(bundle.recommendation.proposed_actuators);
    setLiveVer(bundle.recommendation.verification);
    setSeekInput(bundle.state.scada_row_idx);
    setIsCustomWhatIf(false);
    if (toast) setBanner(toast);
  };

  useEffect(() => {
    fetch("/api/bootstrap")
      .then((r) => r.json())
      .then((b: BootstrapPayload) => applyBundle(b))
      .catch((err) => setBanner(`Failed to connect to plant gateway: ${String(err)}`));
  }, []);

  const handleScenario = async (scenarioId: string) => {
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
      applyBundle(bundle, `Loaded real factory moment: Row #${bundle.state.scada_row_idx} (${bundle.state.scada_timestamp}).`);
    } finally {
      setBusy(false);
    }
  };

  const handleSeekRow = async (targetIdx: number) => {
    setBusy(true);
    try {
      const res = await fetch("/api/seek", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ row_idx: targetIdx }),
      });
      const bundle: BootstrapPayload = await res.json();
      applyBundle(bundle, `Loaded real historian Row #${bundle.state.scada_row_idx} (${bundle.state.scada_timestamp}).`);
    } finally {
      setBusy(false);
    }
  };

  const handleReplay = async (minutes: number) => {
    setBusy(true);
    try {
      const res = await fetch("/api/replay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ minutes }),
      });
      const bundle: BootstrapPayload = await res.json();
      applyBundle(bundle, `Replayed +${minutes}m in real 2024 SCADA archive → ${bundle.state.scada_timestamp} (Row #${bundle.state.scada_row_idx}).`);
    } finally {
      setBusy(false);
    }
  };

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

  const { state, recommendation, ot, market, real_data_provenance: prov, story, metric_glossary: glossary } = data;
  const weather = prov.ruedersdorf_live.weather;
  const efue = prov.ruedersdorf_live.efue_cems;
  const mastr = prov.ruedersdorf_live.mastr;
  const secFrozen = ot.packets.find((p) => p.semantic_id === "secondary_air_temp_c")?.status === "FROZEN";

  const renderOriginBadge = (badge: OriginBadgeType) => (
    <span className={ORIGIN_CLASS[badge]}>{ORIGIN_TEXT[badge]}</span>
  );

  return (
    <div className="app-shell">
      {/* Top Bar: Clear Purpose + Persistent Data Origin Legend + Quick Provenance Jump */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark">KP</div>
          <div>
            <div className="brand-title">
              <span>KILNPILOT // 3D INDUSTRIAL AI CONTROL ROOM</span>
              <span className="pill pill-cyan">134,320 REAL FACTORY ROWS</span>
              {ot.summary.fault_count > 0 && (
                <span className="pill pill-red">{ot.summary.fault_count} REAL SENSOR FAULTS</span>
              )}
            </div>
            <div className="brand-sub" style={{ marginTop: 3 }}>
              <div className="origin-legend">
                <span style={{ color: "#94a3b8", fontSize: 11 }}>Data origins:</span>
                {renderOriginBadge("RECORDED_SCADA")}
                {renderOriginBadge("LIVE_API")}
                {renderOriginBadge("OFFICIAL_REGISTER")}
                {renderOriginBadge("MODEL_FORECAST")}
                <button
                  type="button"
                  className="btn"
                  style={{ padding: "2px 9px", fontSize: 11, borderColor: "rgba(56, 189, 248, 0.5)", color: "#7dd3fc" }}
                  onClick={() => setActiveTab("provenance")}
                >
                  Where is the data from? ↗
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="header-actions">
          <span className="mono" style={{ fontSize: 11.8, color: "#94a3b8" }}>
            CSV Row <strong style={{ color: "#38bdf8" }}>#{state.scada_row_idx.toLocaleString()}</strong> ·{" "}
            <strong style={{ color: "#e6edf7" }}>{state.scada_timestamp}</strong>
          </span>
          <input
            type="range"
            aria-label="Scrub 80,882 Real SCADA Rows"
            min={0}
            max={prov.kiln_scada_rows - 1}
            value={seekInput}
            onChange={(e) => setSeekInput(parseInt(e.target.value, 10))}
            onMouseUp={() => handleSeekRow(seekInput)}
            onTouchEnd={() => handleSeekRow(seekInput)}
            style={{ width: 115, accentColor: "#38bdf8", cursor: "pointer" }}
          />
          <button className="btn" onClick={() => handleReplay(1)} disabled={busy}>
            +1m Real
          </button>
          <button className="btn" onClick={() => handleReplay(15)} disabled={busy}>
            +15m Real
          </button>
        </div>
      </header>

      {/* 4 Plain-English Real Factory Episodes */}
      <section className="scenario-bar" aria-label="Real Recorded Factory Episodes">
        {data.scenarios.map((sc) => {
          const plain = story?.scenario_plain_labels?.[sc.id];
          const isActive = state.scenario_id === sc.id && state.scada_row_idx === sc.scada_row_idx;
          return (
            <button
              key={sc.id}
              className={`scenario-btn ${isActive ? "active" : ""}`}
              onClick={() => handleScenario(sc.id)}
              disabled={busy}
            >
              <div className="scenario-top">
                <span className="scenario-tag">{sc.badge}</span>
                <span className="mono" style={{ fontSize: 10, color: "#94a3b8" }}>
                  Row #{sc.scada_row_idx.toLocaleString()}
                </span>
              </div>
              <div className="scenario-name">{plain ? plain.short_title : sc.title}</div>
              {plain && (
                <div style={{ fontSize: 11.2, color: "#94a3b8", marginTop: 3, lineHeight: 1.35 }}>
                  {plain.plain_sub}
                </div>
              )}
            </button>
          );
        })}
      </section>

      {/* Plain-English Situation Hero Banner */}
      {story && (
        <section className={`story-hero story-${story.status_level}`} aria-label="Plain English Plant Summary">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
              <span
                className={`pill ${
                  story.status_level === "healthy"
                    ? "pill-emerald"
                    : story.status_level === "warning"
                      ? "pill-amber"
                      : "pill-red"
                }`}
              >
                {story.status_level === "locked"
                  ? "SAFETY LOCKOUT"
                  : story.status_level === "critical"
                    ? "ACTION NEEDED"
                    : story.status_level === "warning"
                      ? "WATCH / OPTIMIZE"
                      : "NORMAL"}
              </span>
              <span className="mono" style={{ fontSize: 11, color: "#94a3b8" }}>
                Recorded 2024 Kiln Archive ({state.scada_timestamp}) + Live German Grid ({state.epex_price_eur_mwh.toFixed(0)} €/MWh)
              </span>
            </div>
            <h1 className="story-headline">{story.headline_simple}</h1>
            <div className="story-grid-cols">
              <div>
                <strong style={{ color: "#7dd3fc" }}>What is happening:</strong> {story.what_is_happening}
              </div>
              <div>
                <strong style={{ color: "#fbbf24" }}>Why it matters:</strong> {story.why_it_matters}
              </div>
            </div>
          </div>

          <div className="story-action-box">
            <div style={{ fontSize: 11.5, fontWeight: 700, color: "#34d399", marginBottom: 4 }}>
              WHAT THE AI PROPOSES
            </div>
            <div style={{ fontSize: 12.2, color: "#e2e8f0", marginBottom: 8 }}>{story.what_ai_proposes}</div>
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 10 }}>
              {story.action_pills.map((pillText, idx) => (
                <span key={idx} className="pill pill-cyan">
                  {pillText}
                </span>
              ))}
            </div>
            <button
              className="btn btn-approve"
              style={{ width: "100%", justifyContent: "center" }}
              disabled={busy || !liveVer.approved_to_stage}
              onClick={handleApprove}
            >
              {!liveVer.approved_to_stage
                ? "Locked by Safety Interlock — Cannot Write"
                : story.status_level === "locked"
                  ? "Confirm Safe Hold (Thermal Loops Locked)"
                  : `Approve & Execute (${liveVer.passed_count}/7 Safety Checks Clear)`}
            </button>
          </div>
        </section>
      )}

      {banner && (
        <div className="toast-banner">
          <span>{banner}</span>
          <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => setBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="tabs-row">
        <div className="tab-group">
          <button className={`tab-btn ${activeTab === "control" ? "active" : ""}`} onClick={() => setActiveTab("control")}>
            1. 3D Plant &amp; Control Room
          </button>
          <button className={`tab-btn ${activeTab === "workbench" ? "active" : ""}`} onClick={() => setActiveTab("workbench")}>
            2. 20 Real Sensors ({ot.summary.good_tags}/20 Good) &amp; ML Validation
          </button>
          <button className={`tab-btn ${activeTab === "multivertical" ? "active" : ""}`} onClick={() => setActiveTab("multivertical")}>
            3. Other Real Factories (Paper Mill 18.4k + Steel 110kV 35k)
          </button>
          <button className={`tab-btn ${activeTab === "provenance" ? "active" : ""}`} onClick={() => setActiveTab("provenance")}>
            4. Where Does the Data Come From? &amp; Audit ({data.audit_trail.length})
          </button>
        </div>
        <div className="mono" style={{ fontSize: 11, color: "#8b9bb4" }}>
          Ridge ARX Holdout: R²(f-CaO)={prov.model_validation.fcao_arx15.test_r2.toFixed(3)} vs Persist{" "}
          {prov.model_validation.fcao_arx15.persistence_r2?.toFixed(3) ?? "—"}
        </div>
      </div>

      {/* TAB 1: VISUAL 3D CONTROL ROOM */}
      {activeTab === "control" && (
        <>
          {/* Hero Split: Interactive 3D Plant Twin (Left) + AI Decision & Safety Gate (Right) */}
          <div className="hero-split">
            <div>
              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      Interactive 3D Cement Plant Digital Twin — Row #{state.scada_row_idx.toLocaleString()} ({state.scada_timestamp})
                    </h2>
                    <div className="card-subtitle">
                      Live WebGL simulation driven by 20 real kiln sensors, What-If sliders, and MaStR ORC units.
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    {renderOriginBadge("RECORDED_SCADA")}
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: "4px 9px", fontSize: 11 }}
                      onClick={() => setShow2DFallback((v) => !v)}
                    >
                      {show2DFallback ? "Show 3D Twin" : "2D Schematic"}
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

                {/* Selected 3D Unit Inspector Strip */}
                <div style={{ marginTop: 10 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                    <strong style={{ fontSize: 12.2, color: "#7dd3fc" }}>
                      Inspecting 3D Unit: {UNIT_FRIENDLY_NAMES[selectedUnit] || selectedUnit}
                    </strong>
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {Object.keys(UNIT_FRIENDLY_NAMES).map((uid) => (
                        <button
                          key={uid}
                          type="button"
                          className="btn"
                          style={{
                            padding: "3px 8px",
                            fontSize: 10.8,
                            borderColor: selectedUnit === uid ? "var(--cyan)" : undefined,
                            background: selectedUnit === uid ? "var(--cyan-dim)" : undefined,
                          }}
                          onClick={() => setSelectedUnit(uid)}
                        >
                          {uid}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="unit-strip">
                    {unitPackets.map((pkt) => (
                      <div
                        key={pkt.semantic_id}
                        className="unit-sensor-chip"
                        style={{
                          borderColor:
                            pkt.status !== "GOOD"
                              ? "rgba(239, 68, 68, 0.7)"
                              : !pkt.in_normal_envelope
                                ? "rgba(245, 158, 11, 0.55)"
                                : undefined,
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                          <span style={{ fontSize: 11, fontWeight: 600, color: "#cbd5e1" }}>{pkt.label}</span>
                          <span
                            className={`pill ${
                              pkt.status === "GOOD"
                                ? pkt.in_normal_envelope
                                  ? "pill-emerald"
                                  : "pill-amber"
                                : "pill-red"
                            }`}
                            style={{ fontSize: 9.5, padding: "1px 6px" }}
                          >
                            {pkt.status}
                          </span>
                        </div>
                        <div className="mono" style={{ fontSize: 14, fontWeight: 700, marginTop: 3 }}>
                          {pkt.value} {pkt.eng_unit}
                        </div>
                        <div className="mono" style={{ fontSize: 10, color: "#8b9bb4" }}>
                          {pkt.ot_tag} ({pkt.raw_column})
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column: AI Decision, What-If Sliders & 7-Rule Safety Gate */}
            <div>
              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">{recommendation.headline}</h2>
                    <div className="card-subtitle">
                      {recommendation.cited_sops.map((s) => (
                        <span key={s.sop_id} className="pill pill-cyan" style={{ marginRight: 5 }}>
                          {s.sop_id}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    {renderOriginBadge("MODEL_FORECAST")}
                    <span
                      className={`pill ${
                        liveVer.approved_to_stage
                          ? liveVer.overall_status === "VERIFIED_SAFE"
                            ? "pill-emerald"
                            : "pill-amber"
                          : "pill-red"
                      }`}
                    >
                      {liveVer.passed_count}/{liveVer.total_rules} SAFE
                    </span>
                  </div>
                </div>

                <p style={{ margin: "4px 0 10px", color: "#cbd5e1", fontSize: 12.5 }}>{recommendation.diagnosis}</p>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(3, 1fr)",
                    gap: 8,
                    padding: "9px 11px",
                    background: "#080d16",
                    border: "1px solid #1e2b3e",
                    borderRadius: 8,
                    marginBottom: 10,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 10.8, color: "#8b9bb4" }}>1h Forecast f-CaO</div>
                    <div className="mono" style={{ fontSize: 14.5, fontWeight: 700, color: "#34d399" }}>
                      {state.free_lime_pct.toFixed(2)} → {liveVer.impact.projected_1h.free_lime_pct.toFixed(2)}%
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10.8, color: "#8b9bb4" }}>1h Forecast Draft</div>
                    <div className="mono" style={{ fontSize: 14.5, fontWeight: 700 }}>
                      {liveVer.impact.projected_1h.kiln_hood_draft_pa.toFixed(0)} Pa
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10.8, color: "#8b9bb4" }}>Hourly Cost Δ</div>
                    <div className="mono" style={{ fontSize: 14.5, fontWeight: 700, color: "#7dd3fc" }}>
                      {liveVer.impact.delta_net_cost_eur_h > 0 ? "+" : ""}
                      {liveVer.impact.delta_net_cost_eur_h.toFixed(0)} €/h
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <strong style={{ fontSize: 12.2 }}>
                    Interactive What-If Controls {isCustomWhatIf ? "(Custom Test — Updates 3D Live)" : "(AI Target)"}
                  </strong>
                  {isCustomWhatIf && (
                    <button className="btn" style={{ padding: "3px 8px", fontSize: 11 }} onClick={handleResetToAi}>
                      Reset to AI
                    </button>
                  )}
                </div>

                <table className="sp-table">
                  <thead>
                    <tr>
                      <th>Control Loop</th>
                      <th>Now</th>
                      <th>Target</th>
                      <th>Test Slider</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recommendation.setpoint_table.map((row) => {
                      const val = draftActuators[row.semantic_id];
                      const delta = val - row.current;
                      return (
                        <tr key={row.semantic_id}>
                          <td>
                            <div style={{ fontSize: 11.8, fontWeight: 600, color: "#e2e8f0" }}>{row.label}</div>
                            <div className="mono" style={{ fontSize: 10.2, color: "#7dd3fc" }}>
                              {row.ot_tag}
                            </div>
                          </td>
                          <td className="mono">
                            {row.current.toFixed(1)} {row.eng_unit}
                          </td>
                          <td
                            className="mono"
                            style={{ fontWeight: 700, color: Math.abs(delta) > 0.05 ? "#38bdf8" : "#94a3b8" }}
                          >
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

                <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                  <button
                    className="btn btn-approve"
                    disabled={busy || !liveVer.approved_to_stage}
                    onClick={handleApprove}
                  >
                    {liveVer.approved_to_stage
                      ? "Approve & Write Verified Setpoints"
                      : "Blocked by Safety Interlock"}
                  </button>
                  <button className="btn btn-reject" disabled={busy} onClick={handleReject}>
                    Reject Proposal
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, marginLeft: "auto" }}
                    onClick={() => setShowToolTrace((v) => !v)}
                  >
                    {showToolTrace ? "Hide AI Trace" : "Show 4-Step AI Trace"}
                  </button>
                </div>

                {showToolTrace && (
                  <div className="trace-list">
                    {recommendation.tool_trace.map((t) => (
                      <div key={t.step} className="trace-item">
                        <span className={`pill ${t.status === "OK" ? "pill-emerald" : t.status === "WARN" ? "pill-amber" : "pill-red"}`}>
                          T{t.step}
                        </span>
                        <div>
                          <strong style={{ color: "#7dd3fc" }}>{t.tool}:</strong>{" "}
                          <span style={{ color: "#cbd5e1" }}>{t.output}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">7-Rule Deterministic Safety Gate</h2>
                    <div className="card-subtitle">Hard code check before any control write — AI cannot bypass these.</div>
                  </div>
                </div>
                <div className="interlock-list">
                  {liveVer.rules.map((r) => (
                    <div
                      key={r.rule_id}
                      className={`interlock-row ${r.status === "BLOCKED" ? "blocked" : r.status === "WARN" ? "warn" : ""}`}
                    >
                      <span
                        className={`pill ${
                          r.status === "PASS" ? "pill-emerald" : r.status === "WARN" ? "pill-amber" : "pill-red"
                        }`}
                      >
                        {r.status}
                      </span>
                      <div>
                        <div style={{ fontWeight: 600 }}>
                          <span className="mono" style={{ color: "#94a3b8", marginRight: 6 }}>
                            {r.rule_id}
                          </span>
                          {r.title}
                        </div>
                        <div className="mono" style={{ fontSize: 10.8, color: "#94a3b8" }}>
                          {r.measured_or_projected}
                        </div>
                      </div>
                      <span className="mono" style={{ fontSize: 10.2, color: "#7dd3fc" }}>
                        {r.sop_ref}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* 6 KPI Cards with Plain-English Explanations & Explicit Origin Badges */}
          <section className="kpi-ribbon" aria-label="Key Plant Metrics with Provenance">
            <div className={`kpi-card ${state.free_lime_pct > 1.85 || state.free_lime_pct === 0 ? "kpi-alert" : state.free_lime_pct > 1.55 ? "kpi-warn" : ""}`}>
              <div className="kpi-label">
                <span>{glossary.free_lime_pct?.label_plain || "Unreacted Lime"}</span>
                {renderOriginBadge("RECORDED_SCADA")}
              </div>
              <div className="kpi-val">{state.free_lime_pct === 0 ? "0.00 [DROP]" : `${state.free_lime_pct.toFixed(2)} wt%`}</div>
              <div style={{ fontSize: 11, color: "#94a3b8" }}>
                Limit ≤ 1.85 wt% (EN 197-1). High = under-baked clinker.
              </div>
            </div>

            <div className={`kpi-card ${state.kiln_hood_draft_pa > -130 ? "kpi-alert" : state.kiln_hood_draft_pa > -195 ? "kpi-warn" : ""}`}>
              <div className="kpi-label">
                <span>{glossary.kiln_hood_draft_pa?.label_plain || "Furnace Suction"}</span>
                {renderOriginBadge("RECORDED_SCADA")}
              </div>
              <div className="kpi-val">{state.kiln_hood_draft_pa.toFixed(1)} Pa</div>
              <div style={{ fontSize: 11, color: "#94a3b8" }}>
                Needs ≤ -180 Pa pull so hot dust &amp; CO never blow out.
              </div>
            </div>

            <div className={`kpi-card ${secFrozen ? "kpi-alert" : ""}`}>
              <div className="kpi-label">
                <span>{glossary.secondary_air_temp_c?.label_plain || "Cooler Air Temp"}</span>
                {renderOriginBadge(secFrozen ? "MODEL_FORECAST" : "RECORDED_SCADA")}
              </div>
              <div className="kpi-val">{state.secondary_air_temp_c.toFixed(1)} °C</div>
              <div style={{ fontSize: 11, color: secFrozen ? "#fca5a5" : "#94a3b8" }}>
                {secFrozen
                  ? `Sensor stuck flat! Soft-sensor est: ${state.effective_secondary_air_c.toFixed(1)} °C`
                  : `Hot air returning from cooler · Inlet ${state.kiln_inlet_temp_c.toFixed(0)} °C`}
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>{glossary.kiln_feed_tph?.label_plain || "Raw Meal Feed"}</span>
                {renderOriginBadge("RECORDED_SCADA")}
              </div>
              <div className="kpi-val">{state.actuators.kiln_feed_tph.toFixed(1)} t/h</div>
              <div style={{ fontSize: 11, color: "#94a3b8" }}>
                Drive {state.kiln_drive_amps.toFixed(0)} A · Coal {state.actuators.calciner_coal_tph.toFixed(2)} t/h
              </div>
            </div>

            <div className={`kpi-card ${state.kiln_unit_power_kwh_t === 0 ? "kpi-warn" : ""}`}>
              <div className="kpi-label">
                <span>{glossary.net_grid_power_mw?.label_plain || "Net Grid Load"}</span>
                {renderOriginBadge("MODEL_FORECAST")}
              </div>
              <div className="kpi-val">{state.net_grid_power_mw.toFixed(2)} MW</div>
              <div style={{ fontSize: 11, color: "#94a3b8" }}>
                Gross draw minus {state.orc_waste_heat_mw.toFixed(2)} MW MaStR waste-heat ORC.
              </div>
            </div>

            <div className={`kpi-card ${state.epex_price_eur_mwh >= 150 ? "kpi-warn" : ""}`}>
              <div className="kpi-label">
                <span>{glossary.epex_price_eur_mwh?.label_plain || "Live DE Power"}</span>
                {renderOriginBadge("LIVE_API")}
              </div>
              <div className="kpi-val">{state.epex_price_eur_mwh.toFixed(1)} €/MWh</div>
              <div style={{ fontSize: 11, color: "#94a3b8" }}>
                {state.grid_carbon_g_kwh.toFixed(0)} gCO₂/kWh · Weather {weather.temperature_c}°C ({weather.humidity_pct.toFixed(0)}% RH)
              </div>
            </div>
          </section>

          {/* Historical & Forecast Charts + Ask KilnPilot Q&A */}
          <div className="control-grid">
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Recorded 60m History &amp; 4h Ridge ARX Forecast</h2>
                  <div className="card-subtitle">Compare real recorded sensor trace (left) with empirical 4-hour quality forecast (right).</div>
                </div>
              </div>
              <div className="charts-row">
                <div className="chart-box">
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                    <span className="mono" style={{ fontSize: 10.8, color: "#94a3b8" }}>Recorded 60m Draft (Pa)</span>
                    {renderOriginBadge("RECORDED_SCADA")}
                  </div>
                  <RealHistorianChart history={data.real_history_60m} />
                </div>
                <div className="chart-box">
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                    <span className="mono" style={{ fontSize: 10.8, color: "#94a3b8" }}>4h Forecast Unreacted Lime (%)</span>
                    {renderOriginBadge("MODEL_FORECAST")}
                  </div>
                  <TrajectoryChart trajectory={liveVer.trajectory_4h} />
                </div>
              </div>
              <div className="chart-box" style={{ marginTop: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                  <span className="mono" style={{ fontSize: 10.8, color: "#94a3b8" }}>{market.source_label}</span>
                  {renderOriginBadge("LIVE_API")}
                </div>
                <EpexMarketChart slots={market.slots} cursorIdx={market.cursor_idx} activePrice={state.epex_price_eur_mwh} />
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Ask KilnPilot — Plain-English Plant &amp; Data Q&amp;A</h2>
                  <div className="card-subtitle">Grounded strictly in live telemetry, SOPs, and the 8 real datasets.</div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                {[
                  "Which real sensor datasets and live German feeds are active?",
                  "Are any real thermocouples frozen or meters dropping out right now?",
                  "Why did the Copilot recommend these actuator adjustments?",
                ].map((q) => (
                  <button
                    key={q}
                    className="btn"
                    style={{ fontSize: 11.3, padding: "5px 9px" }}
                    onClick={() => handleAsk(q)}
                    disabled={qaBusy}
                  >
                    {q}
                  </button>
                ))}
              </div>
              <div className="input-row">
                <input
                  className="text-input"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="Ask in plain English about quality, draft safety, or data sources..."
                  onKeyDown={(e) => e.key === "Enter" && handleAsk()}
                />
                <button className="btn" onClick={() => handleAsk()} disabled={qaBusy}>
                  {qaBusy ? "Querying..." : "Ask Copilot"}
                </button>
              </div>
              {qaReply && (
                <div
                  style={{
                    marginTop: 10,
                    padding: "10px 12px",
                    background: "#080d16",
                    border: "1px solid #2d4059",
                    borderRadius: 8,
                    fontSize: 12.4,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                    <span className="pill pill-cyan">{qaReply.mode}</span>
                    <span className="mono" style={{ fontSize: 11, color: "#94a3b8" }}>
                      Refs: {qaReply.cited_sops.join(", ")}
                    </span>
                  </div>
                  <div>{qaReply.answer}</div>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* TAB 2: 20 REAL SCADA TAGS & HONEST ML VALIDATION */}
      {activeTab === "workbench" && (
        <div className="control-grid">
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">20 Real DCS/AutoLab Tags (GB18030 CSV → ISA-95 Unified Namespace)</h2>
                <div className="card-subtitle">
                  Trailing 12-minute real historian samples at {state.scada_timestamp} (Row #{state.scada_row_idx}).
                </div>
              </div>
              <span className={`pill ${ot.summary.fault_count > 0 ? "pill-red" : "pill-emerald"}`}>
                {ot.summary.good_tags}/20 TAGS HEALTHY
              </span>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>ISA-95 Tag / Raw CSV Header</th>
                    <th>Equipment &amp; Envelope</th>
                    <th>Real Reading</th>
                    <th>12m Real Sparkline</th>
                    <th>Quality / σ₈</th>
                  </tr>
                </thead>
                <tbody>
                  {ot.packets.map((pkt) => (
                    <tr key={pkt.semantic_id}>
                      <td>
                        <div className="mono" style={{ color: "#7dd3fc", fontWeight: 600 }}>
                          {pkt.ot_tag}
                        </div>
                        <div className="mono" style={{ fontSize: 10.8, color: "#94a3b8" }}>
                          Raw: {pkt.raw_column}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{pkt.label}</div>
                        <div style={{ fontSize: 11, color: "#8b9bb4" }}>
                          {pkt.unit_id} · [{pkt.normal_min}, {pkt.normal_max}] {pkt.eng_unit}
                        </div>
                      </td>
                      <td className="mono" style={{ fontWeight: 700 }}>
                        {pkt.value} {pkt.eng_unit}
                        {pkt.soft_sensor_value !== null && (
                          <div style={{ color: "#fbbf24", fontSize: 10.5 }}>
                            Ridge Est: {pkt.soft_sensor_value} {pkt.eng_unit}
                          </div>
                        )}
                      </td>
                      <td>
                        <MiniSparkline samples={pkt.samples} status={pkt.status} />
                      </td>
                      <td>
                        <span
                          className={`pill ${
                            pkt.status === "GOOD"
                              ? pkt.in_normal_envelope
                                ? "pill-emerald"
                                : "pill-amber"
                              : "pill-red"
                          }`}
                        >
                          {pkt.status}
                        </span>
                        <div className="mono" style={{ fontSize: 10.5, color: "#8b9bb4", marginTop: 3 }}>
                          σ₈={pkt.sigma_8.toFixed(3)} {pkt.is_sampled_hold ? "(Lab/Hold)" : ""}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Empirical System-ID vs. Naive Persistence Baseline ({prov.kiln_clean_train_rows.toLocaleString()} Active Rows)</h2>
                  <div className="card-subtitle">
                    Chronological 80/20 split comparing Ridge ARX against holding the current reading flat.
                  </div>
                </div>
              </div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Model</th>
                    <th>Ridge MAE / R²</th>
                    <th>Naive Persistence</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(prov.model_validation).map(([name, m]) => (
                    <tr key={name}>
                      <td className="mono" style={{ color: "#7dd3fc" }}>{name}</td>
                      <td className="mono" style={{ fontWeight: 700 }}>
                        {m.test_mae} / {m.test_r2.toFixed(3)}
                      </td>
                      <td className="mono" style={{ color: "#94a3b8" }}>
                        {m.persistence_mae !== null && m.persistence_mae !== undefined
                          ? `${m.persistence_mae} / ${m.persistence_r2?.toFixed(3)}`
                          : "Mean baseline"}
                      </td>
                      <td style={{ fontSize: 11.2, color: "#cbd5e1" }}>{m.modeling_note || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card">
              <div className="card-header">
                <h2 className="card-title">Operator Shift Handover Memory</h2>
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
                    placeholder="Add live operator floor note..."
                  />
                  <button type="submit" className="btn btn-approve" disabled={busy}>
                    Ingest Note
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

      {/* TAB 3: OTHER REAL FACTORIES (PULP & PAPER + 110 KV SUBSTATION) */}
      {activeTab === "multivertical" && (
        <div style={{ marginTop: 12 }}>
          <MultiVerticalPanel data={data.multi_vertical} />
        </div>
      )}

      {/* TAB 4: WHERE DOES THE DATA COME FROM? (LINEAGE, RAW SAMPLES, REGISTERS & AUDIT) */}
      {activeTab === "provenance" && (
        <div style={{ marginTop: 12 }}>
          <DataLineagePanel dataLineage={data.data_lineage} modelValidation={prov.model_validation} />

          <div className="control-grid" style={{ marginTop: 12 }}>
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">CEMEX Rüdersdorf MaStR ORC Assets ({mastr.target_operator_abr}) &amp; 17. BImSchV</h2>
                  <div className="card-subtitle">
                    Official waste-heat recovery turbines + live eFÜ stack portal ({efue.live_reachable ? `PNG ${efue.png_dimensions}` : "17. BImSchV"}).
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
                <h2 className="card-title">Immutable EU AI Act / ISO 27001 Operator Audit Log ({data.audit_trail.length})</h2>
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
