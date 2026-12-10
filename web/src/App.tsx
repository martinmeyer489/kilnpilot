import React, { useEffect, useState } from "react";
import { EpexMarketChart, MiniSparkline, TrajectoryChart } from "./Charts";
import { SynopticFlow } from "./SynopticFlow";
import { Actuators, BootstrapPayload, VerificationResult } from "./types";

type TabId = "control" | "workbench" | "audit";

export const App: React.FC = () => {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>("control");
  const [draftActuators, setDraftActuators] = useState<Actuators | null>(null);
  const [liveVer, setLiveVer] = useState<VerificationResult | null>(null);
  const [isCustomWhatIf, setIsCustomWhatIf] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  // Operator Q&A state
  const [question, setQuestion] = useState("");
  const [qaReply, setQaReply] = useState<{ answer: string; mode: string; cited_sops: string[] } | null>(null);
  const [qaBusy, setQaBusy] = useState(false);

  // Shift handover note form
  const [shiftAuthor, setShiftAuthor] = useState("J. Weber (Leitstand)");
  const [shiftArea, setShiftArea] = useState("Pyroprocessing");
  const [shiftNote, setShiftNote] = useState("");

  const applyBundle = (bundle: BootstrapPayload, toast?: string) => {
    setData(bundle);
    setDraftActuators(bundle.recommendation.proposed_actuators);
    setLiveVer(bundle.recommendation.verification);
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
      applyBundle(bundle, `Scenario active: ${bundle.scenarios.find((s) => s.id === scenarioId)?.title}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSliderChange = async (key: keyof Actuators, value: number) => {
    if (!draftActuators) return;
    const next = { ...draftActuators, [key]: value };
    setDraftActuators(next);
    setIsCustomWhatIf(true);
    const res = await fetch("/api/simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actuators: next }),
    });
    if (res.ok) {
      const preview = await res.json();
      setLiveVer(preview.verification);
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
          operator_note: isCustomWhatIf ? "Operator fine-tuned What-If setpoints" : "Approved AI Copilot proposal",
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        setLiveVer(payload.verification);
        setBanner(`PLC Write Blocked by Safety Gate: ${(payload.verification?.blocked_reasons || []).join("; ")}`);
      } else {
        applyBundle(payload, "Verified setpoints written to PLC & plant advanced +15 min.");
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
        body: JSON.stringify({ reason: "Shift supervisor elected to hold current DCS loop values." }),
      });
      const bundle: BootstrapPayload = await res.json();
      applyBundle(bundle, "Proposal rejected — operator preference logged to shift memory & audit trail.");
    } finally {
      setBusy(false);
    }
  };

  const handleStepClock = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/step", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ steps: 1 }),
      });
      const bundle: BootstrapPayload = await res.json();
      applyBundle(bundle, `Advanced plant clock +15 min to ${bundle.state.timestamp_label} CET.`);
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
      const ans = await res.json();
      setQaReply(ans);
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

  if (!data || !draftActuators || !liveVer) {
    return (
      <div className="app-shell">
        <div className="card mono">Connecting to KilnPilot OPC-UA &amp; Safety Interlock Harness...</div>
      </div>
    );
  }

  const { state, recommendation, ot, market } = data;
  const pyroHealth = ot.packets.find((p) => p.semantic_id === "burning_zone_temp_c");
  const pyroFault = pyroHealth && pyroHealth.status !== "GOOD";

  return (
    <div className="app-shell">
      {/* Top Industrial Control Room Bar */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark">KP</div>
          <div>
            <div className="brand-title">
              <span>KILNPILOT // AGENTIC FACTORY OS</span>
              <span className="pill pill-cyan">HUMAN-IN-THE-LOOP</span>
              <span className={`pill ${market.live ? "pill-emerald" : "pill-amber"}`}>
                {market.live ? `LIVE EPEX (${market.source})` : "OFFLINE EPEX CURVE"}
              </span>
              {ot.summary.fault_count > 0 && (
                <span className="pill pill-red">{ot.summary.fault_count} OT SENSOR FAULT</span>
              )}
            </div>
            <div className="brand-sub">
              {data.plant_catalog.plant.site_name} · ISA-95 Semantic Historian + Physics-Gated Setpoint Copilot
            </div>
          </div>
        </div>

        <div className="header-actions">
          <span className="mono" style={{ fontSize: 12, color: "#94a3b8" }}>
            Clock: <strong style={{ color: "#e6edf7" }}>{state.timestamp_label} CET</strong> (Step #{state.step_idx})
          </span>
          <button className="btn" onClick={handleStepClock} disabled={busy}>
            +15m Plant Step
          </button>
        </div>
      </header>

      {/* 4 Factory Scenarios Strip */}
      <section className="scenario-bar" aria-label="Factory Floor Scenarios">
        {data.scenarios.map((sc) => (
          <button
            key={sc.id}
            className={`scenario-btn ${state.scenario_id === sc.id ? "active" : ""}`}
            onClick={() => handleScenario(sc.id)}
            disabled={busy}
          >
            <div className="scenario-top">
              <span className="scenario-tag">{sc.badge}</span>
              {state.scenario_id === sc.id && <span className="pill pill-cyan">ACTIVE</span>}
            </div>
            <div className="scenario-name">{sc.title}</div>
          </button>
        ))}
      </section>

      {/* 6 Primary Telemetry KPIs */}
      <section className="kpi-ribbon">
        <div className={`kpi-card ${state.epex_price_eur_mwh >= 120 ? "kpi-warn" : ""}`}>
          <div className="kpi-label">
            <span>DE-LU EPEX Spot</span>
            <span className="mono">{state.grid_carbon_g_kwh.toFixed(0)} gCO₂/kWh</span>
          </div>
          <div className="kpi-val">{state.epex_price_eur_mwh.toFixed(1)} €/MWh</div>
          <div className="kpi-foot">Elec cost: €{state.elec_cost_eur_h.toFixed(0)}/h</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>110 kV Plant Load</span>
            <span className="mono">JI001</span>
          </div>
          <div className="kpi-val">{state.total_power_mw.toFixed(2)} MW</div>
          <div className="kpi-foot">
            Kiln {state.kiln_aux_power_mw.toFixed(1)} · VRM-02 {state.mill_power_mw.toFixed(1)} MW
          </div>
        </div>

        <div className={`kpi-card ${pyroFault ? "kpi-alert" : state.burning_zone_temp_c < 1415 ? "kpi-warn" : ""}`}>
          <div className="kpi-label">
            <span>Burning Zone Temp</span>
            <span className="mono">{pyroFault ? "FROZEN!" : "TI402A"}</span>
          </div>
          <div className="kpi-val">{state.burning_zone_temp_c.toFixed(1)} °C</div>
          <div className="kpi-foot">
            {pyroFault
              ? `Soft-sensor est: ${ot.summary.soft_sensor_burning_zone_c.toFixed(1)} °C`
              : "Envelope: 1,420–1,465 °C"}
          </div>
        </div>

        <div className={`kpi-card ${state.backend_o2_pct < 2.15 ? "kpi-warn" : ""}`}>
          <div className="kpi-label">
            <span>Calciner Exit O₂</span>
            <span className="mono">AI108</span>
          </div>
          <div className="kpi-val">{state.backend_o2_pct.toFixed(2)} vol%</div>
          <div className="kpi-foot">Hard CO trip &lt; 1.80 vol%</div>
        </div>

        <div className={`kpi-card ${state.free_lime_pct > 1.55 ? "kpi-warn" : ""}`}>
          <div className="kpi-label">
            <span>Clinker Free-Lime</span>
            <span className="mono">QIC601</span>
          </div>
          <div className="kpi-val">{state.free_lime_pct.toFixed(2)} wt%</div>
          <div className="kpi-foot">EN 197-1 target: 0.85–1.55%</div>
        </div>

        <div className={`kpi-card ${state.nox_mg_nm3 > 450 ? "kpi-warn" : ""}`}>
          <div className="kpi-label">
            <span>Stack CEMS NOx</span>
            <span className="mono">AI501</span>
          </div>
          <div className="kpi-val">{state.nox_mg_nm3.toFixed(0)} mg/Nm³</div>
          <div className="kpi-foot">17. BImSchV interlock: 480</div>
        </div>
      </section>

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
          <button
            className={`tab-btn ${activeTab === "control" ? "active" : ""}`}
            onClick={() => setActiveTab("control")}
          >
            1. Operator Control Room &amp; Safety Gate
          </button>
          <button
            className={`tab-btn ${activeTab === "workbench" ? "active" : ""}`}
            onClick={() => setActiveTab("workbench")}
          >
            2. Day-1 FDE Workbench: OT Historian ({ot.summary.good_tags}/{ot.summary.total_tags} Good) &amp; SOPs
          </button>
          <button
            className={`tab-btn ${activeTab === "audit" ? "active" : ""}`}
            onClick={() => setActiveTab("audit")}
          >
            3. EU AI Act / ISO 27001 Audit Trail ({data.audit_trail.length})
          </button>
        </div>
        <div className="mono" style={{ fontSize: 11.5, color: "#8b9bb4" }}>
          Engine: {recommendation.engine_mode} · {recommendation.candidates_evaluated} physics rollouts in{" "}
          {recommendation.latency_ms} ms
        </div>
      </div>

      {/* TAB 1: OPERATOR CONTROL ROOM */}
      {activeTab === "control" && (
        <div className="control-grid">
          {/* Left Column: Synoptic + Charts + Operator Q&A */}
          <div>
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">ISA-95 Process Flow Synoptic — Pyroprocessing &amp; Decoupled Finish Mill</h2>
                  <div className="card-subtitle">
                    Cyan outlines highlight proposed setpoint deltas; red border flags frozen sensor lockout.
                  </div>
                </div>
                <span className="pill pill-emerald">
                  Blaine {state.blaine_cm2_g.toFixed(0)} cm²/g
                </span>
              </div>
              <SynopticFlow
                state={state}
                proposed={draftActuators}
                otPackets={ot.packets}
                softSensorTempC={ot.summary.soft_sensor_burning_zone_c}
              />
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Market Dispatch Window &amp; 4-Hour Thermodynamic Rollout</h2>
                  <div className="card-subtitle">{market.source_label}</div>
                </div>
                <span className="pill pill-cyan">
                  4h Cumulative: {liveVer.impact.four_hour_cumulative_savings_eur >= 0 ? "+" : ""}
                  €{liveVer.impact.four_hour_cumulative_savings_eur.toFixed(0)}
                </span>
              </div>
              <div className="charts-row">
                <div className="chart-box">
                  <div className="mono" style={{ fontSize: 11, color: "#94a3b8", marginBottom: 4 }}>
                    DE-LU Day-Ahead Curve (€/MWh)
                  </div>
                  <EpexMarketChart
                    slots={market.slots}
                    cursorIdx={market.cursor_idx}
                    activePrice={state.epex_price_eur_mwh}
                  />
                </div>
                <div className="chart-box">
                  <div className="mono" style={{ fontSize: 11, color: "#94a3b8", marginBottom: 4 }}>
                    4h Substation Power Trajectory (MW)
                  </div>
                  <TrajectoryChart trajectory={liveVer.trajectory_4h} />
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Ask KilnPilot — Grounded Shift Copilot Q&amp;A</h2>
                  <div className="card-subtitle">
                    Queries live OPC-UA tag health, silo buffers, and plant SOPs before answering.
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                {[
                  "Why are we adjusting VRM-02 mill throughput right now?",
                  "Is optical pyrometer TI402A healthy or locked out?",
                  "Which SOPs govern this recommendation?",
                ].map((presetQ) => (
                  <button
                    key={presetQ}
                    className="btn"
                    style={{ fontSize: 11.5, padding: "5px 9px" }}
                    onClick={() => handleAsk(presetQ)}
                    disabled={qaBusy}
                  >
                    {presetQ}
                  </button>
                ))}
              </div>
              <div className="input-row">
                <input
                  className="text-input"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="Ask about kiln O2 margin, free-lime, silo SLA, or sensor lockouts..."
                  onKeyDown={(e) => e.key === "Enter" && handleAsk()}
                />
                <button className="btn" onClick={() => handleAsk()} disabled={qaBusy}>
                  {qaBusy ? "Analyzing..." : "Ask Copilot"}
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
                    fontSize: 12.5,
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

          {/* Right Column: AI Recommendation + What-If Sliders + 7-Rule Safety Interlock Matrix */}
          <div>
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">{recommendation.headline}</h2>
                  <div className="card-subtitle">
                    Cited SOPs:{" "}
                    {recommendation.cited_sops.map((s) => (
                      <span key={s.sop_id} className="pill pill-cyan" style={{ marginRight: 5 }}>
                        {s.sop_id}
                      </span>
                    ))}
                  </div>
                </div>
                <span
                  className={`pill ${
                    liveVer.approved_to_stage
                      ? liveVer.overall_status === "VERIFIED_SAFE"
                        ? "pill-emerald"
                        : "pill-amber"
                      : "pill-red"
                  }`}
                >
                  {liveVer.passed_count}/{liveVer.total_rules} INTERLOCKS CLEAR
                </span>
              </div>

              <p style={{ margin: "6px 0 10px", color: "#cbd5e1", fontSize: 12.8 }}>{recommendation.diagnosis}</p>

              {/* Agent 4-Step Tool Execution Trace */}
              <div className="trace-list">
                {recommendation.tool_trace.map((t) => (
                  <div key={t.step} className="trace-item">
                    <span
                      className={`pill ${
                        t.status === "OK" ? "pill-emerald" : t.status === "WARN" ? "pill-amber" : "pill-red"
                      }`}
                    >
                      T{t.step}
                    </span>
                    <div>
                      <strong style={{ color: "#7dd3fc" }}>{t.tool}:</strong>{" "}
                      <span style={{ color: "#cbd5e1" }}>{t.output}</span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Impact Summary Strip */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, 1fr)",
                  gap: 8,
                  padding: "9px 11px",
                  background: "#080d16",
                  border: "1px solid #1e2b3e",
                  borderRadius: 8,
                  marginBottom: 12,
                }}
              >
                <div>
                  <div style={{ fontSize: 11, color: "#8b9bb4" }}>Net Cost Impact</div>
                  <div
                    className="mono"
                    style={{
                      fontSize: 15,
                      fontWeight: 700,
                      color: liveVer.impact.hourly_savings_eur_h >= 0 ? "#34d399" : "#fbbf24",
                    }}
                  >
                    {liveVer.impact.hourly_savings_eur_h >= 0 ? "+" : ""}
                    €{liveVer.impact.hourly_savings_eur_h.toFixed(0)}/h saved
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: "#8b9bb4" }}>Grid Power Delta</div>
                  <div className="mono" style={{ fontSize: 15, fontWeight: 700 }}>
                    {liveVer.impact.delta_power_mw > 0 ? "+" : ""}
                    {liveVer.impact.delta_power_mw.toFixed(2)} MW
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: "#8b9bb4" }}>1h Proj f-CaO / Silo</div>
                  <div className="mono" style={{ fontSize: 15, fontWeight: 700 }}>
                    {liveVer.impact.projected_1h.free_lime_pct.toFixed(2)}% ·{" "}
                    {liveVer.impact.projected_1h.cement_silo_4h_pct.toFixed(0)}%
                  </div>
                </div>
              </div>

              {/* Interactive Setpoint Table + What-If Sliders */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <strong style={{ fontSize: 12.5 }}>
                  Setpoint Vector {isCustomWhatIf ? "(Operator What-If Simulation)" : "(AI Verified Proposal)"}
                </strong>
                {isCustomWhatIf && (
                  <button className="btn" style={{ padding: "3px 8px", fontSize: 11 }} onClick={handleResetToAi}>
                    Reset to AI Proposal
                  </button>
                )}
              </div>

              <table className="sp-table">
                <thead>
                  <tr>
                    <th>PLC Tag / Loop</th>
                    <th>Current</th>
                    <th>Target</th>
                    <th>What-If Test</th>
                  </tr>
                </thead>
                <tbody>
                  {recommendation.setpoint_table.map((row) => {
                    const val = draftActuators[row.semantic_id];
                    const delta = val - row.current;
                    return (
                      <tr key={row.semantic_id}>
                        <td>
                          <div className="mono" style={{ fontSize: 11, color: "#7dd3fc" }}>
                            {row.ot_tag}
                          </div>
                          <div style={{ fontSize: 11.5, color: "#cbd5e1" }}>{row.label}</div>
                        </td>
                        <td className="mono">
                          {row.current.toFixed(1)} {row.eng_unit}
                        </td>
                        <td className="mono" style={{ fontWeight: 700, color: Math.abs(delta) > 0.05 ? "#38bdf8" : "#94a3b8" }}>
                          {val.toFixed(1)} {row.eng_unit}{" "}
                          {Math.abs(delta) > 0.05 && (
                            <span style={{ fontSize: 10.5 }}>
                              ({delta > 0 ? "+" : ""}
                              {delta.toFixed(1)})
                            </span>
                          )}
                        </td>
                        <td>
                          <input
                            type="range"
                            className="sp-slider"
                            aria-label={`What-if ${row.label}`}
                            min={row.hard_min}
                            max={row.hard_max}
                            step={row.semantic_id === "mill_throughput_tph" ? 2 : 0.5}
                            value={val}
                            onChange={(e) => handleSliderChange(row.semantic_id, parseFloat(e.target.value))}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Action Buttons */}
              <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
                <button
                  className="btn btn-approve"
                  disabled={busy || !liveVer.approved_to_stage}
                  onClick={handleApprove}
                >
                  {liveVer.approved_to_stage
                    ? "Approve & Write Verified Setpoints to PLC"
                    : "PLC Write Locked by Safety Interlock"}
                </button>
                <button className="btn btn-reject" disabled={busy} onClick={handleReject}>
                  Reject &amp; Log Operator Feedback
                </button>
              </div>
            </div>

            {/* 7-Rule Deterministic Safety Interlock Matrix */}
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Deterministic 7-Rule Physics &amp; Regulatory Interlock Gate</h2>
                  <div className="card-subtitle">
                    Hard code guardrail between AI proposals and PLC OPC-UA write commands.
                  </div>
                </div>
              </div>
              <div className="interlock-list">
                {liveVer.rules.map((r) => (
                  <div
                    key={r.rule_id}
                    className={`interlock-row ${
                      r.status === "BLOCKED" ? "blocked" : r.status === "WARN" ? "warn" : ""
                    }`}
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
                      <div className="mono" style={{ fontSize: 11, color: "#94a3b8" }}>
                        {r.measured_or_projected} · Limit: {r.limit_spec}
                      </div>
                    </div>
                    <span className="mono" style={{ fontSize: 10.5, color: "#7dd3fc" }}>
                      {r.sop_ref}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: DAY-1 FDE WORKBENCH (OT HISTORIAN & SOPS) */}
      {activeTab === "workbench" && (
        <div className="control-grid">
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">AVEVA PI / OPC-UA Historian Stream → ISA-95 Semantic Tag Mapper</h2>
                <div className="card-subtitle">
                  Rolling 8-sample variance (σ) catches frozen optical pyrometers &amp; 4–20 mA loop faults automatically.
                </div>
              </div>
              <span className={`pill ${ot.summary.fault_count > 0 ? "pill-red" : "pill-emerald"}`}>
                {ot.summary.good_tags}/{ot.summary.total_tags} TAGS HEALTHY
              </span>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Raw SCADA Tag</th>
                    <th>ISA-95 Unit / Label</th>
                    <th>Value</th>
                    <th>8-Tick Trend</th>
                    <th>Quality / σ</th>
                  </tr>
                </thead>
                <tbody>
                  {ot.packets.map((pkt) => (
                    <tr key={pkt.semantic_id}>
                      <td>
                        <div className="mono" style={{ color: "#7dd3fc", fontWeight: 600 }}>
                          {pkt.ot_tag}
                        </div>
                        <div className="mono" style={{ fontSize: 10.5, color: "#64748b" }}>
                          {pkt.opc_node}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{pkt.label}</div>
                        <div style={{ fontSize: 11, color: "#8b9bb4" }}>
                          {pkt.unit_id} · Window [{pkt.normal_min}, {pkt.normal_max}] {pkt.eng_unit}
                        </div>
                      </td>
                      <td className="mono" style={{ fontWeight: 700 }}>
                        {pkt.value} {pkt.eng_unit}
                        {pkt.soft_sensor_value !== null && (
                          <div style={{ color: "#f87171", fontSize: 10.5 }}>
                            Est: {pkt.soft_sensor_value} {pkt.eng_unit}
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
                          σ={pkt.sigma_8.toFixed(3)}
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
                  <h2 className="card-title">Unstructured Operator Shift Handover Logs</h2>
                  <div className="card-subtitle">
                    Add a live floor observation — KilnPilot immediately indexes it into SOP retrieval.
                  </div>
                </div>
              </div>
              <form onSubmit={handleAddShiftLog}>
                <div className="input-row">
                  <input
                    className="text-input"
                    style={{ maxWidth: 190 }}
                    value={shiftAuthor}
                    onChange={(e) => setShiftAuthor(e.target.value)}
                    placeholder="Operator name"
                  />
                  <select
                    className="text-input"
                    style={{ maxWidth: 165 }}
                    value={shiftArea}
                    onChange={(e) => setShiftArea(e.target.value)}
                  >
                    <option value="Pyroprocessing">Pyroprocessing</option>
                    <option value="Finish Grinding">Finish Grinding</option>
                    <option value="Instrumentation">Instrumentation</option>
                  </select>
                </div>
                <div className="input-row">
                  <input
                    className="text-input"
                    value={shiftNote}
                    onChange={(e) => setShiftNote(e.target.value)}
                    placeholder="e.g., Wet RDF pocket (~19% H2O) entering calciner from Hall-2 bunker..."
                  />
                  <button type="submit" className="btn btn-approve" disabled={busy}>
                    Ingest Shift Note
                  </button>
                </div>
              </form>

              <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
                {data.shift_logs.map((log, i) => (
                  <div
                    key={log.id ?? i}
                    style={{
                      padding: "9px 11px",
                      background: "#080d16",
                      border: "1px solid #1e2b3e",
                      borderRadius: 7,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#7dd3fc" }}>
                      <strong>{log.author}</strong>
                      <span className="mono">
                        {log.area} · {log.timestamp}
                      </span>
                    </div>
                    <div style={{ marginTop: 4, color: "#cbd5e1", fontSize: 12.3 }}>{log.note}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <h2 className="card-title">Indexed Plant Standard Operating Procedures (SOPs)</h2>
              </div>
              <div style={{ display: "grid", gap: 8 }}>
                {data.plant_catalog.sops.map((sop) => (
                  <div
                    key={sop.sop_id}
                    style={{
                      padding: "9px 11px",
                      background: "#080d16",
                      border: "1px solid #1e2b3e",
                      borderRadius: 7,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong style={{ color: "#e6edf7" }}>
                        <span className="mono" style={{ color: "#38bdf8", marginRight: 6 }}>
                          {sop.sop_id}
                        </span>
                        {sop.title}
                      </strong>
                      <span className="mono" style={{ fontSize: 11, color: "#8b9bb4" }}>
                        {sop.unit_id}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: "#cbd5e1", marginTop: 4 }}>{sop.rule_summary}</div>
                    <div className="mono" style={{ fontSize: 11, color: "#fbbf24", marginTop: 4 }}>
                      Guardrail: {sop.safety_constraint}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: GOVERNANCE & AUDIT TRAIL */}
      {activeTab === "audit" && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="card-header">
            <div>
              <h2 className="card-title">Immutable Operator &amp; Safety Interlock Audit Log (SQLite)</h2>
              <div className="card-subtitle">
                Aligned with EU AI Act Art. 14 (Human Oversight for Industrial Infrastructure) &amp; ISO/IEC 27001:2022 traceability.
              </div>
            </div>
            <span className="pill pill-emerald">ZERO CUSTOMER DATA TRAINING</span>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Event Type</th>
                  <th>Scenario</th>
                  <th>Actor</th>
                  <th>Operational Trace</th>
                </tr>
              </thead>
              <tbody>
                {data.audit_trail.map((ev) => (
                  <tr key={ev.id}>
                    <td className="mono" style={{ whiteSpace: "nowrap", color: "#8b9bb4" }}>
                      {ev.created_at}
                    </td>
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
                    <td className="mono">{ev.scenario_id}</td>
                    <td style={{ fontWeight: 600 }}>{ev.actor}</td>
                    <td style={{ color: "#cbd5e1" }}>{ev.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
