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
  const [showDetails, setShowDetails] = useState(false);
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
      applyBundle(bundle);
      setBanner(null);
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

  const tabs: Array<{ id: TabId; label: string }> = [
    { id: "control", label: "Plant" },
    { id: "workbench", label: "Sensors & models" },
    { id: "multivertical", label: "Other industries" },
    { id: "provenance", label: "Data sources" },
  ];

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
              {t.label}
            </button>
          ))}
          <a className="nav-tab nav-link" href="https://github.com/martinmeyer489/kilnpilot" target="_blank" rel="noreferrer">
            GitHub ↗
          </a>
        </nav>
      </header>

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
                <strong>Pick a moment</strong> recorded at a real cement kiln in 2024
              </span>
            </li>
            <li>
              <span className="how-num">2</span>
              <span>
                <strong>The AI reads 20 sensors</strong> and suggests a setting change
              </span>
            </li>
            <li>
              <span className="how-num">3</span>
              <span>
                <strong>7 fixed safety rules</strong> decide if the change may be applied
              </span>
            </li>
          </ol>

          {/* Scenario picker */}
          <section className="scenario-bar scenario-bar-clean" aria-label="Real recorded moments">
            {data.scenarios.map((sc, i) => {
              const plain = story.scenario_plain_labels?.[sc.id];
              const isActive = state.scenario_id === sc.id && state.scada_row_idx === sc.scada_row_idx;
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
                <button
                  type="button"
                  className="btn"
                  style={{ padding: "4px 9px", fontSize: 11 }}
                  onClick={() => setShow2DFallback((v) => !v)}
                >
                  {show2DFallback ? "3D view" : "2D view"}
                </button>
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
                        <span>{row.label}</span>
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
                    <div className="forecast-label">Free lime in 1 h (limit 1.85 %)</div>
                    <div className="mono forecast-val">
                      {fcaoNow.toFixed(2)} → <span style={{ color: fcaoNext <= 1.85 ? "#34d399" : "#f87171" }}>{fcaoNext.toFixed(2)} %</span>
                    </div>
                  </div>
                  <div>
                    <div className="forecast-label">Kiln suction in 1 h (safe ≤ −180 Pa)</div>
                    <div className="mono forecast-val">
                      {draftNow.toFixed(0)} → <span style={{ color: draftNext <= -180 ? "#34d399" : "#f87171" }}>{draftNext.toFixed(0)} Pa</span>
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
                    return (
                      <>
                        <strong>{ok} of {liveVer.rules.length}</strong> safety rules passed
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
              <div className="kpi-label">Clinker quality (free lime)</div>
              <div className="kpi-val">{fcaoNow === 0 ? "no reading" : `${fcaoNow.toFixed(2)} %`}</div>
              <div className="kpi-foot">Must stay below 1.85 % · lab sensor</div>
            </div>
            <div className={`kpi-card ${draftNow > -180 ? "kpi-alert" : ""}`}>
              <div className="kpi-label">Kiln suction</div>
              <div className="kpi-val">{draftNow.toFixed(0)} Pa</div>
              <div className="kpi-foot">More negative = safer · plant sensor</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Raw material input</div>
              <div className="kpi-val">{state.actuators.kiln_feed_tph.toFixed(0)} t/h</div>
              <div className="kpi-foot">Fuel: {state.actuators.calciner_coal_tph.toFixed(1)} t/h coal</div>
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
