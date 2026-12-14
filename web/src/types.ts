import {
  DataLineagePayload,
  LineageSourceItem,
  ModelComparisonEntry,
  ModelValidationMetric,
  OriginBadgeType,
} from "./DataLineagePanel";
import { MultiVerticalPayload } from "./MultiVerticalPanel";
import type { LiveTicker } from "./LiveTelemetryPanel";

export type {
  DataLineagePayload,
  LineageSourceItem,
  LiveTicker,
  ModelComparisonEntry,
  ModelValidationMetric,
  OriginBadgeType,
};

export interface Actuators {
  kiln_feed_tph: number;
  calciner_coal_tph: number;
  tail_fan_amps: number;
  head_fan_amps: number;
}

export interface PlantState {
  scada_row_idx: number;
  scada_timestamp: string;
  market_time_label: string;
  scenario_id: string;
  actuators: Actuators;
  free_lime_pct: number;
  alumina_iron_ratio: number;
  kiln_unit_power_kwh_t: number;
  std_coal_kgce_t: number;
  secondary_air_temp_c: number;
  tertiary_air_temp_c: number;
  kiln_inlet_temp_c: number;
  c4a_outlet_temp_c: number;
  c4b_outlet_temp_c: number;
  c2a_outlet_temp_c: number;
  id_fan_inlet_temp_c: number;
  kiln_drive_amps: number;
  feed_hoist_amps: number;
  kiln_hood_draft_pa: number;
  c2a_outlet_press_pa: number;
  id_fan_inlet_press_pa: number;
  effective_unit_power_kwh_t: number;
  effective_std_coal_kgce_t: number;
  effective_secondary_air_c: number;
  clinker_prod_tph: number;
  gross_kiln_Make_mw: number;
  orc_waste_heat_mw: number;
  net_grid_power_mw: number;
  epex_price_eur_mwh: number;
  grid_carbon_g_kwh: number;
  elec_cost_eur_h: number;
  coal_cost_eur_h: number;
  net_operating_cost_eur_h: number;
  grid_co2_kg_h: number;
}

export interface InterlockRule {
  rule_id: string;
  title: string;
  status: "PASS" | "WARN" | "BLOCKED";
  measured_or_projected: string;
  limit_spec: string;
  detail: string;
  sop_ref: string;
}

export interface TrajectoryPoint {
  step: number;
  horizon_min: number;
  epex_eur_mwh: number;
  candidate_mw: number;
  baseline_mw: number;
  candidate_free_lime: number;
  baseline_free_lime: number;
  candidate_draft_pa: number;
  baseline_draft_pa: number;
}

export interface VerificationResult {
  approved_to_stage: boolean;
  overall_status: "ALL_GUARDRAILS_PASSED" | "PASS_WITH_WARNINGS" | "BLOCKED" | "VERIFIED_SAFE" | string;
  guardrail_disclaimer?: string;
  passed_count: number;
  total_rules: number;
  blocked_reasons: string[];
  rules: InterlockRule[];
  impact: {
    delta_net_cost_eur_h: number;
    hourly_savings_eur_h: number;
    delta_elec_cost_eur_h: number;
    delta_power_mw: number;
    delta_grid_co2_kg_h: number;
    four_hour_cumulative_savings_eur: number;
    projected_1h: {
      free_lime_pct: number;
      kiln_inlet_temp_c: number;
      kiln_hood_draft_pa: number;
      net_power_mw: number;
      clinker_tph: number;
      free_lime_pi80?: number;
      kiln_inlet_pi80?: number;
      kiln_hood_draft_pi80?: number;
    };
  };
  trajectory_4h: TrajectoryPoint[];
}

export interface SetpointRow {
  semantic_id: keyof Actuators;
  ot_tag: string;
  raw_column: string;
  label: string;
  eng_unit: string;
  current: number;
  proposed: number;
  delta: number;
  hard_min: number;
  hard_max: number;
  changed: boolean;
}

export interface CitedSop {
  sop_id: string;
  title: string;
  safety_constraint: string;
  section_id?: string;
  heading?: string;
  source_doc?: string;
  passage_excerpt?: string;
  bm25_score?: number;
  confidence?: number;
}

export interface StructuredAnalysis {
  diagnosis: string;
  evidence: string[];
  possible_causes: string[];
  recommended_next_steps: string[];
  uncertainties: string[];
  sop_references: Array<{ sop_id: string; section: string; confidence: number }>;
  insufficient_evidence: boolean;
}

export interface CandidateTradeoff {
  strategy_id: string;
  label: string;
  selected: boolean;
  tier1_feasible: boolean;
  guardrails_passed: number;
  total_rules: number;
  blocked_reasons: string[];
  tier2_constraint_gap: number;
  tier3_cost_delta_eur_h: number;
  tier3_co2_delta_kg_h: number;
  tier4_intervention_pct: number;
  projected_1h_fcao: number;
  projected_1h_draft: number;
  why_ranked: string;
}

export interface Recommendation {
  strategy_id: string;
  engine_mode: string;
  llm_live_active: boolean;
  latency_ms: number;
  headline: string;
  diagnosis: string;
  deterministic_rationale: string;
  cited_sops: CitedSop[];
  sop_insufficient_evidence?: boolean;
  structured_analysis?: StructuredAnalysis;
  optimization_method?: string;
  candidate_tradeoffs?: CandidateTradeoff[];
  read_only_tools_available?: string[];
  proposed_actuators: Actuators;
  setpoint_table: SetpointRow[];
  verification: VerificationResult;
  tool_trace: Array<{ step: number; tool: string; status: string; output: string }>;
  candidates_evaluated: number;
}

export interface StructuredQaAnswer {
  diagnosis?: string;
  answer?: string;
  evidence?: string[];
  possible_causes?: string[];
  recommended_next_steps?: string[];
  uncertainties?: string[];
  sop_references?: Array<{ sop_id: string; section?: string; confidence?: number }>;
  insufficient_evidence?: boolean;
}

export interface QaReply {
  answer: string;
  mode: string;
  cited_sops: string[];
  insufficient_evidence?: boolean;
  structured_answer?: StructuredQaAnswer | null;
}

export interface OtPacket {
  semantic_id: string;
  ot_tag: string;
  raw_column: string;
  opc_node: string;
  unit_id: string;
  area: string;
  label: string;
  role: string;
  eng_unit: string;
  is_sampled_hold: boolean;
  value: number;
  normal_min: number;
  normal_max: number;
  hard_min: number;
  hard_max: number;
  samples: number[];
  status: "GOOD" | "FROZEN" | "DROPOUT";
  opc_quality: string;
  sigma_8: number;
  diagnostic: string;
  soft_sensor_value: number | null;
  in_normal_envelope: boolean;
}

export interface RealHistoryPoint {
  row_idx: number;
  timestamp: string;
  full_timestamp: string;
  free_lime_pct: number;
  kiln_inlet_temp_c: number;
  secondary_air_temp_c: number;
  kiln_drive_amps: number;
  kiln_hood_draft_pa: number;
  kiln_feed_tph: number;
  calciner_coal_tph: number;
}

export interface BootstrapPayload {
  plant_catalog: {
    plant: {
      enterprise: string;
      site_id: string;
      site_name: string;
      bidding_zone: string;
    };
    sops: Array<{
      sop_id: string;
      title: string;
      unit_id: string;
      rule_summary: string;
      safety_constraint: string;
    }>;
  };
  real_data_provenance: {
    kiln_scada_rows: number;
    kiln_clean_train_rows: number;
    kiln_eligible_active_rows?: number;
    kiln_sampled_model_rows?: number;
    kiln_time_range: string;
    model_validation: Record<string, ModelValidationMetric>;
    substation_15m: {
      dataset: string;
      row_count: number;
      by_load_type: Record<
        string,
        {
          intervals_15m: number;
          avg_kwh_15m: number;
          max_kwh_15m: number;
          avg_reactive_kvarh: number;
          avg_power_factor_pct: number;
        }
      >;
      sample_24h: Array<{
        slot: number;
        timestamp: string;
        usage_kwh_15m: number;
        active_kw: number;
        reactive_kvarh: number;
        power_factor_pct: number;
        load_type: string;
      }>;
    };
    german_cement_plants: {
      source: string;
      count: number;
      featured: Array<{
        uid: string;
        city: string;
        state: string;
        plant_type: string;
        production_type: string;
        capacity_mtpa: number | null;
        owner_name: string;
        lat: number | null;
        lon: number | null;
      }>;
    };
    ruedersdorf_live: {
      weather: {
        live: boolean;
        source: string;
        temperature_c: number;
        humidity_pct: number;
        pressure_hpa: number;
        wind_kmh: number;
        observed_at: string;
      };
      efue_cems: {
        live_reachable: boolean;
        portal_url: string;
        quirk_note: string;
        payload_bytes: number;
        png_dimensions: string | null;
        sha256_12: string | null;
        limits_17_bimschv: Array<{ component: string; daily_limit: number; unit: string }>;
      };
      mastr: {
        source: string;
        target_operator_abr: string;
        target_operator_name: string;
        orc_waste_heat_total_mw: number;
        units: Array<{
          mastr_nr: string;
          name: string;
          subtype: string;
          operator: string;
          netto_mw: number;
          commissioned: string;
        }>;
      };
    };
  };
  scenarios: Array<{
    id: string;
    scada_row_idx: number;
    title: string;
    badge: string;
    summary: string;
  }>;
  state: PlantState;
  real_history_60m: RealHistoryPoint[];
  market: {
    source: string;
    source_label: string;
    live: boolean;
    bidding_zone: string;
    fetched_at: string;
    cursor_idx: number;
    slots: Array<{
      idx: number;
      label: string;
      price_eur_mwh: number;
      carbon_g_kwh: number;
    }>;
  };
  ot: {
    summary: {
      scada_row_idx: number;
      scada_timestamp: string;
      total_tags: number;
      good_tags: number;
      fault_count: number;
      frozen_count: number;
      dropout_count: number;
      excursion_count: number;
      soft_sensors: {
        secondary_air_temp_c: number;
        kiln_unit_power_kwh_t: number;
        std_coal_kgce_t: number;
      };
    };
    packets: OtPacket[];
  };
  recommendation: Recommendation;
  multi_vertical: MultiVerticalPayload;
  story: {
    status_level: "critical" | "warning" | "locked" | "healthy";
    headline_simple: string;
    what_is_happening: string;
    why_it_matters: string;
    what_ai_proposes: string;
    action_pills: string[];
    scenario_plain_labels: Record<string, { short_title: string; plain_sub: string }>;
  };
  data_lineage: DataLineagePayload;
  metric_glossary: Record<
    string,
    { label_plain: string; plain_explanation: string; origin_badge: OriginBadgeType }
  >;
  shift_logs: Array<{
    id?: number;
    timestamp: string;
    author: string;
    area: string;
    note: string;
  }>;
  audit_trail: Array<{
    id: number;
    created_at: string;
    event_type: string;
    scenario_id: string;
    actor: string;
    summary: string;
  }>;
  llm_configured: boolean;
  live_ticker?: LiveTicker | null;
  investigation?: InvestigationPayload | null;
  model_evaluation?: ModelEvaluationPayload | null;
}

export type InvestigationCategory =
  | "thermal_energy_excess"
  | "sensor_fault_missing_data"
  | "conflicting_measurements"
  | "quality_or_draft_excursion"
  | "unknown_incident"
  | "normal_operation";

export type InvestigationSeverity = "high" | "medium" | "low";

export interface InvestigationKpiActual {
  value: number;
  unit: string;
  origin: string;
  formula?: string;
}

export interface InvestigationKpiExpected {
  value: number;
  unit: string;
  origin: string;
  pi80: number;
  model: string;
}

export interface InvestigationKpiDeviation {
  value: number;
  unit: string;
  pct: number;
  origin: string;
}

export interface InvestigationKpiOutput {
  value: number;
  unit: string;
  delta_pct: number;
  raw_feed_tph: number;
  origin: string;
}

export interface InvestigationKpiCostExposure {
  value: number;
  annualized_eur_yr: number;
  origin: string;
}

export interface InvestigationKpiCo2Exposure {
  value: number;
  annualized_t_yr: number;
  origin: string;
}

export interface InvestigationSeriesPoint {
  row_idx: number;
  t: string;
  actual_gj_t: number;
  expected_gj_t: number;
  expected_upper_gj_t: number;
  clinker_tph: number;
  feed_tph: number;
  calciner_coal_tph: number;
  c4a_temp_c: number;
  draft_pa: number;
  c2a_press_pa: number;
  sec_air_c: number;
  drive_amps: number;
  is_anomaly: boolean;
}

export interface InvestigationSensorShift {
  semantic_id: string;
  label: string;
  unit: string;
  early_mean: number;
  late_mean: number;
  delta: number;
  delta_pct: number;
  direction: string;
  origin: string;
  interpretation: string;
}

export interface InvestigationPipelineStage {
  stage: string;
  status: string;
  detail: string;
}

export interface InvestigationRootCause {
  title: string;
  likelihood: string;
  supporting_evidence: string;
  sensor_tags: string[];
}

export interface InvestigationImmediateAction {
  action: string;
  from_val: string;
  to_val: string;
  rationale: string;
}

export interface InvestigationAssumptions {
  kgce_to_gj: number;
  pulv_coal_lhv_gj_t: number;
  thermal_fuel_eur_per_gj: number;
  coal_co2_t_per_gj: number;
  ets_carbon_eur_per_t: number;
  operating_hours_per_year: number;
  epex_eur_per_mwh: number;
}

export interface InvestigationBeforeAfterSnapshot {
  thermal_gj_t: number;
  net_power_mw: number;
  fuel_cost_eur_h: number;
  power_cost_eur_h: number;
  total_energy_cost_eur_h: number;
  co2_t_h: number;
  free_lime_pct: number;
  origin: string;
}

export interface InvestigationSimulatedSavings {
  energy_gj_t: number;
  energy_gj_h: number;
  energy_gj_yr: number;
  fuel_cost_eur_h: number;
  power_cost_delta_eur_h: number;
  net_cost_eur_h: number;
  net_cost_eur_yr: number;
  co2_t_h: number;
  co2_t_yr: number;
  carbon_ets_value_eur_yr: number;
  origin: string;
  disclaimer: string;
}

export interface InvestigationPayload {
  scenario_id: string;
  headline: string;
  subheadline: string;
  category: InvestigationCategory;
  severity: InvestigationSeverity;
  overview: {
    summary: string;
    kpis: {
      actual_gj_t: InvestigationKpiActual;
      expected_gj_t: InvestigationKpiExpected;
      energy_deviation_gj_t: InvestigationKpiDeviation;
      clinker_output_tph: InvestigationKpiOutput;
      cost_exposure_eur_h: InvestigationKpiCostExposure;
      co2_exposure_t_h: InvestigationKpiCo2Exposure;
    };
  };
  detect: {
    anomaly_detected: boolean;
    onset_timestamp: string;
    duration_min: number;
    peak_deviation_gj_t: number;
    severity_ratio_pi80: number;
    model_name: string;
    series_6h: InvestigationSeriesPoint[];
    sensor_shifts: InvestigationSensorShift[];
  };
  diagnose: {
    pipeline_stages: InvestigationPipelineStage[];
    primary_diagnosis: string;
    confidence_pct: number;
    evidence_completeness_pct: number;
    root_causes: InvestigationRootCause[];
    missing_data_and_uncertainties: string[];
    recommended_next_investigations: string[];
    conflicting_signals: string[];
    unknown_anomaly: boolean;
  };
  recommend: {
    operator_summary: string;
    immediate_actions: InvestigationImmediateAction[];
    field_checks: string[];
  };
  impact: {
    assumptions: InvestigationAssumptions;
    before_after: {
      before: InvestigationBeforeAfterSnapshot;
      after_simulated: InvestigationBeforeAfterSnapshot;
    };
    simulated_savings: InvestigationSimulatedSavings;
  };
}

export interface EvaluationAssertion {
  name: string;
  passed: boolean;
  detail: string;
}

export interface EvaluationCase {
  case_id: string;
  category: string;
  title: string;
  data_origin: string;
  passed: boolean;
  runtime_ms: number;
  expected_behavior: string;
  observed_summary: string;
  observed_metrics: Record<string, unknown>;
  assertions: EvaluationAssertion[];
}

export interface EvaluationPayload {
  executed_at_utc: string;
  total_cases: number;
  passed_cases: number;
  pass_rate_pct: number;
  total_runtime_ms: number;
  cases: EvaluationCase[];
  limitations: string[];
}

export interface ModelEvaluationRow {
  model: string;
  target?: string;
  mae?: number | null;
  rmse?: number | null;
  r2?: number | null;
  pi80_halfwidth?: number | null;
  pi80_coverage?: number | null;
  train_rows?: number | null;
  test_rows?: number | null;
  cv_folds?: number | null;
  purge_gap_min?: number | null;
  note?: string;
  selected?: boolean;
}

export type ModelEvaluationPayload = Record<string, unknown>;
