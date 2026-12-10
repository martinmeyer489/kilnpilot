import React, { useEffect, useRef, useState } from "react";
import { EpexMarketChart, MiniSparkline, RealHistorianChart, TrajectoryChart } from "./Charts";
import { MultiVerticalPanel } from "./MultiVerticalPanel";
import { SynopticFlow } from "./SynopticFlow";
import { Actuators, BootstrapPayload, VerificationResult } from "./types";

type TabId = "control" | "workbench" | "multivertical" | "provenance";

export const App: React.FC = () => {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>("control");
  const [draftActuators, setDraftActuators] = useState<Actuators | null>(null);
  const [liveVer, setLiveVer] = useState<VerificationResult | null>(null);
  const [isCustomWhatIf, setIsCustomWhatIf] = useState(false);
  const [seekInput, setSeekInput] = useState<number>(43894);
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
      applyBundle(bundle, `Jumped to real SCADA Row #${bundle.state.scada_row_idx} (${bundle.state.scada_timestamp}).`);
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
        setBanner(`DCS Write Blocked by Safety Gate: ${(payload.verification?.blocked_reasons || []).join("; ")}`);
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

  if (!data || !draftActuators || !liveVer) {
    return (
      <div className="app-shell">
        <div className="card mono">Loading 80,882 real 1-min rotary kiln SCADA rows &amp; fitting empirical Ridge ARX models...</div>
      </div>
    );
  }

  const { state, recommendation, ot, market, real_data_provenance: prov } = data;
  const weather = prov.ruedersdorf_live.weather;
  const efue = prov.ruedersdorf_live.efue_cems;
  const mastr = prov.ruedersdorf_live.mastr;

  return (
    <div className="app-shell">
      {/* Top Industrial Control Room Header */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark">KP</div>
          <div>
            <div className="brand-title">
              <span>KILNPILOT // REAL-DATA AGENTIC FACTORY OS</span>
              <span className="pill pill-cyan">{prov.kiln_scada_rows.toLocaleString()} REAL 1-MIN KILN ROWS</span>
              <span className={`pill ${market.live ? "pill-emerald" : "pill-amber"}`}>
                {market.live ? `LIVE EPEX (${market.source})` : "EPEX CURVE"}
              </span>
              {weather.live && <span className="pill pill-emerald">LIVE RÜDERSDORF {weather.temperature_c}°C</span>}
              {ot.summary.fault_count > 0 && (
                <span className="pill pill-red">{ot.summary.fault_count} REAL OT SENSOR FAULTS</span>
              )}
            </div>
            <div className="brand-sub">
              20-Tag Rotary Kiln SCADA Archive ({prov.kiln_time_range}) + 35,040 Substation 15m Records + CEMEX Rüdersdorf MaStR &amp; eFÜ CEMS
            </div>
          </div>
        </div>

        <div className="header-actions">
          <span className="mono" style={{ fontSize: 11.8, color: "#94a3b8" }}>
            Row <strong style={{ color: "#38bdf8" }}>#{state.scada_row_idx.toLocaleString()}</strong> ·{" "}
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

      {/* 4 Genuine Recorded Factory Episodes Strip */}
      <section className="scenario-bar" aria-label="Real Recorded Factory Episodes">
        {data.scenarios.map((sc) => (
          <button
            key={sc.id}
            className={`scenario-btn ${state.scenario_id === sc.id && state.scada_row_idx === sc.scada_row_idx ? "active" : ""}`}
            onClick={() => handleScenario(sc.id)}
            disabled={busy}
          >
            <div className="scenario-top">
              <span className="scenario-tag">{sc.badge}</span>
              <span className="mono" style={{ fontSize: 10, color: "#94a3b8" }}>
                CSV #{sc.scada_row_idx}
              </span>
            </div>
            <div className="scenario-name">{sc.title}</div>
          </button>
        ))}
      </section>

      {/* 6 Primary Real-Sensor Telemetry KPIs */}
      <section className="kpi-ribbon">
        <div className={`kpi-card ${state.free_lime_pct > 1.85 || state.free_lime_pct === 0 ? "kpi-alert" : state.free_lime_pct > 1.55 ? "kpi-warn" : ""}`}>
          <div className="kpi-label">
            <span>AutoLab Free-Lime</span>
            <span className="mono">f_CaO</span>
          </div>
          <div className="kpi-val">{state.free_lime_pct === 0 ? "0.00 [DROP]" : `${state.free_lime_pct.toFixed(2)} wt%`}</div>
          <div className="kpi-foot">EN 197-1 ceiling: 1.85 wt%</div>
        </div>

        <div className={`kpi-card ${state.kiln_hood_draft_pa > -130 ? "kpi-alert" : state.kiln_hood_draft_pa > -195 ? "kpi-warn" : ""}`}>
          <div className="kpi-label">
            <span>Kiln Inlet Draft</span>
            <span className="mono">窑尾负压</span>
          </div>
          <div className="kpi-val">{state.kiln_hood_draft_pa.toFixed(1)} Pa</div>
          <div className="kpi-foot">Blowback guard &lt;= -110 Pa</div>
        </div>

        <div className={`kpi-card ${ot.packets.find((p) => p.semantic_id === "secondary_air_temp_c")?.status === "FROZEN" ? "kpi-alert" : ""}`}>
          <div className="kpi-label">
            <span>Secondary Air Temp</span>
            <span className="mono">
              {ot.packets.find((p) => p.semantic_id === "secondary_air_temp_c")?.status === "FROZEN" ? "FROZEN!" : "二次风温"}
            </span>
          </div>
          <div className="kpi-val">{state.secondary_air_temp_c.toFixed(1)} °C</div>
          <div className="kpi-foot">
            {ot.packets.find((p) => p.semantic_id === "secondary_air_temp_c")?.status === "FROZEN"
              ? `Soft-sensor: ${state.effective_secondary_air_c.toFixed(1)} °C`
              : `Kiln Inlet: ${state.kiln_inlet_temp_c.toFixed(0)} °C`}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Raw Meal &amp; Drive</span>
            <span className="mono">喂料 / 窑电流</span>
          </div>
          <div className="kpi-val">{state.actuators.kiln_feed_tph.toFixed(1)} t/h</div>
          <div className="kpi-foot">
            Drive {state.kiln_drive_amps.toFixed(0)} A · Coal {state.actuators.calciner_coal_tph.toFixed(2)} t/h
          </div>
        </div>

        <div className={`kpi-card ${state.kiln_unit_power_kwh_t === 0 ? "kpi-warn" : ""}`}>
          <div className="kpi-label">
            <span>Net Kiln Grid Load</span>
            <span className="mono">−{state.orc_waste_heat_mw} MW ORC</span>
          </div>
          <div className="kpi-val">{state.net_grid_power_mw.toFixed(2)} MW</div>
          <div className="kpi-foot">
            {state.kiln_unit_power_kwh_t === 0
              ? `0.00 dropout → Est ${state.effective_unit_power_kwh_t} kWh/t`
              : `Measured ${state.kiln_unit_power_kwh_t.toFixed(2)} kWh/t`}
          </div>
        </div>

        <div className={`kpi-card ${state.epex_price_eur_mwh >= 150 ? "kpi-warn" : ""}`}>
          <div className="kpi-label">
            <span>Live DE-LU EPEX</span>
            <span className="mono">{state.grid_carbon_g_kwh.toFixed(0)} gCO₂/kWh</span>
          </div>
          <div className="kpi-val">{state.epex_price_eur_mwh.toFixed(1)} €/MWh</div>
          <div className="kpi-foot">Elec €{state.elec_cost_eur_h.toFixed(0)}/h · RH {weather.humidity_pct.toFixed(0)}%</div>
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
          <button className={`tab-btn ${activeTab === "control" ? "active" : ""}`} onClick={() => setActiveTab("control")}>
            1. Cement Kiln Control Room
          </button>
          <button className={`tab-btn ${activeTab === "workbench" ? "active" : ""}`} onClick={() => setActiveTab("workbench")}>
            2. FDE Workbench: 20 Kiln Tags ({ot.summary.good_tags}/20 Good) &amp; System-ID
          </button>
          <button className={`tab-btn ${activeTab === "multivertical" ? "active" : ""}`} onClick={() => setActiveTab("multivertical")}>
            3. Multi-Vertical OS (Paper Mill 18.4k + Steel 110kV 35k)
          </button>
          <button className={`tab-btn ${activeTab === "provenance" ? "active" : ""}`} onClick={() => setActiveTab("provenance")}>
            4. German Registers (MaStR · eFÜ · 52 Plants) &amp; Audit
          </button>
        </div>
        <div className="mono" style={{ fontSize: 11.3, color: "#8b9bb4" }}>
          {recommendation.engine_mode} · Holdout R²(f-CaO)={prov.model_validation.fcao_arx15.test_r2.toFixed(3)} · {recommendation.latency_ms} ms
        </div>
      </div>

      {/* TAB 1: OPERATOR CONTROL ROOM */}
      {activeTab === "control" && (
        <div className="control-grid">
          <div>
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Real 20-Tag Pyroprocessing Synoptic — Row #{state.scada_row_idx} ({state.scada_timestamp})</h2>
                  <div className="card-subtitle">
                    Hydrated directly from raw 1-minute DCS historian archive + MaStR 1.20 MW ORC waste-heat offset.
                  </div>
                </div>
                <span className="pill pill-emerald">
                  Coal {state.effective_std_coal_kgce_t.toFixed(1)} kgce/t
                </span>
              </div>
              <SynopticFlow state={state} proposed={draftActuators} otPackets={ot.packets} />
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Trailing 60m Real SCADA Telemetry &amp; 4h Empirical ARX Rollout</h2>
                  <div className="card-subtitle">
                    Left: actual recorded 1-min draft leading into {state.scada_timestamp} · Right: Ridge ARX f-CaO forecast.
                  </div>
                </div>
              </div>
              <div className="charts-row">
                <div className="chart-box">
                  <div className="mono" style={{ fontSize: 11, color: "#94a3b8", marginBottom: 4 }}>
                    Recorded 60-Min Kiln Draft (Pa)
                  </div>
                  <RealHistorianChart history={data.real_history_60m} />
                </div>
                <div className="chart-box">
                  <div className="mono" style={{ fontSize: 11, color: "#94a3b8", marginBottom: 4 }}>
                    4h ARX Clinker f-CaO Forecast (wt%)
                  </div>
                  <TrajectoryChart trajectory={liveVer.trajectory_4h} />
                </div>
              </div>
              <div className="chart-box" style={{ marginTop: 10 }}>
                <div className="mono" style={{ fontSize: 11, color: "#94a3b8", marginBottom: 4 }}>
                  {market.source_label}
                </div>
                <EpexMarketChart slots={market.slots} cursorIdx={market.cursor_idx} activePrice={state.epex_price_eur_mwh} />
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Ask KilnPilot — Grounded Real-SCADA Shift Q&amp;A</h2>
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
                  placeholder="Ask about Row # sensor faults, f-CaO ARX R², draft recovery, or eFÜ limits..."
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

          {/* Right Column: Recommendation + 4 Real DCS Actuators + 7-Rule Safety Gate */}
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

              <p style={{ margin: "6px 0 10px", color: "#cbd5e1", fontSize: 12.7 }}>{recommendation.diagnosis}</p>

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
                  <div style={{ fontSize: 11, color: "#8b9bb4" }}>1h ARX f-CaO</div>
                  <div className="mono" style={{ fontSize: 15, fontWeight: 700, color: "#34d399" }}>
                    {state.free_lime_pct.toFixed(2)} → {liveVer.impact.projected_1h.free_lime_pct.toFixed(2)} wt%
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: "#8b9bb4" }}>1h ARX Hood Draft</div>
                  <div className="mono" style={{ fontSize: 15, fontWeight: 700 }}>
                    {liveVer.impact.projected_1h.kiln_hood_draft_pa.toFixed(0)} Pa
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: "#8b9bb4" }}>Operating Cost Δ</div>
                  <div className="mono" style={{ fontSize: 15, fontWeight: 700, color: "#7dd3fc" }}>
                    {liveVer.impact.delta_net_cost_eur_h > 0 ? "+" : ""}
                    {liveVer.impact.delta_net_cost_eur_h.toFixed(0)} €/h
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <strong style={{ fontSize: 12.4 }}>
                  4 Real DCS Actuator Loops {isCustomWhatIf ? "(Operator What-If Test)" : "(AI Verified Target)"}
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
                    <th>DCS Tag / Raw Column</th>
                    <th>Measured</th>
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
                            {row.ot_tag} · <span style={{ color: "#94a3b8" }}>{row.raw_column}</span>
                          </div>
                          <div style={{ fontSize: 11.4, color: "#cbd5e1" }}>{row.label}</div>
                        </td>
                        <td className="mono">
                          {row.current.toFixed(2)} {row.eng_unit}
                        </td>
                        <td className="mono" style={{ fontWeight: 700, color: Math.abs(delta) > 0.05 ? "#38bdf8" : "#94a3b8" }}>
                          {val.toFixed(2)} {row.eng_unit}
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

              <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
                <button
                  className="btn btn-approve"
                  disabled={busy || !liveVer.approved_to_stage}
                  onClick={handleApprove}
                >
                  {liveVer.approved_to_stage
                    ? "Approve & Write Verified Setpoints to DCS"
                    : "DCS Write Locked by Safety Interlock"}
                </button>
                <button className="btn btn-reject" disabled={busy} onClick={handleReject}>
                  Reject &amp; Log Operator Feedback
                </button>
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Deterministic 7-Rule Safety, Draft &amp; EN 197-1 Interlock Gate</h2>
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

      {/* TAB 2: FDE WORKBENCH (20 REAL SCADA TAGS & EMPIRICAL SYSTEM-ID) */}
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
                  <h2 className="card-title">Empirical Ridge System-ID Validation ({prov.kiln_clean_train_rows.toLocaleString()} Active Rows)</h2>
                  <div className="card-subtitle">
                    Trained at startup on first 80% of clean 2024 SCADA archive; evaluated on chronological 20% holdout.
                  </div>
                </div>
              </div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Empirical Model</th>
                    <th>Train / Test Rows</th>
                    <th>Holdout MAE</th>
                    <th>Holdout RMSE</th>
                    <th>R²</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(prov.model_validation).map(([name, m]) => (
                    <tr key={name}>
                      <td className="mono" style={{ color: "#7dd3fc" }}>{name}</td>
                      <td className="mono">{m.train_rows} / {m.test_rows}</td>
                      <td className="mono">{m.test_mae}</td>
                      <td className="mono">{m.test_rmse}</td>
                      <td className="mono" style={{ fontWeight: 700, color: m.test_r2 > 0.5 ? "#34d399" : "#cbd5e1" }}>
                        {m.test_r2.toFixed(3)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card">
              <div className="card-header">
                <h2 className="card-title">Operator Shift Handover Memory &amp; Plant SOPs</h2>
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

      {/* TAB 3: MULTI-VERTICAL AGENTIC FACTORY OS (PULP & PAPER + 110 KV STEEL SUBSTATION) */}
      {activeTab === "multivertical" && (
        <div style={{ marginTop: 12 }}>
          <MultiVerticalPanel data={data.multi_vertical} />
        </div>
      )}

      {/* TAB 4: REAL DATA PROVENANCE, SUBSTATION 15M, OXFORD 52 PLANTS & AUDIT */}
      {activeTab === "provenance" && (
        <div className="control-grid">
          <div>
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">CEMEX Rüdersdorf Live eFÜ CEMS &amp; MaStR Registry ({mastr.target_operator_abr})</h2>
                  <div className="card-subtitle">
                    Official 17. BImSchV daily limits + registered Bundesnetzagentur MaStR waste-heat ORC generators.
                  </div>
                </div>
                <span className={`pill ${efue.live_reachable ? "pill-emerald" : "pill-amber"}`}>
                  {efue.live_reachable ? `eFÜ PNG LIVE (${efue.png_dimensions})` : "17. BImSchV"}
                </span>
              </div>
              <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 8 }}>
                eFÜ OT Quirk: {efue.quirk_note} {efue.sha256_12 ? `(SHA-256: ${efue.sha256_12}, ${efue.payload_bytes} B)` : ""}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
                {efue.limits_17_bimschv.map((lim) => (
                  <span key={lim.component} className="pill pill-cyan">
                    {lim.component}: &lt;= {lim.daily_limit} {lim.unit}
                  </span>
                ))}
              </div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>MaStR Nr.</th>
                    <th>Unit Name</th>
                    <th>Operator (15562 Rüdersdorf)</th>
                    <th>Net MW</th>
                    <th>In Operation</th>
                  </tr>
                </thead>
                <tbody>
                  {mastr.units.slice(0, 8).map((u) => (
                    <tr key={u.mastr_nr}>
                      <td className="mono" style={{ color: "#7dd3fc" }}>{u.mastr_nr}</td>
                      <td>{u.name} ({u.subtype})</td>
                      <td>{u.operator}</td>
                      <td className="mono">{u.netto_mw} MW</td>
                      <td className="mono">{u.commissioned}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Real 15-Min Industrial Substation Smart-Meter SCADA ({prov.substation_15m.row_count.toLocaleString()} Rows)</h2>
                  <div className="card-subtitle">{prov.substation_15m.dataset}</div>
                </div>
              </div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Load Regime</th>
                    <th>15-Min Intervals</th>
                    <th>Avg Usage (kWh/15m)</th>
                    <th>Peak (kWh/15m)</th>
                    <th>Avg Power Factor</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(prov.substation_15m.by_load_type).map(([lt, s]) => (
                    <tr key={lt}>
                      <td className="mono" style={{ color: "#34d399", fontWeight: 700 }}>{lt}</td>
                      <td className="mono">{s.intervals_15m.toLocaleString()}</td>
                      <td className="mono">{s.avg_kwh_15m}</td>
                      <td className="mono">{s.max_kwh_15m}</td>
                      <td className="mono">{s.avg_power_factor_pct}%</td>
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
                  <h2 className="card-title">Oxford SFI German Cement Asset Registry ({prov.german_cement_plants.count} Operating/Grinding Sites)</h2>
                  <div className="card-subtitle">{prov.german_cement_plants.source}</div>
                </div>
              </div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Asset UID</th>
                    <th>Site / State</th>
                    <th>Type</th>
                    <th>Capacity</th>
                    <th>Owner</th>
                  </tr>
                </thead>
                <tbody>
                  {prov.german_cement_plants.featured.map((p) => (
                    <tr key={p.uid}>
                      <td className="mono" style={{ color: "#7dd3fc" }}>{p.uid}</td>
                      <td>{p.city} ({p.state})</td>
                      <td>{p.plant_type} {p.production_type !== "n/a" ? `· ${p.production_type}` : ""}</td>
                      <td className="mono">{p.capacity_mtpa ? `${p.capacity_mtpa} Mt/yr` : "—"}</td>
                      <td>{p.owner_name}</td>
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
