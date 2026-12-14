import React, { useEffect, useMemo, useState } from "react";
import {
  BeforeAfterImpactChart,
  EnergyAnomalyChart,
  OutputVsDriversChart,
} from "./EnergyCharts";
import { Kiln3DScene } from "./Kiln3DScene";
import { SynopticFlow } from "./SynopticFlow";
import {
  Actuators,
  BootstrapPayload,
  InvestigationCategory,
  InvestigationPayload,
  QaReply,
  VerificationResult,
} from "./types";

export type InvestigationStepId =
  | "overview"
  | "detect"
  | "diagnose"
  | "recommend"
  | "impact";

const STEPS: Array<{ id: InvestigationStepId; num: number; label: string }> = [
  { id: "overview", num: 1, label: "Overview" },
  { id: "detect", num: 2, label: "Detect" },
  { id: "diagnose", num: 3, label: "Diagnose" },
  { id: "recommend", num: 4, label: "Recommend" },
  { id: "impact", num: 5, label: "Impact" },
];

const NON_SIL_DISCLAIMER =
  "Deterministic application-level software guardrails for historical SCADA replay simulation only — not a certified SIL / IEC 61508 plant safety system.";

const CATEGORY_LABELS: Record<InvestigationCategory, string> = {
  thermal_energy_excess: "Thermal Energy Excess",
  sensor_fault_missing_data: "Sensor Fault / Missing Data",
  conflicting_measurements: "Conflicting Measurements",
  quality_or_draft_excursion: "Quality / Draft Excursion",
  unknown_incident: "Unknown Incident",
  normal_operation: "Normal Operation",
};

const UNIT_LABELS: Record<string, string> = {
  "PREHEATER-C2-C4": "Preheater Tower & Raw Meal Feed",
  "CALCINER-01": "Inline Calciner & Tail Exhaust Fan",
  "KILN-01": "Rotary Kiln Drum & Main Burner",
  "COOLER-ORC-01": "Grate Cooler, AutoLab & ORC Grid",
};

function safeNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeOriginBadge(raw?: string): {
  label: "Measured" | "Calculated" | "Simulated";
  className: string;
} {
  const s = (raw || "").toLowerCase();
  if (
    s.includes("sim") ||
    s.includes("model") ||
    s.includes("forecast") ||
    s.includes("gbdt") ||
    s.includes("arx") ||
    s.includes("ridge")
  ) {
    return { label: "Simulated", className: "origin-pill origin-simulated" };
  }
  if (s.includes("calc") || s.includes("derived") || s.includes("formula")) {
    return { label: "Calculated", className: "origin-pill origin-calculated" };
  }
  return { label: "Measured", className: "origin-pill origin-measured" };
}

function severityPillClass(sev?: string): string {
  const s = (sev || "").toLowerCase();
  if (s === "high" || s === "critical") return "status-pill status-crimson";
  if (s === "medium" || s === "warn" || s === "warning")
    return "status-pill status-amber";
  return "status-pill status-teal";
}

function guardrailOverallMeta(status?: string): {
  label: string;
  className: string;
} {
  const u = (status || "").toUpperCase();
  if (u === "ALL_GUARDRAILS_PASSED" || u === "VERIFIED_SAFE") {
    return {
      label: "ALL_GUARDRAILS_PASSED",
      className: "status-pill status-teal",
    };
  }
  if (u === "PASS_WITH_WARNINGS") {
    return {
      label: "PASS_WITH_WARNINGS",
      className: "status-pill status-amber",
    };
  }
  if (u === "BLOCKED") {
    return { label: "BLOCKED", className: "status-pill status-crimson" };
  }
  return {
    label: status || "UNKNOWN",
    className: "status-pill status-slate",
  };
}

function stageStatusClass(status?: string): string {
  const u = (status || "").toUpperCase();
  if (u.includes("BLOCK") || u.includes("FAIL") || u.includes("ERR")) {
    return "status-pill status-crimson";
  }
  if (
    u.includes("WARN") ||
    u.includes("HOLD") ||
    u.includes("ANOM") ||
    u.includes("PARTIAL") ||
    u.includes("CAUTION")
  ) {
    return "status-pill status-amber";
  }
  if (u.includes("OK") || u.includes("PASS") || u.includes("DONE") || u.includes("COMPLETE")) {
    return "status-pill status-teal";
  }
  return "status-pill status-slate";
}

function likelihoodClass(likelihood?: string): string {
  const s = (likelihood || "").toLowerCase();
  if (s.includes("high") || s.includes("primary")) {
    return "status-pill status-crimson";
  }
  if (s.includes("med")) return "status-pill status-amber";
  return "status-pill status-slate";
}

function shortScenarioLabel(sc: {
  id: string;
  scada_row_idx: number;
  title: string;
}): string {
  const idLow = (sc.id || "").toLowerCase();
  const titleLow = (sc.title || "").toLowerCase();
  const rowStr = safeNum(sc.scada_row_idx).toLocaleString();
  if (sc.scada_row_idx === 56850 || idLow.includes("56850") || titleLow.includes("energy drift")) {
    return `Energy Drift #${rowStr}`;
  }
  if (idLow.includes("fcao") || sc.scada_row_idx === 43894) {
    return `Free-Lime Breach #${rowStr}`;
  }
  if (idLow.includes("frozen") || sc.scada_row_idx === 2905) {
    return `Frozen Sensor #${rowStr}`;
  }
  if (idLow.includes("draft") || sc.scada_row_idx === 50989) {
    return `Draft Collapse #${rowStr}`;
  }
  if (idLow.includes("peak") || idLow.includes("benchmark") || sc.scada_row_idx === 13216) {
    return `Optimal Benchmark #${rowStr}`;
  }
  return `${(sc.title || sc.id || "").replace(/^\d+\.\s*/, "").slice(0, 32)} #${rowStr}`;
}

export interface InvestigationWorkspaceProps {
  data: BootstrapPayload;
  investigation?: InvestigationPayload | null;
  draftActuators: Actuators;
  liveVer: VerificationResult;
  isCustomWhatIf: boolean;
  busy: boolean;
  qaBusy: boolean;
  qaReply: QaReply | null;
  question: string;
  onQuestionChange: (q: string) => void;
  onSelectScenario: (scenarioId: string) => void;
  onStepReplay: (minutes: number) => void;
  onSliderChange: (key: keyof Actuators, val: number) => void;
  onResetToAi: () => void;
  onApprove: () => void;
  onReject: () => void;
  onAsk: (q?: string) => void;
  onOpenTab: (tab: "investigation" | "reliability" | "feeds") => void;
}

export const InvestigationWorkspace: React.FC<InvestigationWorkspaceProps> = ({
  data,
  investigation,
  draftActuators,
  liveVer,
  isCustomWhatIf,
  busy,
  qaBusy,
  qaReply,
  question,
  onQuestionChange,
  onSelectScenario,
  onStepReplay,
  onSliderChange,
  onResetToAi,
  onApprove,
  onReject,
  onAsk,
  onOpenTab,
}) => {
  const inv = investigation ?? data?.investigation ?? null;

  const [activeStep, setActiveStep] = useState<InvestigationStepId>("overview");
  const [visitedSteps, setVisitedSteps] = useState<Record<InvestigationStepId, boolean>>({
    overview: true,
    detect: false,
    diagnose: false,
    recommend: false,
    impact: false,
  });
  const [showPlantTwin, setShowPlantTwin] = useState(false);
  const [twinMode, setTwinMode] = useState<"3d" | "2d">("3d");
  const [selectedUnit, setSelectedUnit] = useState<string>("KILN-01");
  const [chartHoverIdx, setChartHoverIdx] = useState<number | null>(null);

  // Sensitivity explorer state (initialized from backend assumptions)
  const assumptions = inv?.impact?.assumptions;
  const [sensHours, setSensHours] = useState<number>(
    clamp(safeNum(assumptions?.operating_hours_per_year, 7500), 4000, 8760),
  );
  const [sensFuelEurGj, setSensFuelEurGj] = useState<number>(
    clamp(safeNum(assumptions?.thermal_fuel_eur_per_gj, 5.2), 3.0, 10.0),
  );
  const [sensEtsEurT, setSensEtsEurT] = useState<number>(
    clamp(safeNum(assumptions?.ets_carbon_eur_per_t, 68), 30, 120),
  );

  useEffect(() => {
    if (!assumptions) return;
    setSensHours(
      clamp(safeNum(assumptions.operating_hours_per_year, 7500), 4000, 8760),
    );
    setSensFuelEurGj(
      clamp(safeNum(assumptions.thermal_fuel_eur_per_gj, 5.2), 3.0, 10.0),
    );
    setSensEtsEurT(
      clamp(safeNum(assumptions.ets_carbon_eur_per_t, 68), 30, 120),
    );
  }, [
    inv?.scenario_id,
    assumptions?.operating_hours_per_year,
    assumptions?.thermal_fuel_eur_per_gj,
    assumptions?.ets_carbon_eur_per_t,
  ]);

  // Reset step to Overview when scenario switches
  useEffect(() => {
    setActiveStep("overview");
    setVisitedSteps({
      overview: true,
      detect: false,
      diagnose: false,
      recommend: false,
      impact: false,
    });
    setChartHoverIdx(null);
  }, [data?.state?.scenario_id]);

  // Keep unit focus aligned with scenario context when twin is inspected
  useEffect(() => {
    const sid = data?.state?.scenario_id || "";
    if (sid.includes("frozen") || sid.includes("fcao")) {
      setSelectedUnit("COOLER-ORC-01");
    } else if (sid.includes("draft")) {
      setSelectedUnit("CALCINER-01");
    } else {
      setSelectedUnit("KILN-01");
    }
  }, [data?.state?.scenario_id]);

  const orderedScenarios = useMemo(() => {
    const list = Array.isArray(data?.scenarios) ? [...data.scenarios] : [];
    list.sort((a, b) => {
      const aIsDrift =
        a.scada_row_idx === 56850 ||
        a.id.toLowerCase().includes("56850") ||
        a.title.toLowerCase().includes("energy drift");
      const bIsDrift =
        b.scada_row_idx === 56850 ||
        b.id.toLowerCase().includes("56850") ||
        b.title.toLowerCase().includes("energy drift");
      if (aIsDrift && !bIsDrift) return -1;
      if (!aIsDrift && bIsDrift) return 1;
      return 0;
    });
    return list;
  }, [data?.scenarios]);

  const unitPackets = useMemo(() => {
    const packets = data?.ot?.packets ?? [];
    return packets.filter((p) => p.unit_id === selectedUnit);
  }, [data?.ot?.packets, selectedUnit]);

  const goToStep = (step: InvestigationStepId) => {
    setActiveStep(step);
    setVisitedSteps((prev) => ({ ...prev, [step]: true }));
  };

  const activeIdx = STEPS.findIndex((s) => s.id === activeStep);
  const prevStep = activeIdx > 0 ? STEPS[activeIdx - 1] : null;
  const nextStep = activeIdx < STEPS.length - 1 ? STEPS[activeIdx + 1] : null;

  const state = data?.state;
  const rec = data?.recommendation;
  const otPackets = data?.ot?.packets ?? [];
  const kpis = inv?.overview?.kpis;
  const detect = inv?.detect;
  const diagnose = inv?.diagnose;
  const recommend = inv?.recommend;
  const impact = inv?.impact;

  const guardrailMeta = guardrailOverallMeta(liveVer?.overall_status);
  const setpointChanges = (rec?.setpoint_table ?? [])
    .map((row) => ({ row, val: draftActuators?.[row.semantic_id] ?? row.proposed }))
    .filter(({ row, val }) => Math.abs(val - row.current) > 0.05);

  // Sensitivity calculations anchored directly to backend per-hour simulated deltas
  const baseSavings = impact?.simulated_savings;
  const baseFuelPrice = safeNum(assumptions?.thermal_fuel_eur_per_gj, 5.2);
  const hourlyEnergyGjH = safeNum(baseSavings?.energy_gj_h, 0);
  const hourlyCo2TH = safeNum(baseSavings?.co2_t_h, 0);
  const baseFuelSavingsH = safeNum(baseSavings?.fuel_cost_eur_h, 0);
  const baseNetCostSavingsH = safeNum(baseSavings?.net_cost_eur_h, 0);
  const powerSavingsDeltaH = baseNetCostSavingsH - baseFuelSavingsH;

  const sensFuelSavingsH =
    baseFuelPrice > 0
      ? baseFuelSavingsH * (sensFuelEurGj / baseFuelPrice)
      : hourlyEnergyGjH * sensFuelEurGj;
  const sensNetCostSavingsH = sensFuelSavingsH + powerSavingsDeltaH;
  const sensEnergyGjYr = hourlyEnergyGjH * sensHours;
  const sensCostSavingsYr = sensNetCostSavingsH * sensHours;
  const sensCo2TYr = hourlyCo2TH * sensHours;
  const sensEtsValueYr = sensCo2TYr * sensEtsEurT;
  const sensCombinedYr = sensCostSavingsYr + sensEtsValueYr;

  const resetSensitivity = () => {
    setSensHours(
      clamp(safeNum(assumptions?.operating_hours_per_year, 7500), 4000, 8760),
    );
    setSensFuelEurGj(
      clamp(safeNum(assumptions?.thermal_fuel_eur_per_gj, 5.2), 3.0, 10.0),
    );
    setSensEtsEurT(
      clamp(safeNum(assumptions?.ets_carbon_eur_per_t, 68), 30, 120),
    );
  };

  return (
    <div className="workspace-stack">
      {/* Compact Investigation Control Header */}
      <section className="panel control-toolbar" aria-label="Episode and replay controls">
        <div className="toolbar-top-row">
          <div className="story-question">
            <span className="story-eyebrow">Executive Investigation</span>
            <span className="story-prompt">
              A cement kiln consumes more energy while production output remains stable. Why?
            </span>
          </div>

          <div className="toolbar-actions">
            <div className="replay-cluster">
              <span className="mono replay-meta num">
                Row #{state?.scada_row_idx?.toLocaleString() ?? "—"} ·{" "}
                {state?.scada_timestamp ?? "—"}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => onStepReplay(1)}
                title="Advance SCADA replay +1 minute"
              >
                Step +1m
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => onStepReplay(15)}
                title="Advance SCADA replay +15 minutes"
              >
                Step +15m
              </button>
            </div>

            <button
              type="button"
              className={`btn btn-sm ${showPlantTwin ? "btn-active" : "btn-secondary"}`}
              aria-expanded={showPlantTwin}
              onClick={() => setShowPlantTwin((v) => !v)}
            >
              {showPlantTwin ? "Hide 3D Plant Twin" : "3D Plant Twin"}
            </button>
          </div>
        </div>

        {/* Scenario Selector Pills + Mobile Select */}
        <div className="scenario-controls">
          <div className="scenario-pills" role="group" aria-label="Historical kiln episodes">
            {orderedScenarios.map((sc) => {
              const active = state?.scenario_id === sc.id;
              return (
                <button
                  key={sc.id}
                  type="button"
                  disabled={busy}
                  onClick={() => onSelectScenario(sc.id)}
                  className={`scenario-pill ${active ? "active" : ""}`}
                  aria-pressed={active}
                >
                  <span className="scenario-pill-title">{shortScenarioLabel(sc)}</span>
                  <span className="scenario-pill-badge">{sc.badge}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Optional Collapsible 3D Plant Twin Drawer */}
      {showPlantTwin && state && (
        <section className="panel twin-drawer" aria-label="Interactive 3D Plant Twin">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Interactive Plant Twin (Auxiliary Replay View)</h2>
              <p className="panel-sub">
                Historical SCADA state at Row #{state.scada_row_idx.toLocaleString()} (
                {state.scada_timestamp}) · Select a plant unit to inspect its live replay tags.
              </p>
            </div>
            <div className="btn-group">
              <button
                type="button"
                className={`btn btn-sm ${twinMode === "3d" ? "btn-active" : "btn-secondary"}`}
                onClick={() => setTwinMode("3d")}
              >
                3D View
              </button>
              <button
                type="button"
                className={`btn btn-sm ${twinMode === "2d" ? "btn-active" : "btn-secondary"}`}
                onClick={() => setTwinMode("2d")}
              >
                2D Synoptic
              </button>
            </div>
          </div>

          <div className="legacy-dark-viewport">
            {twinMode === "3d" ? (
              <Kiln3DScene
                state={state}
                proposed={draftActuators}
                otPackets={otPackets}
                interlockBlocked={!liveVer?.approved_to_stage}
                selectedUnit={selectedUnit}
                onSelectUnit={(uid) => setSelectedUnit(uid)}
              />
            ) : (
              <SynopticFlow
                state={state}
                proposed={draftActuators}
                otPackets={otPackets}
              />
            )}
          </div>

          <div className="twin-unit-bar">
            <strong>{UNIT_LABELS[selectedUnit] || selectedUnit}</strong>
            <div className="twin-tags num">
              {unitPackets.slice(0, 4).map((p) => (
                <span key={p.semantic_id} className="twin-tag-chip">
                  {p.label}: <strong>{p.value}</strong> {p.eng_unit}
                  {p.status !== "GOOD" && (
                    <span className="status-pill status-crimson" style={{ marginLeft: 6 }}>
                      {p.status}
                    </span>
                  )}
                </span>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* 5-Step Guided Stepper */}
      <nav className="stepper-bar" aria-label="5-step investigation workflow">
        {STEPS.map((st, idx) => {
          const isActive = activeStep === st.id;
          const isVisited = visitedSteps[st.id] && !isActive;
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => goToStep(st.id)}
              aria-current={isActive ? "step" : undefined}
              className={`stepper-item ${isActive ? "active" : ""} ${isVisited ? "completed" : ""}`}
            >
              <span className="stepper-num num">
                {isVisited ? "✓" : idx + 1}
              </span>
              <span className="stepper-label">{st.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Main Step Content */}
      {!inv ? (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Investigation Payload Unavailable</h2>
              <p className="panel-sub">
                Waiting for the backend investigation dossier for scenario{" "}
                <span className="mono">{state?.scenario_id || "—"}</span>.
              </p>
            </div>
          </div>
          <p className="body-copy">
            Current replay state: Row #{state?.scada_row_idx?.toLocaleString() ?? "—"}, Clinker
            Output {state?.clinker_prod_tph?.toFixed(1) ?? "—"} t/h, Specific Coal{" "}
            {state?.effective_std_coal_kgce_t?.toFixed(1) ?? "—"} kgce/t. Select a scenario above
            or step replay forward to refresh.
          </p>
        </section>
      ) : (
        <div className="step-container">
          {/* STEP 1: OVERVIEW */}
          {activeStep === "overview" && (
            <section className="panel step-panel" aria-label="Step 1 Overview">
              <div className="overview-header">
                <div className="badge-row">
                  <span className={severityPillClass(inv.severity)}>
                    Severity: {(inv.severity || "medium").toUpperCase()}
                  </span>
                  <span className="status-pill status-slate">
                    {CATEGORY_LABELS[inv.category] || inv.category}
                  </span>
                  <span className="status-pill status-slate mono">
                    Scenario: {inv.scenario_id}
                  </span>
                </div>
                <h1 className="exec-headline">{inv.headline}</h1>
                <p className="exec-subheadline">{inv.subheadline}</p>
              </div>

              <div className="summary-callout">
                <div className="callout-label">Executive Summary</div>
                <p className="body-copy">{inv.overview?.summary || "—"}</p>
              </div>

              <div className="kpi-grid-6">
                {/* 1. Actual Thermal Energy */}
                <div className="kpi-block">
                  <div className="kpi-block-top">
                    <span className="kpi-title">Actual Thermal Energy</span>
                    <span
                      className={
                        normalizeOriginBadge(kpis?.actual_gj_t?.origin).className
                      }
                    >
                      {normalizeOriginBadge(kpis?.actual_gj_t?.origin).label}
                    </span>
                  </div>
                  <div className="kpi-number num">
                    {kpis?.actual_gj_t?.value !== undefined
                      ? safeNum(kpis.actual_gj_t.value).toFixed(2)
                      : "—"}
                    <span className="kpi-unit">{kpis?.actual_gj_t?.unit || "GJ/t"}</span>
                  </div>
                  <div className="kpi-detail">
                    {kpis?.actual_gj_t?.formula || "Converted from coal feed & clinker rate"}
                  </div>
                </div>

                {/* 2. Expected Thermal Energy */}
                <div className="kpi-block">
                  <div className="kpi-block-top">
                    <span className="kpi-title">Expected Baseline</span>
                    <span
                      className={
                        normalizeOriginBadge(kpis?.expected_gj_t?.origin || "Simulated")
                          .className
                      }
                    >
                      {
                        normalizeOriginBadge(kpis?.expected_gj_t?.origin || "Simulated")
                          .label
                      }
                    </span>
                  </div>
                  <div className="kpi-number num">
                    {kpis?.expected_gj_t?.value !== undefined
                      ? safeNum(kpis.expected_gj_t.value).toFixed(2)
                      : "—"}
                    <span className="kpi-unit">{kpis?.expected_gj_t?.unit || "GJ/t"}</span>
                  </div>
                  <div className="kpi-detail num">
                    ±{safeNum(kpis?.expected_gj_t?.pi80).toFixed(2)} PI80 ·{" "}
                    {kpis?.expected_gj_t?.model || "Hist-GBDT"}
                  </div>
                </div>

                {/* 3. Energy Deviation */}
                <div
                  className={`kpi-block ${
                    safeNum(kpis?.energy_deviation_gj_t?.value) > 0.1
                      ? "kpi-block-alert"
                      : ""
                  }`}
                >
                  <div className="kpi-block-top">
                    <span className="kpi-title">Energy Deviation</span>
                    <span
                      className={
                        normalizeOriginBadge(
                          kpis?.energy_deviation_gj_t?.origin || "Calculated",
                        ).className
                      }
                    >
                      {
                        normalizeOriginBadge(
                          kpis?.energy_deviation_gj_t?.origin || "Calculated",
                        ).label
                      }
                    </span>
                  </div>
                  <div className="kpi-number num">
                    {kpis?.energy_deviation_gj_t?.value !== undefined
                      ? `${safeNum(kpis.energy_deviation_gj_t.value) >= 0 ? "+" : ""}${safeNum(kpis.energy_deviation_gj_t.value).toFixed(2)}`
                      : "—"}
                    <span className="kpi-unit">
                      {kpis?.energy_deviation_gj_t?.unit || "GJ/t"}
                    </span>
                  </div>
                  <div className="kpi-detail num">
                    {kpis?.energy_deviation_gj_t?.pct !== undefined
                      ? `${safeNum(kpis.energy_deviation_gj_t.pct) >= 0 ? "+" : ""}${safeNum(kpis.energy_deviation_gj_t.pct).toFixed(1)}% vs. expected baseline`
                      : "—"}
                  </div>
                </div>

                {/* 4. Clinker Output */}
                <div className="kpi-block">
                  <div className="kpi-block-top">
                    <span className="kpi-title">Clinker Output</span>
                    <span
                      className={
                        normalizeOriginBadge(
                          kpis?.clinker_output_tph?.origin || "Calculated",
                        ).className
                      }
                    >
                      {
                        normalizeOriginBadge(
                          kpis?.clinker_output_tph?.origin || "Calculated",
                        ).label
                      }
                    </span>
                  </div>
                  <div className="kpi-number num">
                    {kpis?.clinker_output_tph?.value !== undefined
                      ? safeNum(kpis.clinker_output_tph.value).toFixed(1)
                      : "—"}
                    <span className="kpi-unit">
                      {kpis?.clinker_output_tph?.unit || "t/h"}
                    </span>
                  </div>
                  <div className="kpi-detail num">
                    Output Δ{" "}
                    {safeNum(kpis?.clinker_output_tph?.delta_pct) >= 0 ? "+" : ""}
                    {safeNum(kpis?.clinker_output_tph?.delta_pct).toFixed(1)}% · Feed{" "}
                    {safeNum(kpis?.clinker_output_tph?.raw_feed_tph).toFixed(1)} t/h
                  </div>
                </div>

                {/* 5. Cost Exposure */}
                <div className="kpi-block">
                  <div className="kpi-block-top">
                    <span className="kpi-title">Cost Exposure</span>
                    <span
                      className={
                        normalizeOriginBadge(
                          kpis?.cost_exposure_eur_h?.origin || "Calculated",
                        ).className
                      }
                    >
                      {
                        normalizeOriginBadge(
                          kpis?.cost_exposure_eur_h?.origin || "Calculated",
                        ).label
                      }
                    </span>
                  </div>
                  <div className="kpi-number num">
                    €{safeNum(kpis?.cost_exposure_eur_h?.value).toFixed(0)}
                    <span className="kpi-unit">/h</span>
                  </div>
                  <div className="kpi-detail num">
                    Annualized €
                    {Math.round(
                      safeNum(kpis?.cost_exposure_eur_h?.annualized_eur_yr),
                    ).toLocaleString()}
                    /yr
                  </div>
                </div>

                {/* 6. CO2 Exposure */}
                <div className="kpi-block">
                  <div className="kpi-block-top">
                    <span className="kpi-title">CO₂ Exposure</span>
                    <span
                      className={
                        normalizeOriginBadge(
                          kpis?.co2_exposure_t_h?.origin || "Calculated",
                        ).className
                      }
                    >
                      {
                        normalizeOriginBadge(
                          kpis?.co2_exposure_t_h?.origin || "Calculated",
                        ).label
                      }
                    </span>
                  </div>
                  <div className="kpi-number num">
                    {safeNum(kpis?.co2_exposure_t_h?.value).toFixed(2)}
                    <span className="kpi-unit">t/h</span>
                  </div>
                  <div className="kpi-detail num">
                    Annualized{" "}
                    {Math.round(
                      safeNum(kpis?.co2_exposure_t_h?.annualized_t_yr),
                    ).toLocaleString()}{" "}
                    t CO₂/yr
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* STEP 2: DETECT */}
          {activeStep === "detect" && (
            <section className="panel step-panel" aria-label="Step 2 Detect">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Step 2 · Energy Anomaly &amp; Shift Detection</h2>
                  <p className="panel-sub">
                    6-hour historical telemetry window evaluated against {detect?.model_name || "Hist-GBDT"} expectation and ±PI80 uncertainty bounds.
                  </p>
                </div>
                <span
                  className={`status-pill ${
                    detect?.anomaly_detected ? "status-crimson" : "status-teal"
                  }`}
                >
                  {detect?.anomaly_detected ? "Anomaly Detected" : "Within Baseline Envelope"}
                </span>
              </div>

              <div className="detect-metrics-strip num">
                <div className="mini-stat">
                  <span className="mini-stat-label">Onset Timestamp</span>
                  <span className="mini-stat-val">{detect?.onset_timestamp || "—"}</span>
                </div>
                <div className="mini-stat">
                  <span className="mini-stat-label">Duration</span>
                  <span className="mini-stat-val">
                    {safeNum(detect?.duration_min)} min
                  </span>
                </div>
                <div className="mini-stat">
                  <span className="mini-stat-label">Peak Deviation</span>
                  <span className="mini-stat-val text-crimson">
                    {safeNum(detect?.peak_deviation_gj_t) >= 0 ? "+" : ""}
                    {safeNum(detect?.peak_deviation_gj_t).toFixed(2)} GJ/t
                  </span>
                </div>
                <div className="mini-stat">
                  <span className="mini-stat-label">Severity vs. PI80</span>
                  <span className="mini-stat-val">
                    {safeNum(detect?.severity_ratio_pi80).toFixed(2)}× PI80
                  </span>
                </div>
                <div className="mini-stat">
                  <span className="mini-stat-label">Baseline Model</span>
                  <span className="mini-stat-val">{detect?.model_name || "Hist-GBDT"}</span>
                </div>
              </div>

              <div className="charts-stack">
                <EnergyAnomalyChart
                  series={detect?.series_6h}
                  onsetTimestamp={detect?.onset_timestamp}
                  modelName={detect?.model_name}
                  hoverIdx={chartHoverIdx}
                  onHoverIdxChange={setChartHoverIdx}
                />
                <OutputVsDriversChart
                  series={detect?.series_6h}
                  onsetTimestamp={detect?.onset_timestamp}
                  hoverIdx={chartHoverIdx}
                  onHoverIdxChange={setChartHoverIdx}
                />
              </div>

              <div className="sub-section">
                <div className="sub-section-head">
                  <h3 className="sub-title">Early vs. Late Window Sensor Shifts</h3>
                  <span className="origin-pill origin-measured">Measured</span>
                </div>

                {detect?.sensor_shifts && detect.sensor_shifts.length > 0 ? (
                  <div className="table-scroll">
                    <table className="eng-table">
                      <thead>
                        <tr>
                          <th>Sensor</th>
                          <th className="num">Early Mean</th>
                          <th className="num">Late Mean</th>
                          <th className="num">Delta</th>
                          <th>Origin</th>
                          <th>Physical Interpretation</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detect.sensor_shifts.map((s) => {
                          const origin = normalizeOriginBadge(s.origin || "Measured");
                          const d = safeNum(s.delta);
                          const dp = safeNum(s.delta_pct);
                          const isUp = d > 0;
                          return (
                            <tr key={s.semantic_id}>
                              <td>
                                <div className="cell-strong">{s.label}</div>
                                <div className="cell-sub mono">{s.semantic_id}</div>
                              </td>
                              <td className="num mono">
                                {safeNum(s.early_mean).toFixed(2)} {s.unit}
                              </td>
                              <td className="num mono">
                                {safeNum(s.late_mean).toFixed(2)} {s.unit}
                              </td>
                              <td className="num mono">
                                <span
                                  className={`delta-chip ${
                                    Math.abs(dp) >= 3
                                      ? isUp
                                        ? "delta-up"
                                        : "delta-down"
                                      : "delta-neutral"
                                  }`}
                                >
                                  {d >= 0 ? "+" : ""}
                                  {d.toFixed(2)} {s.unit} (
                                  {dp >= 0 ? "+" : ""}
                                  {dp.toFixed(1)}%)
                                </span>
                              </td>
                              <td>
                                <span className={origin.className}>{origin.label}</span>
                              </td>
                              <td className="cell-wrap">{s.interpretation}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="empty-box">
                    No significant sensor drift deltas recorded across this 6-hour comparison window.
                  </div>
                )}
              </div>
            </section>
          )}

          {/* STEP 3: DIAGNOSE */}
          {activeStep === "diagnose" && (
            <section className="panel step-panel" aria-label="Step 3 Diagnose">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Step 3 · Root-Cause Diagnosis &amp; Uncertainty Audit</h2>
                  <p className="panel-sub">
                    Traceable deterministic pipeline from SCADA measurements to calibrated diagnosis and explicit uncertainty bounds.
                  </p>
                </div>
              </div>

              {/* Understandable AI Pipeline */}
              <div className="sub-section">
                <h3 className="sub-title">Diagnostic Pipeline</h3>
                <div className="pipeline-grid">
                  {(diagnose?.pipeline_stages ?? []).map((st, idx) => (
                    <div key={`${st.stage}-${idx}`} className="pipeline-card">
                      <div className="pipeline-card-head">
                        <span className="pipeline-step-num num">0{idx + 1}</span>
                        <span className={stageStatusClass(st.status)}>{st.status}</span>
                      </div>
                      <div className="pipeline-stage-name">{st.stage}</div>
                      <div className="pipeline-stage-detail">{st.detail}</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Unknown Incident Warning */}
              {diagnose?.unknown_anomaly && (
                <div className="alert-box alert-crimson" role="alert">
                  <div className="alert-title">
                    Unknown Incident Warning — Unverified Failure Signature
                  </div>
                  <p className="alert-body">
                    The observed telemetry pattern does not match a known historical root-cause class
                    with sufficient confidence. Do not rely on automated setpoint recommendations;
                    perform physical field verification first.
                  </p>
                </div>
              )}

              {/* Conflicting Signals */}
              {diagnose?.conflicting_signals && diagnose.conflicting_signals.length > 0 && (
                <div className="alert-box alert-amber" role="alert">
                  <div className="alert-title">Conflicting Sensor Signals Detected</div>
                  <ul className="clean-list">
                    {diagnose.conflicting_signals.map((sig, i) => (
                      <li key={i}>{sig}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Primary Diagnosis + Confidence / Evidence Completeness */}
              <div className="diagnose-hero-grid">
                <div className="diagnosis-box">
                  <div className="callout-label">Primary Diagnosis</div>
                  <p className="diagnosis-text">
                    {diagnose?.primary_diagnosis || "No primary diagnosis emitted."}
                  </p>
                </div>

                <div className="meters-box">
                  <div className="meter-item">
                    <div className="meter-head">
                      <span>Diagnostic Confidence</span>
                      <span className="mono num strong">
                        {Math.round(safeNum(diagnose?.confidence_pct))}%
                      </span>
                    </div>
                    <div className="meter-track">
                      <div
                        className="meter-fill fill-teal"
                        style={{
                          width: `${clamp(safeNum(diagnose?.confidence_pct), 0, 100)}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div className="meter-item">
                    <div className="meter-head">
                      <span>Evidence Completeness</span>
                      <span className="mono num strong">
                        {Math.round(safeNum(diagnose?.evidence_completeness_pct))}%
                      </span>
                    </div>
                    <div className="meter-track">
                      <div
                        className={`meter-fill ${
                          safeNum(diagnose?.evidence_completeness_pct) < 75
                            ? "fill-amber"
                            : "fill-blue"
                        }`}
                        style={{
                          width: `${clamp(safeNum(diagnose?.evidence_completeness_pct), 0, 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Root Causes & Missing Data Split */}
              <div className="two-col-grid">
                <div className="sub-card">
                  <h3 className="sub-title">Ranked Root Causes</h3>
                  {diagnose?.root_causes && diagnose.root_causes.length > 0 ? (
                    <div className="cause-list">
                      {diagnose.root_causes.map((rc, i) => (
                        <div key={i} className="cause-card">
                          <div className="cause-head">
                            <strong>{rc.title}</strong>
                            <span className={likelihoodClass(rc.likelihood)}>
                              {rc.likelihood}
                            </span>
                          </div>
                          <p className="cause-evidence">{rc.supporting_evidence}</p>
                          {rc.sensor_tags && rc.sensor_tags.length > 0 && (
                            <div className="tag-chips">
                              {rc.sensor_tags.map((tag) => (
                                <span key={tag} className="tag-chip mono">
                                  {tag}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty-box">No root-cause hypotheses ranked for this state.</div>
                  )}
                </div>

                <div className="sub-card">
                  <h3 className="sub-title">Missing Data &amp; Uncertainties</h3>
                  {diagnose?.missing_data_and_uncertainties &&
                  diagnose.missing_data_and_uncertainties.length > 0 ? (
                    <ul className="uncertainty-list">
                      {diagnose.missing_data_and_uncertainties.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="empty-box">
                      No critical sensor dropouts flagged in this window. Standard hourly XRF sample-and-hold lag still applies.
                    </div>
                  )}

                  <h3 className="sub-title" style={{ marginTop: 16 }}>
                    Recommended Next Field Investigations
                  </h3>
                  {diagnose?.recommended_next_investigations &&
                  diagnose.recommended_next_investigations.length > 0 ? (
                    <ol className="numbered-list">
                      {diagnose.recommended_next_investigations.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ol>
                  ) : (
                    <div className="empty-box">No additional field investigations listed.</div>
                  )}
                </div>
              </div>

              {/* Compact Grounded Operator Q&A */}
              <div className="qa-panel">
                <div className="qa-head">
                  <div>
                    <h3 className="sub-title">Grounded Engineering Q&amp;A</h3>
                    <p className="panel-sub">
                      Answers are strictly constrained to current SCADA telemetry, shift notes, and SOP excerpts.
                    </p>
                  </div>
                </div>
                <div className="qa-prompts">
                  {[
                    "Why did energy intensity rise while output stayed flat?",
                    "Which sensors are degraded or frozen right now?",
                    "Which SOP constraints govern this adjustment?",
                  ].map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="btn btn-secondary btn-xs"
                      disabled={qaBusy}
                      onClick={() => onAsk(q)}
                    >
                      {q}
                    </button>
                  ))}
                </div>
                <div className="qa-input-row">
                  <input
                    type="text"
                    className="text-field"
                    value={question}
                    onChange={(e) => onQuestionChange(e.target.value)}
                    placeholder="Ask a technical question grounded in current kiln telemetry or SOPs..."
                    onKeyDown={(e) => {
                      if (e.key === "Enter") onAsk();
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={qaBusy || !question.trim()}
                    onClick={() => onAsk()}
                  >
                    {qaBusy ? "Querying..." : "Ask Copilot"}
                  </button>
                </div>

                {qaReply && (
                  <div className="qa-answer-box">
                    <div className="badge-row" style={{ marginBottom: 6 }}>
                      <span className="status-pill status-slate mono">{qaReply.mode}</span>
                      {(qaReply.insufficient_evidence ||
                        qaReply.structured_answer?.insufficient_evidence) && (
                        <span className="status-pill status-amber">
                          Insufficient Evidence
                        </span>
                      )}
                      {(qaReply.cited_sops ?? []).map((sid) => (
                        <span key={sid} className="status-pill status-teal mono">
                          {sid}
                        </span>
                      ))}
                    </div>
                    <p className="body-copy">{qaReply.answer}</p>
                    {qaReply.structured_answer?.uncertainties &&
                      qaReply.structured_answer.uncertainties.length > 0 && (
                        <ul className="clean-list" style={{ marginTop: 6 }}>
                          {qaReply.structured_answer.uncertainties.map((u, idx) => (
                            <li key={idx}>{u}</li>
                          ))}
                        </ul>
                      )}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* STEP 4: RECOMMEND */}
          {activeStep === "recommend" && (
            <section className="panel step-panel" aria-label="Step 4 Recommend">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">
                    Step 4 · Operator Actions &amp; Deterministic Guardrail Verification
                  </h2>
                  <p className="panel-sub">
                    Every proposed setpoint trajectory is verified against 7 deterministic operational guardrails before replay execution.
                  </p>
                </div>
                <span className={guardrailMeta.className}>{guardrailMeta.label}</span>
              </div>

              <div className="summary-callout">
                <div className="callout-label">Operator Summary</div>
                <p className="body-copy">{recommend?.operator_summary || "—"}</p>
              </div>

              <div className="two-col-grid">
                {/* Immediate Actions */}
                <div className="sub-card">
                  <h3 className="sub-title">Prioritized Immediate Actions</h3>
                  {recommend?.immediate_actions &&
                  recommend.immediate_actions.length > 0 ? (
                    <div className="action-cards">
                      {recommend.immediate_actions.map((act, idx) => (
                        <div key={idx} className="action-card">
                          <div className="action-card-top">
                            <strong>{act.action}</strong>
                            <span className="transition-pill mono num">
                              {act.from_val} → {act.to_val}
                            </span>
                          </div>
                          <p className="action-rationale">{act.rationale}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty-box">
                      No setpoint actuation changes recommended; hold current operating envelope.
                    </div>
                  )}

                  <h3 className="sub-title" style={{ marginTop: 16 }}>
                    Physical Field Checks
                  </h3>
                  {recommend?.field_checks && recommend.field_checks.length > 0 ? (
                    <ul className="check-list">
                      {recommend.field_checks.map((fc, idx) => (
                        <li key={idx}>{fc}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="empty-box">No manual field checks flagged.</div>
                  )}
                </div>

                {/* What-If Replay Sliders */}
                <div className="sub-card">
                  <div className="sub-section-head">
                    <h3 className="sub-title">Replay Setpoint Preview (What-If)</h3>
                    {isCustomWhatIf && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={onResetToAi}
                      >
                        Reset to AI Proposal
                      </button>
                    )}
                  </div>
                  <p className="panel-sub" style={{ marginBottom: 10 }}>
                    Adjust actuators to test guardrail compliance on the empirical ARX replay model.
                  </p>

                  <div className="table-scroll">
                    <table className="eng-table">
                      <thead>
                        <tr>
                          <th>Actuator</th>
                          <th className="num">Current</th>
                          <th className="num">Proposed</th>
                          <th>Tune Replay</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(rec?.setpoint_table ?? []).map((row) => {
                          const val = draftActuators?.[row.semantic_id] ?? row.proposed;
                          const changed = Math.abs(val - row.current) > 0.05;
                          return (
                            <tr key={row.semantic_id}>
                              <td>
                                <div className="cell-strong">{row.label}</div>
                                <div className="cell-sub mono">{row.ot_tag}</div>
                              </td>
                              <td className="num mono">
                                {row.current.toFixed(1)} {row.eng_unit}
                              </td>
                              <td
                                className={`num mono ${changed ? "text-teal strong" : ""}`}
                              >
                                {val.toFixed(1)} {row.eng_unit}
                              </td>
                              <td>
                                <input
                                  type="range"
                                  className="eng-slider"
                                  aria-label={`What-if ${row.label}`}
                                  min={row.hard_min}
                                  max={row.hard_max}
                                  step={row.semantic_id === "calciner_coal_tph" ? 0.1 : 0.5}
                                  value={val}
                                  onChange={(e) =>
                                    onSliderChange(
                                      row.semantic_id,
                                      parseFloat(e.target.value),
                                    )
                                  }
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Deterministic 7-Rule Guardrail Table */}
              <div className="sub-section">
                <div className="sub-section-head">
                  <div>
                    <h3 className="sub-title">
                      Deterministic 7-Rule Guardrail Gate ({liveVer?.passed_count ?? 0}/
                      {liveVer?.total_rules ?? 7} Passed)
                    </h3>
                    <p className="panel-sub">
                      {liveVer?.guardrail_disclaimer || NON_SIL_DISCLAIMER}
                    </p>
                  </div>
                  <span className={guardrailMeta.className}>{guardrailMeta.label}</span>
                </div>

                <div className="table-scroll">
                  <table className="eng-table">
                    <thead>
                      <tr>
                        <th>Rule</th>
                        <th>Status</th>
                        <th>Measured / Projected</th>
                        <th>Limit Spec</th>
                        <th>SOP</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(liveVer?.rules ?? []).map((r) => (
                        <tr
                          key={r.rule_id}
                          className={r.status === "BLOCKED" ? "row-blocked" : undefined}
                        >
                          <td>
                            <div className="cell-strong">
                              <span className="mono">{r.rule_id}</span> · {r.title}
                            </div>
                            <div className="cell-sub">{r.detail}</div>
                          </td>
                          <td>
                            <span
                              className={`status-pill ${
                                r.status === "PASS"
                                  ? "status-teal"
                                  : r.status === "WARN"
                                    ? "status-amber"
                                    : "status-crimson"
                              }`}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="mono num">{r.measured_or_projected}</td>
                          <td className="mono num">{r.limit_spec}</td>
                          <td className="mono">{r.sop_ref}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Approve / Reject Replay Actions */}
              <div className="approve-bar">
                <div className="approve-note">
                  <strong>Simulated Setpoint Replay:</strong> Approving advances the historical
                  SCADA replay by +15 min using the empirical ARX rollout. Never writes to any
                  physical PLC.
                </div>
                <div className="btn-group">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={onReject}
                  >
                    Hold / Reject Proposal
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || !liveVer?.approved_to_stage}
                    onClick={onApprove}
                  >
                    {!liveVer?.approved_to_stage
                      ? "Blocked by Guardrails"
                      : setpointChanges.length === 0
                        ? "Confirm Safe Hold in Replay"
                        : "Approve & Apply to Replay"}
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* STEP 5: IMPACT */}
          {activeStep === "impact" && (
            <section className="panel step-panel" aria-label="Step 5 Impact">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">
                    Step 5 · Simulated Energy, Cost &amp; CO₂ Impact
                  </h2>
                  <p className="panel-sub">
                    Transparent Before (Measured/Calculated) vs. After (Simulated) comparison under explicit fuel, power, and ETS assumptions.
                  </p>
                </div>
                <span className="origin-pill origin-simulated">
                  {normalizeOriginBadge(baseSavings?.origin || "Simulated").label}
                </span>
              </div>

              {/* Simulated Savings Banner */}
              <div className="simulated-banner">
                <div className="simulated-banner-top">
                  <span className="origin-pill origin-simulated">Simulated Outcome</span>
                  <span className="simulated-disclaimer">
                    {baseSavings?.disclaimer ||
                      "Simulated savings are modeled counterfactual estimates based on historical SCADA deltas and configured cost parameters — not measured plant outcomes."}
                  </span>
                </div>

                <div className="savings-kpis num">
                  <div className="savings-stat">
                    <span className="mini-stat-label">Thermal Intensity Delta</span>
                    <span className="savings-val">
                      {safeNum(baseSavings?.energy_gj_t).toFixed(3)} GJ/t
                    </span>
                    <span className="mini-stat-sub">
                      {safeNum(baseSavings?.energy_gj_h).toFixed(1)} GJ/h ·{" "}
                      {Math.round(safeNum(baseSavings?.energy_gj_yr)).toLocaleString()} GJ/yr
                    </span>
                  </div>
                  <div className="savings-stat">
                    <span className="mini-stat-label">Net Energy Cost Savings</span>
                    <span className="savings-val text-teal">
                      €{safeNum(baseSavings?.net_cost_eur_h).toFixed(1)}/h
                    </span>
                    <span className="mini-stat-sub">
                      €{Math.round(safeNum(baseSavings?.net_cost_eur_yr)).toLocaleString()}/yr
                    </span>
                  </div>
                  <div className="savings-stat">
                    <span className="mini-stat-label">CO₂ Reduction</span>
                    <span className="savings-val text-teal">
                      {safeNum(baseSavings?.co2_t_h).toFixed(2)} t/h
                    </span>
                    <span className="mini-stat-sub">
                      {Math.round(safeNum(baseSavings?.co2_t_yr)).toLocaleString()} t CO₂/yr
                    </span>
                  </div>
                  <div className="savings-stat">
                    <span className="mini-stat-label">ETS Carbon Value</span>
                    <span className="savings-val">
                      €
                      {Math.round(
                        safeNum(baseSavings?.carbon_ets_value_eur_yr),
                      ).toLocaleString()}
                      /yr
                    </span>
                    <span className="mini-stat-sub">
                      At €{safeNum(assumptions?.ets_carbon_eur_per_t, 68).toFixed(0)}/t CO₂
                    </span>
                  </div>
                </div>
              </div>

              {/* Before vs After Chart & Table */}
              <div className="charts-stack">
                <BeforeAfterImpactChart
                  before={impact?.before_after?.before}
                  after={impact?.before_after?.after_simulated}
                />
              </div>

              <div className="two-col-grid">
                <div className="sub-card">
                  <h3 className="sub-title">Before vs. After Comparison Table</h3>
                  <div className="table-scroll">
                    <table className="eng-table">
                      <thead>
                        <tr>
                          <th>Metric</th>
                          <th className="num">
                            Before (
                            {normalizeOriginBadge(
                              impact?.before_after?.before?.origin || "Measured",
                            ).label}
                            )
                          </th>
                          <th className="num">
                            After (
                            {normalizeOriginBadge(
                              impact?.before_after?.after_simulated?.origin ||
                                "Simulated",
                            ).label}
                            )
                          </th>
                          <th className="num">Simulated Δ</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[
                          {
                            label: "Thermal Energy",
                            unit: "GJ/t",
                            b: impact?.before_after?.before?.thermal_gj_t,
                            a: impact?.before_after?.after_simulated?.thermal_gj_t,
                            digits: 3,
                          },
                          {
                            label: "Net Grid Power",
                            unit: "MW",
                            b: impact?.before_after?.before?.net_power_mw,
                            a: impact?.before_after?.after_simulated?.net_power_mw,
                            digits: 2,
                          },
                          {
                            label: "Fuel Cost",
                            unit: "€/h",
                            b: impact?.before_after?.before?.fuel_cost_eur_h,
                            a: impact?.before_after?.after_simulated?.fuel_cost_eur_h,
                            digits: 1,
                          },
                          {
                            label: "Power Cost",
                            unit: "€/h",
                            b: impact?.before_after?.before?.power_cost_eur_h,
                            a: impact?.before_after?.after_simulated?.power_cost_eur_h,
                            digits: 1,
                          },
                          {
                            label: "Total Energy Cost",
                            unit: "€/h",
                            b: impact?.before_after?.before?.total_energy_cost_eur_h,
                            a: impact?.before_after?.after_simulated
                              ?.total_energy_cost_eur_h,
                            digits: 1,
                          },
                          {
                            label: "CO₂ Emission Rate",
                            unit: "t/h",
                            b: impact?.before_after?.before?.co2_t_h,
                            a: impact?.before_after?.after_simulated?.co2_t_h,
                            digits: 2,
                          },
                          {
                            label: "Clinker Free Lime (f-CaO)",
                            unit: "wt%",
                            b: impact?.before_after?.before?.free_lime_pct,
                            a: impact?.before_after?.after_simulated?.free_lime_pct,
                            digits: 2,
                          },
                        ].map((row) => {
                          const bVal = safeNum(row.b);
                          const aVal = safeNum(row.a);
                          const diff = aVal - bVal;
                          return (
                            <tr key={row.label}>
                              <td className="cell-strong">{row.label}</td>
                              <td className="num mono">
                                {bVal.toFixed(row.digits)} {row.unit}
                              </td>
                              <td className="num mono strong">
                                {aVal.toFixed(row.digits)} {row.unit}
                              </td>
                              <td
                                className={`num mono ${
                                  diff < -1e-6
                                    ? "text-teal"
                                    : diff > 1e-6
                                      ? "text-amber"
                                      : ""
                                }`}
                              >
                                {diff >= 0 ? "+" : ""}
                                {diff.toFixed(row.digits)} {row.unit}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Simulated Sensitivity Explorer */}
                <div className="sub-card">
                  <div className="sub-section-head">
                    <div>
                      <h3 className="sub-title">Simulated Sensitivity Explorer</h3>
                      <p className="panel-sub">
                        Annualizes deterministic hourly deltas across plant utilization and price scenarios.
                      </p>
                    </div>
                    <span className="origin-pill origin-simulated">
                      Simulated Sensitivity
                    </span>
                  </div>

                  <div className="sensitivity-sliders">
                    <label className="sens-row">
                      <div className="sens-label-row">
                        <span>Operating hours / yr</span>
                        <span className="mono num strong">
                          {sensHours.toLocaleString()} h/yr
                        </span>
                      </div>
                      <input
                        type="range"
                        className="eng-slider full"
                        min={4000}
                        max={8760}
                        step={100}
                        value={sensHours}
                        onChange={(e) => setSensHours(Number(e.target.value))}
                      />
                    </label>

                    <label className="sens-row">
                      <div className="sens-label-row">
                        <span>Thermal fuel price</span>
                        <span className="mono num strong">
                          €{sensFuelEurGj.toFixed(1)}/GJ
                        </span>
                      </div>
                      <input
                        type="range"
                        className="eng-slider full"
                        min={3.0}
                        max={10.0}
                        step={0.2}
                        value={sensFuelEurGj}
                        onChange={(e) => setSensFuelEurGj(Number(e.target.value))}
                      />
                    </label>

                    <label className="sens-row">
                      <div className="sens-label-row">
                        <span>EU ETS carbon price</span>
                        <span className="mono num strong">
                          €{sensEtsEurT.toFixed(0)}/t CO₂
                        </span>
                      </div>
                      <input
                        type="range"
                        className="eng-slider full"
                        min={30}
                        max={120}
                        step={5}
                        value={sensEtsEurT}
                        onChange={(e) => setSensEtsEurT(Number(e.target.value))}
                      />
                    </label>
                  </div>

                  <div className="sens-results num">
                    <div className="sens-res-item">
                      <span>Annual Energy Saved</span>
                      <strong className="mono">
                        {Math.round(sensEnergyGjYr).toLocaleString()} GJ/yr
                      </strong>
                    </div>
                    <div className="sens-res-item">
                      <span>Annual Fuel + Power Savings</span>
                      <strong className="mono text-teal">
                        €{Math.round(sensCostSavingsYr).toLocaleString()}/yr
                      </strong>
                    </div>
                    <div className="sens-res-item">
                      <span>Annual CO₂ Avoided</span>
                      <strong className="mono">
                        {Math.round(sensCo2TYr).toLocaleString()} t/yr
                      </strong>
                    </div>
                    <div className="sens-res-item">
                      <span>Annual ETS Value</span>
                      <strong className="mono">
                        €{Math.round(sensEtsValueYr).toLocaleString()}/yr
                      </strong>
                    </div>
                    <div className="sens-res-item sens-res-total">
                      <span>Combined Simulated Value</span>
                      <strong className="mono text-teal">
                        €{Math.round(sensCombinedYr).toLocaleString()}/yr
                      </strong>
                    </div>
                  </div>

                  <div style={{ marginTop: 10, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={resetSensitivity}
                    >
                      Reset to Default Assumptions
                    </button>
                    <button
                      type="button"
                      className="link-inline"
                      onClick={() => onOpenTab("reliability")}
                    >
                      Inspect Evaluation &amp; CV Benchmarks →
                    </button>
                  </div>
                </div>
              </div>

              {/* Model & Pricing Assumptions */}
              <div className="sub-section">
                <h3 className="sub-title">Model &amp; Pricing Assumptions</h3>
                <div className="assumptions-grid num">
                  <div className="assumption-chip">
                    <span>kgce → GJ Factor</span>
                    <strong className="mono">
                      {safeNum(assumptions?.kgce_to_gj, 0.029307).toFixed(6)} GJ/kgce
                    </strong>
                  </div>
                  <div className="assumption-chip">
                    <span>Pulv. Coal LHV</span>
                    <strong className="mono">
                      {safeNum(assumptions?.pulv_coal_lhv_gj_t, 27.0).toFixed(2)} GJ/t
                    </strong>
                  </div>
                  <div className="assumption-chip">
                    <span>Thermal Fuel Price</span>
                    <strong className="mono">
                      €{safeNum(assumptions?.thermal_fuel_eur_per_gj, 5.2).toFixed(2)}/GJ
                    </strong>
                  </div>
                  <div className="assumption-chip">
                    <span>Coal CO₂ Factor</span>
                    <strong className="mono">
                      {safeNum(assumptions?.coal_co2_t_per_gj, 0.0946).toFixed(4)} t/GJ
                    </strong>
                  </div>
                  <div className="assumption-chip">
                    <span>ETS Carbon Price</span>
                    <strong className="mono">
                      €{safeNum(assumptions?.ets_carbon_eur_per_t, 68).toFixed(0)}/t
                    </strong>
                  </div>
                  <div className="assumption-chip">
                    <span>Default Operating Hours</span>
                    <strong className="mono">
                      {safeNum(assumptions?.operating_hours_per_year, 7500).toLocaleString()} h/yr
                    </strong>
                  </div>
                  <div className="assumption-chip">
                    <span>EPEX Spot Power</span>
                    <strong className="mono">
                      €{safeNum(assumptions?.epex_eur_per_mwh, state?.epex_price_eur_mwh ?? 0).toFixed(2)}/MWh
                    </strong>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Step Navigation Footer */}
          <div className="step-footer-nav">
            <div>
              {prevStep && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => goToStep(prevStep.id)}
                >
                  ← {prevStep.num}. {prevStep.label}
                </button>
              )}
            </div>
            <div className="step-progress-caption num">
              Step {activeIdx + 1} of {STEPS.length}
            </div>
            <div>
              {nextStep ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => goToStep(nextStep.id)}
                >
                  Next: {nextStep.num}. {nextStep.label} →
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => goToStep("overview")}
                >
                  Return to 1. Overview
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default InvestigationWorkspace;
