import React, { useEffect, useMemo, useState } from "react";
import {
  BeforeAfterImpactChart,
  EnergyAnomalyChart,
  OutputVsDriversChart,
} from "./EnergyCharts";
import {
  Kiln3DScene,
  SetpointLimitSpec,
  UnitId,
  UnitVisualStatus,
} from "./Kiln3DScene";
import {
  Actuators,
  BootstrapPayload,
  InvestigationBeforeAfterSnapshot,
  InvestigationPayload,
  InvestigationSensorShift,
  QaReply,
  VerificationResult,
} from "./types";

const UNIT_SHORT_LABELS: Record<UnitId, string> = {
  "PREHEATER-C2-C4": "Preheater",
  "CALCINER-01": "Calciner",
  "KILN-01": "Kiln",
  "COOLER-ORC-01": "Cooler",
};

const TAG_TO_UNIT: Record<string, UnitId> = {
  c4a_outlet_temp_c: "PREHEATER-C2-C4",
  c4b_outlet_temp_c: "PREHEATER-C2-C4",
  kiln_feed_tph: "PREHEATER-C2-C4",
  c2a_outlet_press_pa: "PREHEATER-C2-C4",
  calciner_coal_tph: "CALCINER-01",
  std_coal_kgce_t: "CALCINER-01",
  kiln_hood_draft_pa: "CALCINER-01",
  tail_fan_amps: "CALCINER-01",
  kiln_inlet_temp_c: "KILN-01",
  kiln_drive_amps: "KILN-01",
  secondary_air_temp_c: "COOLER-ORC-01",
  free_lime_pct: "COOLER-ORC-01",
  head_fan_amps: "COOLER-ORC-01",
};

const SHORT_SHIFT_LABEL: Record<string, string> = {
  std_coal_kgce_t: "Specific Heat",
  calciner_coal_tph: "Calciner Coal",
  kiln_feed_tph: "Raw Meal Feed",
  c4a_outlet_temp_c: "Stage-4A Temp",
  c4b_outlet_temp_c: "Stage-4B Temp",
  secondary_air_temp_c: "Hot Air Temp",
  kiln_inlet_temp_c: "Kiln Inlet",
  kiln_drive_amps: "Kiln Drive",
  kiln_hood_draft_pa: "Hood Draft",
  c2a_outlet_press_pa: "C2A Pressure",
  tail_fan_amps: "Tail ID Fan",
  head_fan_amps: "Head Fan",
  free_lime_pct: "Free Lime",
};

function safeNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function severityPillClass(sev?: string): string {
  const s = (sev || "").toLowerCase();
  if (s === "high" || s === "critical") return "status-pill status-crimson";
  if (s === "medium" || s === "warn" || s === "warning") {
    return "status-pill status-amber";
  }
  return "status-pill status-teal";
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
    return `Free-Lime #${rowStr}`;
  }
  if (idLow.includes("frozen") || sc.scada_row_idx === 2905) {
    return `Frozen #${rowStr}`;
  }
  if (idLow.includes("draft") || sc.scada_row_idx === 50989) {
    return `Draft #${rowStr}`;
  }
  if (idLow.includes("peak") || idLow.includes("benchmark") || sc.scada_row_idx === 13216) {
    return `Optimal #${rowStr}`;
  }
  return `${(sc.title || sc.id || "").slice(0, 18)} #${rowStr}`;
}

function formatCompactMoney(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${Math.round(val / 1_000)}k`;
  return Math.round(val).toLocaleString();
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
  onResetToCurrent: () => void;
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
  onResetToCurrent,
  onApprove,
  onReject,
  onAsk,
  onOpenTab,
}) => {
  const inv = investigation ?? data?.investigation ?? null;
  const st = data?.state;
  const rec = data?.recommendation;
  const ot = data?.ot;
  const scenarios = useMemo(() => {
    const raw = data?.scenarios ?? [];
    return [...raw].sort((a, b) => {
      const aDef = a.scada_row_idx === 56850 || a.id === "real_energy_drift_56850";
      const bDef = b.scada_row_idx === 56850 || b.id === "real_energy_drift_56850";
      if (aDef && !bDef) return -1;
      if (!aDef && bDef) return 1;
      return 0;
    });
  }, [data?.scenarios]);

  const [selectedUnit, setSelectedUnit] = useState<string>("CALCINER-01");
  const [viewMode, setViewMode] = useState<"3d" | "2d">("3d");
  const [chartHoverIdx, setChartHoverIdx] = useState<number | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const [showRulesTable, setShowRulesTable] = useState(false);
  const [showAllShifts, setShowAllShifts] = useState(false);

  const assumptions = inv?.impact?.assumptions;
  const [sensHours, setSensHours] = useState<number>(
    clamp(safeNum(assumptions?.operating_hours_per_year, 8000), 4000, 8760),
  );
  const [sensFuelEurGj, setSensFuelEurGj] = useState<number>(
    clamp(safeNum(assumptions?.thermal_fuel_eur_per_gj, 5.5), 3.0, 10.0),
  );
  const [sensEtsEurT, setSensEtsEurT] = useState<number>(
    clamp(safeNum(assumptions?.ets_carbon_eur_per_t, 65), 30, 120),
  );

  // Focus most relevant unit whenever scenario changes
  useEffect(() => {
    const cat = inv?.category;
    if (cat === "sensor_fault_missing_data") {
      setSelectedUnit("COOLER-ORC-01");
    } else if (cat === "quality_or_draft_excursion" && (st?.free_lime_pct ?? 1) > 1.8) {
      setSelectedUnit("KILN-01");
    } else if (cat === "normal_operation") {
      setSelectedUnit("");
    } else {
      setSelectedUnit("CALCINER-01");
    }
    setShowMissing(false);
  }, [inv?.scenario_id, inv?.category, st?.free_lime_pct]);

  useEffect(() => {
    if (!assumptions) return;
    setSensHours(clamp(safeNum(assumptions.operating_hours_per_year, 8000), 4000, 8760));
    setSensFuelEurGj(clamp(safeNum(assumptions.thermal_fuel_eur_per_gj, 5.5), 3.0, 10.0));
    setSensEtsEurT(clamp(safeNum(assumptions.ets_carbon_eur_per_t, 65), 30, 120));
  }, [
    inv?.scenario_id,
    assumptions?.operating_hours_per_year,
    assumptions?.thermal_fuel_eur_per_gj,
    assumptions?.ets_carbon_eur_per_t,
  ]);

  const guardrailBlocked = liveVer?.overall_status === "BLOCKED";
  const guardrailOk =
    liveVer?.approved_to_stage === true &&
    liveVer?.overall_status !== "BLOCKED";

  // Limits map from backend setpoint_table
  const setpointLimits = useMemo(() => {
    const map: Partial<Record<keyof Actuators, SetpointLimitSpec>> = {};
    for (const row of rec?.setpoint_table ?? []) {
      map[row.semantic_id] = {
        hard_min: row.hard_min,
        hard_max: row.hard_max,
        eng_unit: row.eng_unit,
        ot_tag: row.ot_tag,
      };
    }
    return map;
  }, [rec?.setpoint_table]);

  // Live adapted Before/After computation strictly mirroring backend formulas
  const kpis = inv?.overview?.kpis;
  const detect = inv?.detect;
  const diagnose = inv?.diagnose;
  const beforeSnap = inv?.impact?.before_after?.before ?? null;
  const backendAfterSnap = inv?.impact?.before_after?.after_simulated ?? null;
  const backendSavings = inv?.impact?.simulated_savings ?? null;

  const liveAdapted = useMemo(() => {
    const curFeed = safeNum(st?.actuators?.kiln_feed_tph, 381.5);
    const curCoal = safeNum(st?.actuators?.calciner_coal_tph, 18.5);
    const propCoal = safeNum(rec?.proposed_actuators?.calciner_coal_tph, curCoal);
    const propFeed = safeNum(rec?.proposed_actuators?.kiln_feed_tph, curFeed);
    const matchesBackendRec =
      !isCustomWhatIf &&
      Math.abs(draftActuators.calciner_coal_tph - propCoal) < 0.02 &&
      Math.abs(draftActuators.kiln_feed_tph - propFeed) < 0.1 &&
      backendAfterSnap !== null &&
      backendSavings !== null;

    if (matchesBackendRec && beforeSnap && backendAfterSnap && backendSavings) {
      return {
        after: backendAfterSnap,
        savedGjT: backendSavings.energy_gj_t,
        savedGjH: backendSavings.energy_gj_h,
        savedFuelEurH: backendSavings.fuel_cost_eur_h,
        savedPowerEurH: backendSavings.power_cost_delta_eur_h,
        savedNetEurH: backendSavings.net_cost_eur_h,
        savedCo2TH: backendSavings.co2_t_h,
      };
    }

    const coalLhv = safeNum(assumptions?.pulv_coal_lhv_gj_t, 24.5);
    const fuelPrice = safeNum(assumptions?.thermal_fuel_eur_per_gj, 5.5);
    const coalCo2 = safeNum(assumptions?.coal_co2_t_per_gj, 0.0946);
    const epex = safeNum(assumptions?.epex_eur_per_mwh, st?.epex_price_eur_mwh ?? 85);
    const carbonGridKg = safeNum(st?.grid_carbon_g_kwh, 300) / 1000.0;

    const beforeClinker = curFeed / 1.56;
    const afterClinker = safeNum(draftActuators.kiln_feed_tph, curFeed) / 1.56;
    const beforeGjT = safeNum(beforeSnap?.thermal_gj_t, safeNum(kpis?.actual_gj_t?.value, 3.0));
    const beforeGjH = beforeGjT * beforeClinker;
    const dCoal = safeNum(draftActuators.calciner_coal_tph, curCoal) - curCoal;

    const afterGjH = Math.max(0, beforeGjH + dCoal * coalLhv);
    const afterGjT = afterGjH / Math.max(afterClinker, 1.0);
    const afterFuelEurH = afterGjH * fuelPrice;
    const beforePowerMw = safeNum(beforeSnap?.net_power_mw, safeNum(st?.net_grid_power_mw, 5.2));
    const afterPowerMw = safeNum(liveVer?.impact?.projected_1h?.net_power_mw, beforePowerMw);
    const afterPowerEurH = afterPowerMw * epex;
    const afterTotalEurH = afterFuelEurH + afterPowerEurH;
    const afterCo2TH = afterGjH * coalCo2 + afterPowerMw * carbonGridKg;
    const afterFcao = safeNum(liveVer?.impact?.projected_1h?.free_lime_pct, safeNum(st?.free_lime_pct, 1.4));

    const after: InvestigationBeforeAfterSnapshot = {
      thermal_gj_t: Math.round(afterGjT * 10000) / 10000,
      net_power_mw: Math.round(afterPowerMw * 100) / 100,
      fuel_cost_eur_h: Math.round(afterFuelEurH * 100) / 100,
      power_cost_eur_h: Math.round(afterPowerEurH * 100) / 100,
      total_energy_cost_eur_h: Math.round(afterTotalEurH * 100) / 100,
      co2_t_h: Math.round(afterCo2TH * 1000) / 1000,
      free_lime_pct: Math.round(afterFcao * 100) / 100,
      origin: "simulated",
    };

    const beforeTotalEurH = safeNum(beforeSnap?.total_energy_cost_eur_h, beforeGjH * fuelPrice + beforePowerMw * epex);
    const beforeFuelEurH = safeNum(beforeSnap?.fuel_cost_eur_h, beforeGjH * fuelPrice);
    const beforePowerEurH = safeNum(beforeSnap?.power_cost_eur_h, beforePowerMw * epex);
    const beforeCo2TH = safeNum(beforeSnap?.co2_t_h, beforeGjH * coalCo2 + beforePowerMw * carbonGridKg);

    return {
      after,
      savedGjT: beforeGjT - afterGjT,
      savedGjH: beforeGjH - afterGjH,
      savedFuelEurH: beforeFuelEurH - afterFuelEurH,
      savedPowerEurH: beforePowerEurH - afterPowerEurH,
      savedNetEurH: beforeTotalEurH - afterTotalEurH,
      savedCo2TH: beforeCo2TH - afterCo2TH,
    };
  }, [
    isCustomWhatIf,
    draftActuators.calciner_coal_tph,
    draftActuators.kiln_feed_tph,
    st,
    rec?.proposed_actuators,
    beforeSnap,
    backendAfterSnap,
    backendSavings,
    assumptions,
    kpis?.actual_gj_t?.value,
    liveVer?.impact?.projected_1h,
  ]);

  // Top 4 clickable anomaly zone shifts mapped to 3D units
  const anomalyZoneChips = useMemo(() => {
    const shifts = detect?.sensor_shifts ?? [];
    const seenUnits = new Set<string>();
    const ranked: Array<{ unitId: UnitId; shift: InvestigationSensorShift }> = [];
    const priorityOrder = [
      "calciner_coal_tph",
      "c4a_outlet_temp_c",
      "kiln_hood_draft_pa",
      "kiln_drive_amps",
      "secondary_air_temp_c",
      "head_fan_amps",
      "free_lime_pct",
      "kiln_feed_tph",
    ];
    for (const sid of priorityOrder) {
      const found = shifts.find((s) => s.semantic_id === sid);
      if (!found) continue;
      const uid = TAG_TO_UNIT[found.semantic_id] ?? "CALCINER-01";
      ranked.push({ unitId: uid, shift: found });
      seenUnits.add(found.semantic_id);
      if (ranked.length >= 6) break;
    }
    return ranked;
  }, [detect?.sensor_shifts]);

  // Per-unit visual badges passed to Kiln3DScene
  const unitStatuses = useMemo<Partial<Record<UnitId, UnitVisualStatus>>>(() => {
    const shifts = detect?.sensor_shifts ?? [];
    const findShift = (id: string) => shifts.find((s) => s.semantic_id === id);
    const coalS = findShift("calciner_coal_tph");
    const c4aS = findShift("c4a_outlet_temp_c");
    const draftS = findShift("kiln_hood_draft_pa");
    const driveS = findShift("kiln_drive_amps");

    const frozenSec = (ot?.packets ?? []).some(
      (p) => p.semantic_id === "secondary_air_temp_c" && p.status === "FROZEN",
    );
    const excessGj = safeNum(kpis?.energy_deviation_gj_t?.value, 0);
    const isAnomaly = Boolean(detect?.anomaly_detected);

    const preLevel: "alert" | "warn" | "ok" =
      c4aS && c4aS.delta <= -20 ? "warn" : "ok";
    const preBadge =
      c4aS && Math.abs(c4aS.delta) >= 8
        ? `C4A ${c4aS.delta > 0 ? "+" : ""}${c4aS.delta.toFixed(0)}°`
        : "Steady";

    let calcLevel: "alert" | "warn" | "ok" = "ok";
    let calcBadge = "Nominal";
    if ((st?.kiln_hood_draft_pa ?? -250) > -130) {
      calcLevel = "alert";
      calcBadge = "BLOWBACK";
    } else if (isAnomaly && excessGj > 0.2) {
      calcLevel = "alert";
      calcBadge = coalS ? `Coal ${coalS.delta_pct >= 0 ? "+" : ""}${coalS.delta_pct.toFixed(0)}%` : `+${excessGj.toFixed(2)} GJ/t`;
    } else if (draftS && draftS.delta > 30) {
      calcLevel = "warn";
      calcBadge = `Draft +${draftS.delta.toFixed(0)} Pa`;
    }

    const kilnLevel: "alert" | "warn" | "ok" = guardrailBlocked
      ? "alert"
      : (st?.free_lime_pct ?? 1) > 1.85 || (driveS && Math.abs(driveS.delta) > 50)
      ? "warn"
      : "ok";
    const kilnBadge = guardrailBlocked
      ? "LOCKED"
      : driveS && Math.abs(driveS.delta) >= 40
      ? `Drive ${driveS.delta > 0 ? "+" : ""}${driveS.delta.toFixed(0)} A`
      : "Stable";

    const coolerLevel: "alert" | "warn" | "ok" = frozenSec
      ? "alert"
      : (st?.free_lime_pct ?? 1) > 1.85
      ? "alert"
      : "ok";
    const coolerBadge = frozenSec
      ? "FROZEN"
      : (st?.free_lime_pct ?? 1) > 1.85
      ? `f-CaO ${st?.free_lime_pct.toFixed(2)}%`
      : "OK";

    return {
      "PREHEATER-C2-C4": { level: preLevel, badge: preBadge },
      "CALCINER-01": { level: calcLevel, badge: calcBadge },
      "KILN-01": { level: kilnLevel, badge: kilnBadge },
      "COOLER-ORC-01": { level: coolerLevel, badge: coolerBadge },
    };
  }, [detect?.sensor_shifts, detect?.anomaly_detected, ot?.packets, kpis?.energy_deviation_gj_t?.value, st, guardrailBlocked]);

  // Executive 1-line dynamic question/headline
  const visualHeadline = useMemo(() => {
    if (!inv) return "Loading real kiln telemetry...";
    const devPct = safeNum(kpis?.energy_deviation_gj_t?.pct, 0);
    if (inv.category === "thermal_energy_excess") {
      return `Why is the kiln burning +${devPct.toFixed(1)}% more energy at steady output?`;
    }
    if (inv.category === "sensor_fault_missing_data") {
      return "Frozen thermocouple detected — thermal actuation automatically locked";
    }
    if (inv.category === "conflicting_measurements") {
      return "Conflicting meter signals — field check required before adapting";
    }
    if (inv.category === "unknown_incident") {
      return "Unattributed thermal shift — abstaining from false root-cause guess";
    }
    if (inv.category === "normal_operation") {
      return "Optimal steady-state kiln run — no excess fuel anomaly detected";
    }
    return inv.headline;
  }, [inv, kpis?.energy_deviation_gj_t?.pct]);

  // Sensitivity scaled from live hourly savings
  const fuelRatio = sensFuelEurGj / Math.max(0.1, safeNum(assumptions?.thermal_fuel_eur_per_gj, 5.5));
  const sensAnnualEur =
    (liveAdapted.savedFuelEurH * fuelRatio + liveAdapted.savedPowerEurH) * sensHours;
  const sensAnnualCo2T = liveAdapted.savedCo2TH * sensHours;
  const sensAnnualEtsEur = sensAnnualCo2T * sensEtsEurT;
  const sensCombinedEur = sensAnnualEur + sensAnnualEtsEur;

  const actualGj = safeNum(kpis?.actual_gj_t?.value, st ? st.effective_std_coal_kgce_t * 0.0293076 : 3.0);
  const expectedGj = safeNum(kpis?.expected_gj_t?.value, 3.0);
  const excessGj = Math.max(0, safeNum(kpis?.energy_deviation_gj_t?.value, actualGj - expectedGj));
  const devPct = safeNum(kpis?.energy_deviation_gj_t?.pct, 0);
  const clinkerTph = safeNum(kpis?.clinker_output_tph?.value, st?.clinker_prod_tph ?? 240);
  const clinkerDeltaPct = safeNum(kpis?.clinker_output_tph?.delta_pct, 0);
  const costExpH = safeNum(kpis?.cost_exposure_eur_h?.value, 0);
  const co2ExpH = safeNum(kpis?.co2_exposure_t_h?.value, 0);

  const energyFillPct = clamp((actualGj / 4.2) * 100, 12, 100);
  const baselineMarkerPct = clamp((expectedGj / 4.2) * 100, 8, 95);
  const adaptedGj = liveAdapted.after?.thermal_gj_t ?? actualGj;
  const isAdaptingDelta = Math.abs(adaptedGj - actualGj) >= 0.005;

  const missingCount = diagnose?.missing_data_and_uncertainties?.length ?? 0;

  return (
    <div className="workspace-stack">
      {/* Compact Executive Scenario Bar */}
      <section className="panel studio-top-bar" aria-label="Scenario selector and replay header">
        <div className="studio-headline-row">
          <div className="studio-title-wrap">
            <span className={severityPillClass(inv?.severity)}>
              {detect?.anomaly_detected ? `${(inv?.severity || "high").toUpperCase()} ANOMALY` : "NORMAL"}
            </span>
            <h1 className="studio-headline">{visualHeadline}</h1>
          </div>

          <div className="replay-meta-bar">
            <span className="meta-chip mono num">
              Row #{st?.scada_row_idx?.toLocaleString() ?? "—"} · {st?.scada_timestamp ?? "—"}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={busy}
              onClick={() => onStepReplay(15)}
              title="Advance historical SCADA archive by 15 minutes"
            >
              Step +15m
            </button>
          </div>
        </div>

        <div className="scenario-pills-row" role="group" aria-label="Historical SCADA incidents">
          {scenarios.map((sc) => {
            const active = sc.id === (inv?.scenario_id ?? st?.scenario_id);
            return (
              <button
                key={sc.id}
                type="button"
                disabled={busy}
                onClick={() => onSelectScenario(sc.id)}
                className={`scenario-pill-compact ${active ? "active" : ""}`}
                aria-pressed={active}
              >
                <span className="scenario-pill-title">{shortScenarioLabel(sc)}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4 Visual KPI Gauge Cards */}
      <section className="kpi-ribbon" aria-label="Key thermal and financial gauges">
        <article className={`kpi-gauge ${excessGj > 0.2 && detect?.anomaly_detected ? "kpi-gauge-alert" : ""}`}>
          <div className="kpi-head">
            <span className="kpi-label">Thermal Energy</span>
            <span className="origin-pill origin-calculated">Calculated</span>
          </div>
          <div className="kpi-val-line num">
            <strong>{actualGj.toFixed(2)}</strong>
            <span className="kpi-unit">GJ/t</span>
            {isAdaptingDelta && (
              <span className="adapted-inline mono">→ {adaptedGj.toFixed(2)}</span>
            )}
          </div>
          <div className="kpi-gauge-bar" aria-hidden="true">
            <div
              className={`kpi-gauge-fill ${excessGj > 0.2 ? "fill-alert" : "fill-teal"}`}
              style={{ width: `${energyFillPct}%` }}
            />
            <div
              className="kpi-gauge-marker"
              style={{ left: `${baselineMarkerPct}%` }}
              title={`Expected baseline ${expectedGj.toFixed(2)} GJ/t`}
            />
          </div>
          <div className="kpi-foot mono num">
            <span>Exp {expectedGj.toFixed(2)} GJ/t</span>
            <strong className={excessGj > 0.2 ? "text-crimson" : "text-teal"}>
              {devPct >= 0 ? "+" : ""}
              {devPct.toFixed(1)}%
            </strong>
          </div>
        </article>

        <article className="kpi-gauge">
          <div className="kpi-head">
            <span className="kpi-label">Clinker Output</span>
            <span className="origin-pill origin-calculated">Calculated</span>
          </div>
          <div className="kpi-val-line num">
            <strong>{clinkerTph.toFixed(0)}</strong>
            <span className="kpi-unit">t/h</span>
          </div>
          <div className="kpi-gauge-bar" aria-hidden="true">
            <div
              className="kpi-gauge-fill fill-slate"
              style={{ width: `${clamp((clinkerTph / 300) * 100, 15, 100)}%` }}
            />
          </div>
          <div className="kpi-foot mono num">
            <span>Feed {safeNum(st?.actuators?.kiln_feed_tph, 382).toFixed(0)} t/h</span>
            <strong className="text-teal">
              {Math.abs(clinkerDeltaPct) < 2.0 ? "Steady" : `${clinkerDeltaPct > 0 ? "+" : ""}${clinkerDeltaPct.toFixed(1)}%`}
            </strong>
          </div>
        </article>

        <article className="kpi-gauge">
          <div className="kpi-head">
            <span className="kpi-label">Cost Impact</span>
            <span className="origin-pill origin-simulated">
              {liveAdapted.savedNetEurH >= 1 ? "Simulated" : "Calculated"}
            </span>
          </div>
          <div className="kpi-val-line num">
            {liveAdapted.savedNetEurH >= 1 ? (
              <>
                <strong className="text-teal">
                  -€{Math.round(liveAdapted.savedNetEurH).toLocaleString()}
                </strong>
                <span className="kpi-unit">/h saved</span>
              </>
            ) : (
              <>
                <strong className={costExpH > 50 ? "text-crimson" : ""}>
                  €{Math.round(costExpH).toLocaleString()}
                </strong>
                <span className="kpi-unit">/h excess</span>
              </>
            )}
          </div>
          <div className="kpi-gauge-bar" aria-hidden="true">
            <div
              className={`kpi-gauge-fill ${liveAdapted.savedNetEurH >= 1 ? "fill-teal" : costExpH > 50 ? "fill-alert" : "fill-slate"}`}
              style={{
                width: `${clamp(
                  liveAdapted.savedNetEurH >= 1
                    ? (liveAdapted.savedNetEurH / Math.max(costExpH, 120)) * 100
                    : (costExpH / 650) * 100,
                  10,
                  100,
                )}%`,
              }}
            />
          </div>
          <div className="kpi-foot mono num">
            <span>Exp €{Math.round(costExpH).toLocaleString()}/h</span>
            <strong>
              {liveAdapted.savedNetEurH >= 1
                ? `€${formatCompactMoney(liveAdapted.savedNetEurH * sensHours)}/yr`
                : `€${formatCompactMoney(costExpH * sensHours)}/yr`}
            </strong>
          </div>
        </article>

        <article className="kpi-gauge">
          <div className="kpi-head">
            <span className="kpi-label">CO₂ Footprint Δ</span>
            <span className="origin-pill origin-simulated">
              {liveAdapted.savedCo2TH >= 0.05 ? "Simulated" : "Calculated"}
            </span>
          </div>
          <div className="kpi-val-line num">
            {liveAdapted.savedCo2TH >= 0.05 ? (
              <>
                <strong className="text-teal">-{liveAdapted.savedCo2TH.toFixed(2)}</strong>
                <span className="kpi-unit">t/h avoided</span>
              </>
            ) : (
              <>
                <strong className={co2ExpH > 1 ? "text-crimson" : ""}>{co2ExpH.toFixed(2)}</strong>
                <span className="kpi-unit">t/h excess</span>
              </>
            )}
          </div>
          <div className="kpi-gauge-bar" aria-hidden="true">
            <div
              className={`kpi-gauge-fill ${liveAdapted.savedCo2TH >= 0.05 ? "fill-teal" : co2ExpH > 1 ? "fill-alert" : "fill-slate"}`}
              style={{
                width: `${clamp(
                  liveAdapted.savedCo2TH >= 0.05
                    ? (liveAdapted.savedCo2TH / Math.max(co2ExpH, 2.5)) * 100
                    : (co2ExpH / 12) * 100,
                  10,
                  100,
                )}%`,
              }}
            />
          </div>
          <div className="kpi-foot mono num">
            <span>Exp {co2ExpH.toFixed(1)} t/h</span>
            <strong>
              {liveAdapted.savedCo2TH >= 0.05
                ? `${Math.round(liveAdapted.savedCo2TH * sensHours).toLocaleString()} t/yr`
                : `${Math.round(co2ExpH * sensHours).toLocaleString()} t/yr`}
            </strong>
          </div>
        </article>
      </section>

      {/* Main Split Visual Hero: Interactive 3D Plant (Left) + Detect & Adapt Dock (Right) */}
      <section className="studio-hero" aria-label="Interactive 3D kiln detection and adaptation">
        <div className="studio-3d-card">
          {st && ot ? (
            <Kiln3DScene
              state={st}
              proposed={draftActuators}
              otPackets={ot.packets ?? []}
              interlockBlocked={guardrailBlocked}
              selectedUnit={selectedUnit || null}
              onSelectUnit={(uid) => setSelectedUnit(uid)}
              energyExcessGjT={detect?.anomaly_detected ? excessGj : 0}
              projectedThermalGjT={adaptedGj}
              unitStatuses={unitStatuses}
              onSliderChange={onSliderChange}
              onResetToAi={onResetToAi}
              onResetToCurrent={onResetToCurrent}
              viewMode={viewMode}
              onToggleViewMode={() => setViewMode((m) => (m === "3d" ? "2d" : "3d"))}
              guardrailOk={guardrailOk}
              setpointLimits={setpointLimits}
            />
          ) : (
            <div className="empty-box">3D Digital Twin awaits SCADA telemetry.</div>
          )}
        </div>

        {/* Right: Visual Detect & Adapt Dock */}
        <aside className="studio-dock" aria-label="Anomaly signals and actuator controls">
          {/* Detect Summary + Clickable Zone Chips */}
          <div className="dock-card">
            <div className="dock-head">
              <span className="dock-title">1. Detect in 3D</span>
              <div className="confidence-pair mono num">
                <span>Conf {safeNum(diagnose?.confidence_pct).toFixed(0)}%</span>
                <span>·</span>
                <span>Data {safeNum(diagnose?.evidence_completeness_pct).toFixed(0)}%</span>
              </div>
            </div>

            {diagnose?.unknown_anomaly && (
              <div className="compact-alert alert-crimson">
                <strong>Unknown anomaly signature</strong> — causal certainty withheld.
              </div>
            )}

            {(diagnose?.conflicting_signals?.length ?? 0) > 0 && (
              <div className="compact-alert alert-amber">
                <strong>Conflict:</strong> {diagnose?.conflicting_signals?.[0]}
              </div>
            )}

            <div className="zone-chip-grid">
              {anomalyZoneChips.map(({ unitId, shift }) => {
                const isSel = selectedUnit === unitId;
                const bigShift = Math.abs(shift.delta_pct) >= 10 || Math.abs(shift.delta) >= 25;
                const up = shift.delta > 0;
                const unitUnit = unitId === "PREHEATER-C2-C4" ? "Preheater" : UNIT_SHORT_LABELS[unitId];
                const isAlertTag =
                  shift.semantic_id === "std_coal_kgce_t" ||
                  shift.semantic_id === "calciner_coal_tph" ||
                  (shift.semantic_id === "kiln_hood_draft_pa" && shift.delta > 25);
                return (
                  <button
                    key={shift.semantic_id}
                    type="button"
                    onClick={() => setSelectedUnit(unitId)}
                    className={`zone-chip ${isSel ? "active" : ""} ${bigShift && isAlertTag ? "hot" : ""}`}
                    title={shift.interpretation}
                  >
                    <div className="zone-chip-top">
                      <span>{SHORT_SHIFT_LABEL[shift.semantic_id] || shift.semantic_id}</span>
                      <span className="zone-unit-tag mono">{unitUnit}</span>
                    </div>
                    <div className="zone-chip-val mono num">
                      <strong>
                        {shift.late_mean.toFixed(shift.unit === "wt%" ? 2 : 1)} {shift.unit}
                      </strong>
                      <span className={bigShift ? (isAlertTag ? "text-crimson" : "text-amber") : "text-muted"}>
                        {up ? "+" : ""}
                        {Math.abs(shift.delta_pct) >= 1.5
                          ? `${shift.delta_pct.toFixed(0)}%`
                          : `${shift.delta.toFixed(0)}${shift.unit === "°C" ? "°" : ""}`}{" "}
                        {up ? "↑" : "↓"}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {missingCount > 0 && (
              <div className="missing-disclosure-wrap">
                <button
                  type="button"
                  className="disclosure-pill mono"
                  aria-expanded={showMissing}
                  onClick={() => setShowMissing((v) => !v)}
                >
                  <span>⚠ {missingCount} unmeasured / missing inputs</span>
                  <span>{showMissing ? "▾" : "▸"}</span>
                </button>
                {showMissing && (
                  <ul className="compact-list">
                    {(diagnose?.missing_data_and_uncertainties ?? []).map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          {/* Adapt & Verify Setpoints */}
          <div className="dock-card">
            <div className="dock-head">
              <span className="dock-title">2. Adapt &amp; Verify</span>
              <div className="btn-group">
                <button
                  type="button"
                  className={`btn btn-xs ${!isCustomWhatIf ? "btn-primary" : "btn-secondary"}`}
                  onClick={onResetToAi}
                >
                  AI Target
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={onResetToCurrent}
                >
                  Baseline
                </button>
              </div>
            </div>

            <div className="dock-sliders">
              {(rec?.setpoint_table ?? []).map((row) => {
                const val = draftActuators?.[row.semantic_id] ?? row.proposed;
                const changed = Math.abs(val - row.current) >= 0.05;
                return (
                  <label key={row.semantic_id} className="dock-slider-row">
                    <div className="dock-slider-meta mono num">
                      <span>{SHORT_SHIFT_LABEL[row.semantic_id] || row.label}</span>
                      <span className={changed ? "text-teal strong" : ""}>
                        {row.current.toFixed(1)}
                        {changed ? ` → ${val.toFixed(1)}` : ""} {row.eng_unit}
                      </span>
                    </div>
                    <input
                      type="range"
                      className="eng-slider"
                      aria-label={`Dock adapt ${row.label}`}
                      min={row.hard_min}
                      max={row.hard_max}
                      step={row.semantic_id === "calciner_coal_tph" ? 0.1 : 0.5}
                      value={val}
                      onChange={(e) => onSliderChange(row.semantic_id, parseFloat(e.target.value))}
                    />
                  </label>
                );
              })}
            </div>

            {/* Compact 7-Rule Guardrail Strip */}
            <div className="guardrail-strip-box">
              <div className="guardrail-strip-head">
                <span className={`status-pill ${guardrailOk ? "status-teal" : "status-crimson"}`}>
                  {liveVer?.passed_count ?? 0}/{liveVer?.total_rules ?? 7}{" "}
                  {guardrailOk ? "GUARDRAILS SAFE" : "BLOCKED"}
                </span>
                <button
                  type="button"
                  className="link-inline mono"
                  onClick={() => setShowRulesTable((v) => !v)}
                >
                  {showRulesTable ? "Hide rules ▾" : "Inspect 7 rules ▸"}
                </button>
              </div>
              <div className="guardrail-mini-pills">
                {(liveVer?.rules ?? []).map((r) => (
                  <span
                    key={r.rule_id}
                    className={`mini-rule-pill ${
                      r.status === "BLOCKED" ? "bad" : r.status === "WARN" ? "warn" : "ok"
                    }`}
                    title={`${r.rule_id}: ${r.measured_or_projected} (${r.limit_spec})`}
                  >
                    {r.rule_id.slice(0, 5)}
                  </span>
                ))}
              </div>
              {showRulesTable && (
                <div className="table-scroll" style={{ marginTop: 8 }}>
                  <table className="eng-table compact-table">
                    <thead>
                      <tr>
                        <th>Rule</th>
                        <th>Status</th>
                        <th>Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(liveVer?.rules ?? []).map((r) => (
                        <tr key={r.rule_id}>
                          <td className="mono">{r.rule_id}</td>
                          <td>
                            <span
                              className={`status-pill ${
                                r.status === "BLOCKED"
                                  ? "status-crimson"
                                  : r.status === "WARN"
                                  ? "status-amber"
                                  : "status-teal"
                              }`}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="mono">{r.measured_or_projected}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="dock-action-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || guardrailBlocked}
                onClick={onApprove}
                style={{ flex: 1 }}
              >
                {guardrailBlocked ? "Blocked by Guardrail" : "Approve & Apply to Replay"}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={onReject}
              >
                Hold
              </button>
            </div>
            <div className="dock-note">
              Historical SCADA replay only — software guardrails, not certified SIL/PLC control.
            </div>
          </div>
        </aside>
      </section>

      {/* Bottom Visual Evidence & Simulated Impact Strip */}
      <section className="two-col-grid" aria-label="Time-series detection and economic impact">
        {/* Left: Synchronized 6h Detection Charts */}
        <article className="panel">
          <div className="panel-head" style={{ marginBottom: 10 }}>
            <div>
              <h2 className="panel-title">6h Energy Anomaly vs. Clinker Output</h2>
              <p className="panel-sub">
                {detect?.onset_timestamp
                  ? `Onset ${detect.onset_timestamp} (${detect.duration_min} min) · ${detect.model_name}`
                  : detect?.model_name}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => setShowAllShifts((v) => !v)}
            >
              {showAllShifts
                ? "Hide sensor table ▾"
                : `Sensor table (${detect?.sensor_shifts?.length ?? 0}) ▸`}
            </button>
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

          {showAllShifts && (
            <div className="table-scroll" style={{ marginTop: 12 }}>
              <table className="eng-table">
                <thead>
                  <tr>
                    <th>Sensor</th>
                    <th className="num">Early</th>
                    <th className="num">Late</th>
                    <th className="num">Delta</th>
                    <th>Origin</th>
                  </tr>
                </thead>
                <tbody>
                  {(detect?.sensor_shifts ?? []).map((s) => (
                    <tr key={s.semantic_id}>
                      <td>
                        <strong className="cell-strong">{s.label}</strong>
                      </td>
                      <td className="num mono">
                        {s.early_mean.toFixed(1)} {s.unit}
                      </td>
                      <td className="num mono">
                        {s.late_mean.toFixed(1)} {s.unit}
                      </td>
                      <td className="num mono">
                        {s.delta > 0 ? "+" : ""}
                        {s.delta.toFixed(1)} ({s.delta_pct > 0 ? "+" : ""}
                        {s.delta_pct.toFixed(1)}%)
                      </td>
                      <td>
                        <span className="origin-pill origin-measured">Measured</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>

        {/* Right: Live Simulated Before/After Chart + Sensitivity + Ask */}
        <article className="panel">
          <div className="panel-head" style={{ marginBottom: 10 }}>
            <div>
              <h2 className="panel-title">Simulated Impact &amp; Cost Sensitivity</h2>
              <p className="panel-sub">
                Live counterfactual projection ({safeNum(assumptions?.pulv_coal_lhv_gj_t, 24.5)} GJ/t LHV · EPEX €{safeNum(assumptions?.epex_eur_per_mwh, 85).toFixed(0)}/MWh).
              </p>
            </div>
            <span className="origin-pill origin-simulated">Simulated</span>
          </div>

          <BeforeAfterImpactChart before={beforeSnap} after={liveAdapted.after} />

          {/* Compact Sensitivity Strip */}
          <div className="sensitivity-inline">
            <label className="sens-mini">
              <span className="mono num">
                Hours: <strong>{sensHours.toLocaleString()} h/yr</strong>
              </span>
              <input
                type="range"
                className="eng-slider"
                aria-label="Operating hours per year"
                min={4000}
                max={8760}
                step={250}
                value={sensHours}
                onChange={(e) => setSensHours(parseInt(e.target.value, 10))}
              />
            </label>
            <label className="sens-mini">
              <span className="mono num">
                Fuel: <strong>€{sensFuelEurGj.toFixed(1)}/GJ</strong>
              </span>
              <input
                type="range"
                className="eng-slider"
                aria-label="Thermal fuel price EUR per GJ"
                min={3.0}
                max={10.0}
                step={0.5}
                value={sensFuelEurGj}
                onChange={(e) => setSensFuelEurGj(parseFloat(e.target.value))}
              />
            </label>
            <label className="sens-mini">
              <span className="mono num">
                ETS CO₂: <strong>€{sensEtsEurT.toFixed(0)}/t</strong>
              </span>
              <input
                type="range"
                className="eng-slider"
                aria-label="ETS carbon price EUR per tonne"
                min={30}
                max={120}
                step={5}
                value={sensEtsEurT}
                onChange={(e) => setSensEtsEurT(parseFloat(e.target.value))}
              />
            </label>
          </div>

          <div className="sens-total-bar num">
            <div>
              <span className="mini-stat-label">Annual Energy + ETS Value (Simulated)</span>
              <strong className="text-teal" style={{ fontSize: 16, marginLeft: 8 }}>
                €{Math.round(sensCombinedEur).toLocaleString()}/yr
              </strong>
              <span className="mono" style={{ fontSize: 11.5, color: "var(--muted)", marginLeft: 8 }}>
                ({Math.round(sensAnnualCo2T).toLocaleString()} t CO₂/yr)
              </span>
            </div>
            <button
              type="button"
              className="link-inline"
              onClick={() => onOpenTab("reliability")}
            >
              5-Case Evaluation &amp; CV →
            </button>
          </div>

          {/* Grounded Copilot Ask Bar */}
          <div className="qa-compact-bar">
            <div className="qa-chips-row">
              {[
                "Why did energy rise while output stayed flat?",
                "What sensors are missing or frozen?",
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="qa-preset-chip"
                  disabled={qaBusy}
                  onClick={() => {
                    onQuestionChange(preset);
                    onAsk(preset);
                  }}
                >
                  {preset}
                </button>
              ))}
            </div>
            <form
              className="qa-form"
              onSubmit={(e) => {
                e.preventDefault();
                onAsk();
              }}
            >
              <input
                type="text"
                className="text-field"
                value={question}
                onChange={(e) => onQuestionChange(e.target.value)}
                placeholder="Ask about telemetry or SOPs..."
                aria-label="Ask telemetry question"
              />
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={qaBusy || !question.trim()}
              >
                {qaBusy ? "..." : "Ask"}
              </button>
            </form>
            {qaReply && (
              <div className="qa-answer-box" style={{ marginTop: 8 }}>
                <div className="qa-answer-text">
                  {qaReply.structured_answer?.diagnosis || qaReply.answer}
                </div>
              </div>
            )}
          </div>
        </article>
      </section>
    </div>
  );
};
