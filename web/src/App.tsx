import React, { useEffect, useRef, useState } from "react";
import { DataLineagePanel } from "./DataLineagePanel";
import { InvestigationWorkspace } from "./InvestigationWorkspace";
import { LiveTelemetryPanel } from "./LiveTelemetryPanel";
import { MultiVerticalPanel } from "./MultiVerticalPanel";
import { ReliabilityPanel } from "./ReliabilityPanel";
import {
  Actuators,
  BootstrapPayload,
  InvestigationPayload,
  QaReply,
  VerificationResult,
} from "./types";

type MainTabId = "investigation" | "reliability" | "feeds";
type FeedsSubTabId = "lineage" | "live" | "multivertical";

const FALLBACK_ACTUATORS: Actuators = {
  kiln_feed_tph: 380,
  calciner_coal_tph: 20,
  tail_fan_amps: 72,
  head_fan_amps: 54,
};

const FALLBACK_VERIFICATION: VerificationResult = {
  approved_to_stage: false,
  overall_status: "UNKNOWN",
  passed_count: 0,
  total_rules: 7,
  blocked_reasons: [],
  rules: [],
  impact: {
    delta_net_cost_eur_h: 0,
    hourly_savings_eur_h: 0,
    delta_elec_cost_eur_h: 0,
    delta_power_mw: 0,
    delta_grid_co2_kg_h: 0,
    four_hour_cumulative_savings_eur: 0,
    projected_1h: {
      free_lime_pct: 1.2,
      kiln_inlet_temp_c: 1020,
      kiln_hood_draft_pa: -240,
      net_power_mw: 8.5,
      clinker_tph: 240,
    },
  },
  trajectory_4h: [],
};

export const App: React.FC = () => {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [investigationOverride, setInvestigationOverride] =
    useState<InvestigationPayload | null>(null);
  const [activeTab, setActiveTab] = useState<MainTabId>("investigation");
  const [feedsSubTab, setFeedsSubTab] = useState<FeedsSubTabId>("lineage");

  const [draftActuators, setDraftActuators] =
    useState<Actuators>(FALLBACK_ACTUATORS);
  const [liveVer, setLiveVer] =
    useState<VerificationResult>(FALLBACK_VERIFICATION);
  const [isCustomWhatIf, setIsCustomWhatIf] = useState(false);

  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    tone: "info" | "warn" | "ok";
    text: string;
  } | null>(null);

  const [question, setQuestion] = useState("");
  const [qaReply, setQaReply] = useState<QaReply | null>(null);
  const [qaBusy, setQaBusy] = useState(false);

  const [shiftAuthor, setShiftAuthor] = useState("J. Weber (Control Room)");
  const [shiftArea, setShiftArea] = useState("Pyroprocessing");
  const [shiftNote, setShiftNote] = useState("");

  const simAbortRef = useRef<AbortController | null>(null);

  const applyBundle = (
    bundle: BootstrapPayload,
    toast?: { tone: "info" | "warn" | "ok"; text: string },
  ) => {
    setData(bundle);
    setInvestigationOverride(bundle.investigation ?? null);
    setDraftActuators(
      bundle.recommendation?.proposed_actuators ??
        bundle.state?.actuators ??
        FALLBACK_ACTUATORS,
    );
    setLiveVer(bundle.recommendation?.verification ?? FALLBACK_VERIFICATION);
    setIsCustomWhatIf(false);
    setLoadError(null);
    if (toast) {
      setBanner(toast);
    }
  };

  const loadBootstrap = async () => {
    setLoadError(null);
    try {
      const res = await fetch("/api/bootstrap");
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const bundle = (await res.json()) as BootstrapPayload;
      applyBundle(bundle);
      if (!bundle.investigation) {
        try {
          const invRes = await fetch("/api/investigation");
          if (invRes.ok) {
            const inv = (await invRes.json()) as InvestigationPayload;
            setInvestigationOverride(inv);
          }
        } catch {
          // Non-fatal: workspace handles missing investigation gracefully.
        }
      }
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "Failed to connect to KilnPilot plant gateway",
      );
    }
  };

  useEffect(() => {
    void loadBootstrap();
    return () => {
      simAbortRef.current?.abort();
    };
  }, []);

  const handleSelectScenario = async (scenarioId: string) => {
    setBusy(true);
    setQaReply(null);
    setBanner(null);
    try {
      const res = await fetch("/api/scenario", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario_id: scenarioId }),
      });
      if (!res.ok) {
        const errPayload = await res.json().catch(() => ({}));
        setBanner({
          tone: "warn",
          text:
            (errPayload as { error?: string }).error ||
            `Failed to switch scenario (HTTP ${res.status})`,
        });
        return;
      }
      const bundle = (await res.json()) as BootstrapPayload;
      applyBundle(bundle);
    } catch (err) {
      setBanner({
        tone: "warn",
        text: `Scenario switch failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStepReplay = async (minutes: number) => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch("/api/step", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ minutes }),
      });
      if (!res.ok) {
        const errPayload = await res.json().catch(() => ({}));
        setBanner({
          tone: "warn",
          text:
            (errPayload as { error?: string }).error ||
            `Step replay failed (HTTP ${res.status})`,
        });
        return;
      }
      const bundle = (await res.json()) as BootstrapPayload;
      applyBundle(bundle, {
        tone: "info",
        text: `SCADA replay stepped forward +${minutes} min to Row #${bundle.state?.scada_row_idx?.toLocaleString() ?? "—"}.`,
      });
    } catch (err) {
      setBanner({
        tone: "warn",
        text: `Step replay failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSliderChange = async (key: keyof Actuators, value: number) => {
    const next = { ...draftActuators, [key]: value };
    setDraftActuators(next);
    setIsCustomWhatIf(true);
    simAbortRef.current?.abort();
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
        const preview = (await res.json()) as {
          verification?: VerificationResult;
        };
        if (preview.verification) {
          setLiveVer(preview.verification);
        }
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setBanner({
          tone: "warn",
          text: `Simulation preview error: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  };

  const handleResetToAi = () => {
    if (!data) return;
    setDraftActuators(
      data.recommendation?.proposed_actuators ??
        data.state?.actuators ??
        FALLBACK_ACTUATORS,
    );
    setLiveVer(data.recommendation?.verification ?? FALLBACK_VERIFICATION);
    setIsCustomWhatIf(false);
  };

  const handleResetToCurrent = async () => {
    if (!data) return;
    const base = data.state?.actuators ?? FALLBACK_ACTUATORS;
    setDraftActuators(base);
    setIsCustomWhatIf(true);
    simAbortRef.current?.abort();
    const ctrl = new AbortController();
    simAbortRef.current = ctrl;
    try {
      const res = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actuators: base }),
        signal: ctrl.signal,
      });
      if (res.ok) {
        const preview = (await res.json()) as {
          verification?: VerificationResult;
        };
        if (preview.verification) {
          setLiveVer(preview.verification);
        }
      }
    } catch {
      // Ignore abort / offline preview errors cleanly
    }
  };

  const handleApprove = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actuators: draftActuators,
          operator_note: isCustomWhatIf
            ? "Operator fine-tuned What-If replay vector"
            : "Approved AI replay proposal",
        }),
      });
      const payload = (await res.json()) as BootstrapPayload & {
        verification?: VerificationResult;
        error?: string;
      };
      if (!res.ok) {
        if (payload.verification) {
          setLiveVer(payload.verification);
        }
        setBanner({
          tone: "warn",
          text: `Replay Guardrail Blocked: ${(payload.verification?.blocked_reasons || [payload.error || "Safety gate rejected"]).join("; ")}`,
        });
      } else {
        applyBundle(payload, {
          tone: "ok",
          text: "Simulated replay setpoints applied and archive stepped +15 min (Simulation Only).",
        });
      }
    } catch (err) {
      setBanner({
        tone: "warn",
        text: `Approval request failed: ${err instanceof Error ? err.message : String(err)}`,
      });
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
        body: JSON.stringify({
          reason: "Operator elected to hold current replay trajectory.",
        }),
      });
      if (res.ok) {
        const bundle = (await res.json()) as BootstrapPayload;
        applyBundle(bundle, {
          tone: "info",
          text: "Replay proposal held — decision recorded in SQLite audit trail.",
        });
      }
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
      if (res.ok) {
        setQaReply((await res.json()) as QaReply);
      }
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
        body: JSON.stringify({
          author: shiftAuthor,
          area: shiftArea,
          note: shiftNote,
        }),
      });
      if (res.ok) {
        const bundle = (await res.json()) as BootstrapPayload;
        setShiftNote("");
        applyBundle(bundle, {
          tone: "ok",
          text: "Shift handover note saved and copilot context refreshed.",
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const navTabs: Array<{ id: MainTabId; label: string }> = [
    { id: "investigation", label: "3D Plant Studio" },
    { id: "reliability", label: "Reliability" },
    { id: "feeds", label: "Data & Live Feeds" },
  ];

  const feedSubTabs: Array<{ id: FeedsSubTabId; label: string }> = [
    { id: "lineage", label: "Data Lineage & Provenance" },
    { id: "live", label: "Live Market & Plant Feeds" },
    { id: "multivertical", label: "Multi-Vertical Readiness" },
  ];

  return (
    <div className="app-shell">
      {/* Top Utility Bar */}
      <header className="top-utility-bar">
        <div className="brand-block">
          <div className="brand-mark" aria-hidden="true">
            KP
          </div>
          <div>
            <div className="brand-row">
              <span className="brand-name">KilnPilot</span>
              <span className="replay-badge">
                Simulation Replay
              </span>
            </div>
            <div className="brand-subtitle">
              Cement Kiln Energy Copilot
            </div>
          </div>
        </div>

        <nav className="primary-nav" aria-label="Primary sections">
          {navTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`primary-nav-tab ${activeTab === tab.id ? "active" : ""}`}
              aria-current={activeTab === tab.id ? "page" : undefined}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </header>

      {banner && (
        <div
          className={`toast-strip toast-${banner.tone}`}
          role="status"
          aria-live="polite"
        >
          <span>{banner.text}</span>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => setBanner(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Initial Loading / Connection Error State */}
      {!data ? (
        <main className="main-content">
          <section className="panel">
            {loadError ? (
              <div className="alert-box alert-crimson">
                <div className="alert-title">Plant Gateway Unavailable</div>
                <p className="alert-body">{loadError}</p>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ marginTop: 10 }}
                  onClick={() => void loadBootstrap()}
                >
                  Retry Connection
                </button>
              </div>
            ) : (
              <div className="loading-state">
                <div className="cell-strong">
                  Initializing KilnPilot Telemetry Workspace...
                </div>
                <p className="panel-sub" style={{ marginTop: 4 }}>
                  Loading 80,882 historical 1-minute rotary kiln SCADA observations and
                  cross-validated energy baselines.
                </p>
              </div>
            )}
          </section>
        </main>
      ) : (
        <main className="main-content">
          {/* TAB 1: INVESTIGATION */}
          {activeTab === "investigation" && (
            <InvestigationWorkspace
              data={data}
              investigation={data.investigation ?? investigationOverride}
              draftActuators={draftActuators}
              liveVer={liveVer}
              isCustomWhatIf={isCustomWhatIf}
              busy={busy}
              qaBusy={qaBusy}
              qaReply={qaReply}
              question={question}
              onQuestionChange={setQuestion}
              onSelectScenario={handleSelectScenario}
              onStepReplay={handleStepReplay}
              onSliderChange={handleSliderChange}
              onResetToAi={handleResetToAi}
              onResetToCurrent={() => void handleResetToCurrent()}
              onApprove={handleApprove}
              onReject={handleReject}
              onAsk={handleAsk}
              onOpenTab={setActiveTab}
            />
          )}

          {/* TAB 2: RELIABILITY & EVALUATION */}
          {activeTab === "reliability" && (
            <ReliabilityPanel
              modelEvaluation={data.model_evaluation}
              modelValidation={data.real_data_provenance?.model_validation}
              kilnEligibleActiveRows={
                data.real_data_provenance?.kiln_eligible_active_rows
              }
              kilnSampledModelRows={
                data.real_data_provenance?.kiln_sampled_model_rows
              }
            />
          )}

          {/* TAB 3: DATA & LIVE FEEDS */}
          {activeTab === "feeds" && (
            <div className="workspace-stack">
              <section className="panel feeds-header-panel">
                <div className="panel-head">
                  <div>
                    <h1 className="exec-headline" style={{ fontSize: 20 }}>
                      Data Lineage, Live Feeds &amp; Multi-Vertical Readiness
                    </h1>
                    <p className="panel-sub">
                      Strict separation between historical 2024 SCADA archives, official German
                      registers (MaStR &amp; 17. BImSchV), and live European grid telemetry.
                    </p>
                  </div>
                </div>

                <div className="subtabs-bar" role="tablist" aria-label="Data and live feed views">
                  {feedSubTabs.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      role="tab"
                      aria-selected={feedsSubTab === sub.id}
                      className={`subtab-btn ${feedsSubTab === sub.id ? "active" : ""}`}
                      onClick={() => setFeedsSubTab(sub.id)}
                    >
                      {sub.label}
                    </button>
                  ))}
                </div>
              </section>

              {feedsSubTab === "lineage" && (
                <div className="workspace-stack">
                  <div className="legacy-dark-viewport">
                    <DataLineagePanel
                      dataLineage={data.data_lineage}
                      modelValidation={data.real_data_provenance?.model_validation}
                      kilnEligibleActiveRows={
                        data.real_data_provenance?.kiln_eligible_active_rows
                      }
                      kilnSampledModelRows={
                        data.real_data_provenance?.kiln_sampled_model_rows
                      }
                    />
                  </div>

                  {/* Companion Shift Notes & Audit Trail in crisp B2B surface */}
                  <div className="two-col-grid">
                    <section className="panel">
                      <div className="panel-head">
                        <div>
                          <h2 className="panel-title">Operator Shift Handover Notes</h2>
                          <p className="panel-sub">
                            Ingested into diagnostic memory for subsequent evaluations.
                          </p>
                        </div>
                      </div>
                      <form onSubmit={handleAddShiftLog} className="shift-form">
                        <div className="shift-inputs-row">
                          <input
                            type="text"
                            className="text-field"
                            value={shiftAuthor}
                            onChange={(e) => setShiftAuthor(e.target.value)}
                            aria-label="Shift author"
                          />
                          <select
                            className="text-field"
                            value={shiftArea}
                            onChange={(e) => setShiftArea(e.target.value)}
                            aria-label="Plant area"
                          >
                            <option value="Pyroprocessing">Pyroprocessing</option>
                            <option value="Draft & Exhaust">Draft &amp; Exhaust</option>
                            <option value="Instrumentation">Instrumentation</option>
                          </select>
                        </div>
                        <div className="shift-inputs-row">
                          <input
                            type="text"
                            className="text-field"
                            value={shiftNote}
                            onChange={(e) => setShiftNote(e.target.value)}
                            placeholder="Record handover observation..."
                            aria-label="Shift note"
                          />
                          <button
                            type="submit"
                            className="btn btn-primary btn-sm"
                            disabled={busy || !shiftNote.trim()}
                          >
                            Save Note
                          </button>
                        </div>
                      </form>
                      <div className="shift-log-list">
                        {(data.shift_logs ?? []).map((log, i) => (
                          <div key={log.id ?? i} className="shift-log-item">
                            <div className="shift-log-meta">
                              <strong>{log.author}</strong>
                              <span className="mono">
                                {log.area} · {log.timestamp}
                              </span>
                            </div>
                            <div className="shift-log-note">{log.note}</div>
                          </div>
                        ))}
                      </div>
                    </section>

                    <section className="panel">
                      <div className="panel-head">
                        <div>
                          <h2 className="panel-title">
                            Replay Audit Trail ({data.audit_trail?.length ?? 0})
                          </h2>
                          <p className="panel-sub">
                            Persistent SQLite event ledger of replay scenarios, approvals, and blocks.
                          </p>
                        </div>
                      </div>
                      <div className="table-scroll">
                        <table className="eng-table">
                          <thead>
                            <tr>
                              <th>Timestamp</th>
                              <th>Event</th>
                              <th>Actor</th>
                              <th>Summary</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(data.audit_trail ?? []).slice(0, 12).map((ev) => (
                              <tr key={ev.id}>
                                <td className="mono num" style={{ whiteSpace: "nowrap" }}>
                                  {ev.created_at}
                                </td>
                                <td>
                                  <span
                                    className={`status-pill ${
                                      ev.event_type === "PROPOSAL_APPROVED"
                                        ? "status-teal"
                                        : ev.event_type === "INTERLOCK_BLOCKED" ||
                                            ev.event_type === "PROPOSAL_REJECTED"
                                          ? "status-crimson"
                                          : "status-slate"
                                    }`}
                                  >
                                    {ev.event_type}
                                  </span>
                                </td>
                                <td>{ev.actor}</td>
                                <td className="cell-wrap">{ev.summary}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  </div>
                </div>
              )}

              {feedsSubTab === "live" && (
                <div className="legacy-dark-viewport">
                  <LiveTelemetryPanel />
                </div>
              )}

              {feedsSubTab === "multivertical" && (
                <div className="legacy-dark-viewport">
                  <MultiVerticalPanel data={data.multi_vertical} />
                </div>
              )}
            </div>
          )}
        </main>
      )}
    </div>
  );
};

export default App;
