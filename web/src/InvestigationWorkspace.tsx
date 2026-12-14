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
  QaReply,
  VerificationResult,
} from "./types";

const UNIT_TABS: Array<{ id: UnitId; num: number; label: string }> = [
  { id: "PREHEATER-C2-C4", num: 1, label: "Preheater" },
  { id: "CALCINER-01", num: 2, label: "Calciner" },
  { id: "KILN-01", num: 3, label: "Kiln" },
  { id: "COOLER-ORC-01", num: 4, label: "Cooler" },
];

const UNIT_ACTUATOR_KEYS: Record<UnitId, Array<keyof Actuators>> = {
  "PREHEATER-C2-C4": ["kiln_feed_tph"],
  "CALCINER-01": ["calciner_coal_tph", "tail_fan_amps"],
  "KILN-01": ["calciner_coal_tph"],
  "COOLER-ORC-01": ["head_fan_amps"],
};

const ALL_ACTUATOR_KEYS: Array<keyof Actuators> = [
  "calciner_coal_tph",
  "tail_fan_amps",
  "kiln_feed_tph",
  "head_fan_amps",
];

const SHORT_ACTUATOR_LABEL: Record<keyof Actuators, string> = {
  kiln_feed_tph: "Raw Meal",
  calciner_coal_tph: "Calciner Coal",
  tail_fan_amps: "Tail Fan",
  head_fan_amps: "Head Fan",
};

function safeNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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
  return `${(sc.title || sc.id || "").slice(0, 16)} #${rowStr}`;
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
  const [showAllSliders, setShowAllSliders] = useState(false);
  const [showMissingPopover, setShowMissingPopover] = useState(false);
  const [showRulesPopover, setShowRulesPopover] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"trend" | "impact" | "ask">("trend");
  const [showAllShifts, setShowAllShifts] = useState(false);
  const [chartHoverIdx, setChartHoverIdx] = useState<number | null>(null);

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

  useEffect(() => {
    const cat = inv?.category;
    if (cat === "sensor_fault_missing_data") {
      setSelectedUnit("COOLER-ORC-01");
    } else if (cat === "quality_or_draft_excursion" && (st?.free_lime_pct ?? 1) > 1.8) {
      setSelectedUnit("KILN-01");
    } else {
      setSelectedUnit("CALCINER-01");
    }
    setShowMissingPopover(false);
    setShowRulesPopover(false);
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

  const actualGj = safeNum(kpis?.actual_gj_t?.value, st ? st.effective_std_coal_kgce_t * 0.0293076 : 3.0);
  const expectedGj = safeNum(kpis?.expected_gj_t?.value, 3.0);
  const excessGj = Math.max(0, safeNum(kpis?.energy_deviation_gj_t?.value, actualGj - expectedGj));
  const devPct = safeNum(kpis?.energy_deviation_gj_t?.pct, 0);
  const clinkerTph = safeNum(kpis?.clinker_output_tph?.value, st?.clinker_prod_tph ?? 240);
  const clinkerDeltaPct = safeNum(kpis?.clinker_output_tph?.delta_pct, 0);
  const costExpH = safeNum(kpis?.cost_exposure_eur_h?.value, 0);
  const co2ExpH = safeNum(kpis?.co2_exposure_t_h?.value, 0);
  const adaptedGj = liveAdapted.after?.thermal_gj_t ?? actualGj;
  const isAdaptingDelta = Math.abs(adaptedGj - actualGj) >= 0.005;
  const missingCount = diagnose?.missing_data_and_uncertainties?.length ?? 0;

  const shortHeadline = useMemo(() => {
    if (!inv) return "Loading SCADA Telemetry...";
    if (inv.category === "thermal_energy_excess") {
      return `Energy +${devPct.toFixed(1)}% at steady output`;
    }
    if (inv.category === "sensor_fault_missing_data") {
      return "Frozen sensor — thermal actuation locked";
    }
    if (inv.category === "conflicting_measurements") {
      return "Sensor conflict — check calibration";
    }
    if (inv.category === "unknown_incident") {
      return "Unknown thermal anomaly — no guess";
    }
    if (inv.category === "normal_operation") {
      return "Optimal kiln run — no anomaly";
    }
    return inv.headline;
  }, [inv, devPct]);

  // Selected unit concise measured readout for bottom command dock
  const activeUnitId: UnitId =
    selectedUnit && UNIT_TABS.some((t) => t.id === selectedUnit)
      ? (selectedUnit as UnitId)
      : "CALCINER-01";

  const activeUnitReadout = useMemo(() => {
    const findShift = (id: string) =>
      (detect?.sensor_shifts ?? []).find((s) => s.semantic_id === id);
    if (activeUnitId === "PREHEATER-C2-C4") {
      const c4a = findShift("c4a_outlet_temp_c");
      const feed = findShift("kiln_feed_tph");
      return [
        c4a ? `C4A ${c4a.late_mean.toFixed(0)}°C (${c4a.delta >= 0 ? "+" : ""}${c4a.delta.toFixed(0)}°)` : `C4A ${safeNum(st?.c4a_outlet_temp_c).toFixed(0)}°C`,
        feed ? `Feed ${feed.late_mean.toFixed(0)} t/h (${feed.delta_pct >= 0 ? "+" : ""}${feed.delta_pct.toFixed(1)}%)` : `Feed ${safeNum(st?.actuators.kiln_feed_tph).toFixed(0)} t/h`,
      ];
    }
    if (activeUnitId === "KILN-01") {
      const drv = findShift("kiln_drive_amps");
      return [
        `Inlet ${safeNum(st?.kiln_inlet_temp_c).toFixed(0)}°C`,
        drv ? `Drive ${drv.late_mean.toFixed(0)} A (${drv.delta_pct >= 0 ? "+" : ""}${drv.delta_pct.toFixed(0)}%)` : `Drive ${safeNum(st?.kiln_drive_amps).toFixed(0)} A`,
      ];
    }
    if (activeUnitId === "COOLER-ORC-01") {
      const hot = findShift("secondary_air_temp_c");
      return [
        `f-CaO ${safeNum(st?.free_lime_pct).toFixed(2)}%`,
        hot ? `Hot Air ${hot.late_mean.toFixed(0)}°C (${hot.delta_pct >= 0 ? "+" : ""}${hot.delta_pct.toFixed(1)}%)` : `Hot Air ${safeNum(st?.secondary_air_temp_c).toFixed(0)}°C`,
      ];
    }
    const coal = findShift("calciner_coal_tph");
    const draft = findShift("kiln_hood_draft_pa");
    return [
      coal ? `Coal ${coal.late_mean.toFixed(1)} t/h (${coal.delta_pct >= 0 ? "+" : ""}${coal.delta_pct.toFixed(0)}%)` : `Coal ${safeNum(st?.actuators.calciner_coal_tph).toFixed(1)} t/h`,
      draft ? `Draft ${draft.late_mean.toFixed(0)} Pa (${draft.delta >= 0 ? "+" : ""}${draft.delta.toFixed(0)})` : `Draft ${safeNum(st?.kiln_hood_draft_pa).toFixed(0)} Pa`,
    ];
  }, [activeUnitId, detect?.sensor_shifts, st]);

  const sliderKeys = showAllSliders
    ? ALL_ACTUATOR_KEYS
    : UNIT_ACTUATOR_KEYS[activeUnitId];

  const activeSetpoints = (rec?.setpoint_table ?? []).filter((r) =>
    sliderKeys.includes(r.semantic_id),
  );

  // Sensitivity calculations for drawer Impact tab
  const fuelRatio = sensFuelEurGj / Math.max(0.1, safeNum(assumptions?.thermal_fuel_eur_per_gj, 5.5));
  const sensAnnualEur =
    (liveAdapted.savedFuelEurH * fuelRatio + liveAdapted.savedPowerEurH) * sensHours;
  const sensAnnualCo2T = liveAdapted.savedCo2TH * sensHours;
  const sensCombinedEur = sensAnnualEur + sensAnnualCo2T * sensEtsEurT;

  const openDrawer = (tab: "trend" | "impact" | "ask") => {
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  // Top-Left HUD embedded inside 3D Scene
  const topHudNode = (
    <div className="hud-glass hud-top-card" role="region" aria-label="Live plant telemetry HUD">
      <div className="hud-header-line">
        <div className="hud-title-row">
          <span
            className={`hud-sev-pill ${
              detect?.anomaly_detected
                ? inv?.severity === "high"
                  ? "bad"
                  : "warn"
                : "ok"
            }`}
          >
            {detect?.anomaly_detected ? (inv?.severity || "HIGH").toUpperCase() : "OPTIMAL"}
          </span>
          <strong className="hud-headline">{shortHeadline}</strong>
        </div>
        <div className="hud-meta-actions">
          <span className="hud-row-stamp mono num">
            Row #{st?.scada_row_idx?.toLocaleString() ?? "—"} · {st?.scada_timestamp?.slice(11, 16) ?? "—"}
          </span>
          <button
            type="button"
            className="hud-ctrl-btn mono"
            disabled={busy}
            onClick={() => onStepReplay(15)}
          >
            +15m
          </button>
        </div>
      </div>

      {/* Scenario Pills */}
      <div className="hud-scenario-row" role="group" aria-label="Historical incidents">
        {scenarios.map((sc) => {
          const active = sc.id === (inv?.scenario_id ?? st?.scenario_id);
          return (
            <button
              key={sc.id}
              type="button"
              disabled={busy}
              onClick={() => onSelectScenario(sc.id)}
              className={`hud-scenario-pill ${active ? "active" : ""}`}
              aria-pressed={active}
            >
              {shortScenarioLabel(sc)}
            </button>
          );
        })}
      </div>

      {/* 4 Compact Frosted KPI Chips inside 3D HUD */}
      <div className="hud-kpi-strip num">
        <button
          type="button"
          className={`hud-kpi-chip ${excessGj > 0.2 && detect?.anomaly_detected ? "alert" : ""}`}
          onClick={() => openDrawer("trend")}
          title="Open 6h thermal trend chart inside 3D view"
        >
          <span className="hud-kpi-label">Heat</span>
          <span className="hud-kpi-val mono">
            {actualGj.toFixed(2)}
            {isAdaptingDelta ? <em className="hud-arrow">→{adaptedGj.toFixed(2)}</em> : null} GJ/t
          </span>
          <span className={`hud-kpi-sub mono ${excessGj > 0.2 ? "bad" : "ok"}`}>
            Exp {expectedGj.toFixed(2)} ({devPct >= 0 ? "+" : ""}{devPct.toFixed(1)}%)
          </span>
        </button>

        <button
          type="button"
          className="hud-kpi-chip"
          onClick={() => openDrawer("trend")}
          title="Open output stability chart inside 3D view"
        >
          <span className="hud-kpi-label">Output</span>
          <span className="hud-kpi-val mono">{clinkerTph.toFixed(0)} t/h</span>
          <span className="hud-kpi-sub mono ok">
            {Math.abs(clinkerDeltaPct) < 2 ? "Steady ✓" : `${clinkerDeltaPct > 0 ? "+" : ""}${clinkerDeltaPct.toFixed(1)}%`}
          </span>
        </button>

        <button
          type="button"
          className="hud-kpi-chip"
          onClick={() => openDrawer("impact")}
          title="Open simulated financial impact inside 3D view"
        >
          <span className="hud-kpi-label">Cost</span>
          <span className={`hud-kpi-val mono ${liveAdapted.savedNetEurH >= 1 ? "ok" : costExpH > 50 ? "bad" : ""}`}>
            {liveAdapted.savedNetEurH >= 1
              ? `-€${Math.round(liveAdapted.savedNetEurH)}/h`
              : `€${Math.round(costExpH)}/h`}
          </span>
          <span className="hud-kpi-sub mono">
            {liveAdapted.savedNetEurH >= 1
              ? `Sim €${formatCompactMoney(liveAdapted.savedNetEurH * sensHours)}/yr`
              : `Calc €${formatCompactMoney(costExpH * sensHours)}/yr`}
          </span>
        </button>

        <button
          type="button"
          className="hud-kpi-chip"
          onClick={() => openDrawer("impact")}
          title="Open CO2 comparison inside 3D view"
        >
          <span className="hud-kpi-label">CO₂</span>
          <span className={`hud-kpi-val mono ${liveAdapted.savedCo2TH >= 0.05 ? "ok" : co2ExpH > 1 ? "bad" : ""}`}>
            {liveAdapted.savedCo2TH >= 0.05
              ? `-${liveAdapted.savedCo2TH.toFixed(2)} t/h`
              : `${co2ExpH.toFixed(2)} t/h`}
          </span>
          <span className="hud-kpi-sub mono">
            {liveAdapted.savedCo2TH >= 0.05
              ? `Sim ${Math.round(liveAdapted.savedCo2TH * sensHours).toLocaleString()} t/yr`
              : `Calc ${Math.round(co2ExpH * sensHours).toLocaleString()} t/yr`}
          </span>
        </button>
      </div>

      {/* Integrity / Missing Inputs Row inside HUD */}
      <div className="hud-honesty-row mono">
        <span>Conf {safeNum(diagnose?.confidence_pct).toFixed(0)}% · Data {safeNum(diagnose?.evidence_completeness_pct).toFixed(0)}%</span>
        {diagnose?.unknown_anomaly && (
          <span className="hud-warn-tag bad">Unknown Anomaly — Abstaining</span>
        )}
        {(diagnose?.conflicting_signals?.length ?? 0) > 0 && (
          <span className="hud-warn-tag warn" title={diagnose?.conflicting_signals?.[0]}>
            Conflict Detected
          </span>
        )}
        {missingCount > 0 && (
          <button
            type="button"
            className="hud-warn-btn"
            aria-expanded={showMissingPopover}
            onClick={() => setShowMissingPopover((v) => !v)}
          >
            ⚠ {missingCount} missing {showMissingPopover ? "▴" : "▾"}
          </button>
        )}
      </div>

      {showMissingPopover && missingCount > 0 && (
        <div className="hud-inline-popover">
          <div className="hud-popover-head">
            <strong className="mono">Unmeasured / Missing Instruments</strong>
            <button type="button" onClick={() => setShowMissingPopover(false)}>×</button>
          </div>
          <ul>
            {(diagnose?.missing_data_and_uncertainties ?? []).map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  // Unified Bottom Spatial Command Bar inside 3D Scene
  const bottomHudNode = (
    <div className="hud-glass hud-bottom-card" role="region" aria-label="On-scene detection and adaptation bar">
      {/* Left: Unit focus switcher + active deltas */}
      <div className="hud-unit-cluster">
        <div className="hud-unit-tabs" role="tablist" aria-label="Kiln unit selector">
          {UNIT_TABS.map((ut) => {
            const stInfo = unitStatuses[ut.id];
            const active = activeUnitId === ut.id;
            return (
              <button
                key={ut.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`hud-unit-tab ${active ? "active" : ""}`}
                onClick={() => setSelectedUnit(ut.id)}
              >
                <span className={`hud-dot ${stInfo?.level || "ok"}`} aria-hidden="true" />
                <span>{ut.num}. {ut.label}</span>
              </button>
            );
          })}
        </div>
        <div className="hud-unit-readout mono num">
          {activeUnitReadout.map((txt, idx) => (
            <span key={idx} className="hud-readout-pill">
              {txt}
            </span>
          ))}
        </div>
      </div>

      {/* Center: Synchronized Adapt Sliders */}
      <div className="hud-adapt-cluster">
        <div className="hud-preset-btns">
          <button
            type="button"
            className={`hud-ctrl-btn ${!isCustomWhatIf ? "primary" : ""}`}
            onClick={onResetToAi}
          >
            AI Target
          </button>
          <button
            type="button"
            className="hud-ctrl-btn"
            onClick={onResetToCurrent}
          >
            Baseline
          </button>
          <button
            type="button"
            className={`hud-ctrl-btn ${showAllSliders ? "active" : ""}`}
            onClick={() => setShowAllSliders((v) => !v)}
          >
            {showAllSliders ? "Focused" : "All 4"}
          </button>
        </div>

        <div className="hud-sliders-grid">
          {activeSetpoints.map((row) => {
            const val = draftActuators?.[row.semantic_id] ?? row.proposed;
            const changed = Math.abs(val - row.current) >= 0.05;
            return (
              <label key={row.semantic_id} className="hud-slider-item">
                <div className="hud-slider-meta mono num">
                  <span>{SHORT_ACTUATOR_LABEL[row.semantic_id]}</span>
                  <strong style={{ color: changed ? "#38bdf8" : "#f1f5f9" }}>
                    {row.current.toFixed(1)}
                    {changed ? ` → ${val.toFixed(1)}` : ""} {row.eng_unit}
                  </strong>
                </div>
                <input
                  type="range"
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
      </div>

      {/* Right: 7-Rule Guardrails + Approve Replay */}
      <div className="hud-action-cluster">
        <div style={{ position: "relative" }}>
          <button
            type="button"
            className={`hud-guardrail-pill mono ${guardrailOk ? "ok" : "bad"}`}
            aria-expanded={showRulesPopover}
            onClick={() => setShowRulesPopover((v) => !v)}
          >
            <span>
              {liveVer?.passed_count ?? 0}/{liveVer?.total_rules ?? 7}{" "}
              {guardrailBlocked ? "BLOCKED" : "SAFE"}
            </span>
            <span className="hud-rule-dots" aria-hidden="true">
              {(liveVer?.rules ?? []).map((r) => (
                <i
                  key={r.rule_id}
                  className={
                    r.status === "BLOCKED" ? "bad" : r.status === "WARN" ? "warn" : "ok"
                  }
                />
              ))}
            </span>
          </button>

          {showRulesPopover && (
            <div className="hud-rules-popover">
              <div className="hud-popover-head">
                <strong className="mono">7 Deterministic Guardrails (Non-SIL)</strong>
                <button type="button" onClick={() => setShowRulesPopover(false)}>×</button>
              </div>
              <div className="hud-rules-list">
                {(liveVer?.rules ?? []).map((r) => (
                  <div key={r.rule_id} className="hud-rule-row">
                    <span className={`hud-sev-pill ${r.status === "BLOCKED" ? "bad" : r.status === "WARN" ? "warn" : "ok"}`}>
                      {r.status}
                    </span>
                    <span className="mono" style={{ color: "#e2e8f0" }}>{r.rule_id}</span>
                    <span className="mono" style={{ color: "#94a3b8" }}>{r.measured_or_projected}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          className="hud-apply-btn"
          disabled={busy || guardrailBlocked}
          onClick={onApprove}
        >
          {guardrailBlocked ? "Blocked" : "Apply to Replay"}
        </button>
        <button
          type="button"
          className="hud-ctrl-btn"
          disabled={busy}
          onClick={onReject}
        >
          Hold
        </button>
      </div>
    </div>
  );

  // Floating Glass Drawer inside right edge of 3D view (closed by default)
  const overlayDrawerNode = drawerOpen ? (
    <aside className="hud-glass hud-drawer" aria-label="3D Trends and Impact drawer">
      <div className="hud-drawer-head">
        <div className="hud-drawer-tabs" role="tablist">
          {(
            [
              { id: "trend", label: "6h Trend" },
              { id: "impact", label: "Impact" },
              { id: "ask", label: "Ask AI" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={drawerTab === t.id}
              className={`hud-ctrl-btn ${drawerTab === t.id ? "active" : ""}`}
              onClick={() => setDrawerTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="hud-ctrl-btn"
          aria-label="Close overlay drawer"
          onClick={() => setDrawerOpen(false)}
        >
          ×
        </button>
      </div>

      <div className="hud-drawer-body">
        {drawerTab === "trend" && (
          <div className="hud-drawer-stack">
            <div className="hud-drawer-chart-sheet">
              <EnergyAnomalyChart
                series={detect?.series_6h}
                onsetTimestamp={detect?.onset_timestamp}
                modelName={detect?.model_name}
                hoverIdx={chartHoverIdx}
                onHoverIdxChange={setChartHoverIdx}
              />
              <div style={{ marginTop: 10 }}>
                <OutputVsDriversChart
                  series={detect?.series_6h}
                  onsetTimestamp={detect?.onset_timestamp}
                  hoverIdx={chartHoverIdx}
                  onHoverIdxChange={setChartHoverIdx}
                />
              </div>
            </div>

            <button
              type="button"
              className="hud-ctrl-btn mono"
              onClick={() => setShowAllShifts((v) => !v)}
            >
              {showAllShifts
                ? "Hide measured sensor deltas ▴"
                : `Measured sensor table (${detect?.sensor_shifts?.length ?? 0}) ▾`}
            </button>

            {showAllShifts && (
              <div className="hud-drawer-chart-sheet table-scroll">
                <table className="eng-table compact-table">
                  <thead>
                    <tr>
                      <th>Sensor</th>
                      <th className="num">Early → Late</th>
                      <th className="num">Delta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(detect?.sensor_shifts ?? []).map((s) => (
                      <tr key={s.semantic_id}>
                        <td>{s.label}</td>
                        <td className="num mono">
                          {s.early_mean.toFixed(1)} → {s.late_mean.toFixed(1)} {s.unit}
                        </td>
                        <td className="num mono">
                          {s.delta > 0 ? "+" : ""}{s.delta.toFixed(1)} ({s.delta_pct.toFixed(1)}%)
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {drawerTab === "impact" && (
          <div className="hud-drawer-stack">
            <div className="hud-drawer-chart-sheet">
              <BeforeAfterImpactChart before={beforeSnap} after={liveAdapted.after} />
            </div>

            <div className="hud-sens-card">
              <label className="hud-slider-item">
                <div className="hud-slider-meta mono num">
                  <span>Operating hours/yr</span>
                  <strong>{sensHours.toLocaleString()} h</strong>
                </div>
                <input
                  type="range"
                  min={4000}
                  max={8760}
                  step={250}
                  value={sensHours}
                  onChange={(e) => setSensHours(parseInt(e.target.value, 10))}
                />
              </label>
              <label className="hud-slider-item">
                <div className="hud-slider-meta mono num">
                  <span>Thermal fuel €/GJ</span>
                  <strong>€{sensFuelEurGj.toFixed(1)}</strong>
                </div>
                <input
                  type="range"
                  min={3.0}
                  max={10.0}
                  step={0.5}
                  value={sensFuelEurGj}
                  onChange={(e) => setSensFuelEurGj(parseFloat(e.target.value))}
                />
              </label>
              <label className="hud-slider-item">
                <div className="hud-slider-meta mono num">
                  <span>EU ETS CO₂ €/t</span>
                  <strong>€{sensEtsEurT.toFixed(0)}</strong>
                </div>
                <input
                  type="range"
                  min={30}
                  max={120}
                  step={5}
                  value={sensEtsEurT}
                  onChange={(e) => setSensEtsEurT(parseFloat(e.target.value))}
                />
              </label>

              <div className="hud-sens-summary mono num">
                <div>
                  Annualized (Simulated):{" "}
                  <strong style={{ color: "#6ee7b7" }}>
                    €{Math.round(sensCombinedEur).toLocaleString()}/yr
                  </strong>{" "}
                  ({Math.round(sensAnnualCo2T).toLocaleString()} t CO₂/yr)
                </div>
                <button
                  type="button"
                  className="hud-ctrl-btn"
                  onClick={() => onOpenTab("reliability")}
                >
                  Open Reliability →
                </button>
              </div>
            </div>
          </div>
        )}

        {drawerTab === "ask" && (
          <div className="hud-drawer-stack">
            <div className="qa-chips-row">
              {[
                "Why did energy rise while output stayed flat?",
                "What sensors are missing or frozen?",
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="hud-ctrl-btn"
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
                className="hud-text-input"
                value={question}
                onChange={(e) => onQuestionChange(e.target.value)}
                placeholder="Ask about 3D state or SOPs..."
                aria-label="Ask telemetry question"
              />
              <button
                type="submit"
                className="hud-apply-btn"
                disabled={qaBusy || !question.trim()}
              >
                {qaBusy ? "..." : "Ask"}
              </button>
            </form>
            {qaReply && (
              <div className="hud-qa-answer">
                {qaReply.structured_answer?.diagnosis || qaReply.answer}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  ) : null;

  return (
    <div className="spatial-studio-stage">
      {st && ot ? (
        <Kiln3DScene
          fullViewport
          hideBuiltInDock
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
          topHud={topHudNode}
          bottomHud={bottomHudNode}
          overlayDrawer={overlayDrawerNode}
          extraToolbarControls={
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              className={`hud-ctrl-btn mono ${drawerOpen ? "primary" : ""}`}
            >
              {drawerOpen ? "Hide Trends" : "Trends & Impact"}
            </button>
          }
        />
      ) : (
        <div className="empty-box">3D Digital Twin awaits SCADA telemetry.</div>
      )}
    </div>
  );
};
