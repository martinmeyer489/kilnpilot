export interface Actuators {
  kiln_feed_tph: number;
  fuel_thermal_mw: number;
  alt_fuel_share_pct: number;
  id_fan_rpm_pct: number;
  mill_throughput_tph: number;
  separator_rpm: number;
}

export interface PlantState {
  step_idx: number;
  timestamp_label: string;
  scenario_id: string;
  actuators: Actuators;
  disturbances: {
    rdf_moisture_pct: number;
    ambient_temp_c: number;
    cement_dispatch_tph: number;
    clinker_grindability_idx: number;
    frozen_pyrometer_value_c: number | null;
  };
  true_burning_zone_temp_c: number;
  burning_zone_temp_c: number;
  backend_o2_pct: number;
  kiln_drive_amps: number;
  nox_mg_nm3: number;
  free_lime_pct: number;
  blaine_cm2_g: number;
  clinker_silo_pct: number;
  cement_silo_pct: number;
  clinker_prod_tph: number;
  kiln_aux_power_mw: number;
  mill_power_mw: number;
  total_power_mw: number;
  specific_power_kwh_t_cem: number;
  specific_thermal_mj_t_clinker: number;
  epex_price_eur_mwh: number;
  grid_carbon_g_kwh: number;
  elec_cost_eur_h: number;
  alt_fuel_savings_eur_h: number;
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
  candidate_cost_eur_h: number;
  baseline_cost_eur_h: number;
  candidate_free_lime: number;
  baseline_free_lime: number;
  candidate_cem_silo_pct: number;
  baseline_cem_silo_pct: number;
}

export interface VerificationResult {
  approved_to_stage: boolean;
  overall_status: "VERIFIED_SAFE" | "PASS_WITH_WARNINGS" | "BLOCKED";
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
      burning_zone_temp_c: number;
      backend_o2_pct: number;
      free_lime_pct: number;
      nox_mg_nm3: number;
      blaine_cm2_g: number;
      total_power_mw: number;
      cement_silo_4h_pct: number;
      clinker_silo_4h_pct: number;
    };
  };
  trajectory_4h: TrajectoryPoint[];
}

export interface SetpointRow {
  semantic_id: keyof Actuators;
  ot_tag: string;
  label: string;
  eng_unit: string;
  current: number;
  proposed: number;
  delta: number;
  hard_min: number;
  hard_max: number;
  changed: boolean;
}

export interface Recommendation {
  strategy_id: string;
  engine_mode: string;
  llm_live_active: boolean;
  latency_ms: number;
  headline: string;
  diagnosis: string;
  deterministic_rationale: string;
  cited_sops: Array<{ sop_id: string; title: string; safety_constraint: string }>;
  proposed_actuators: Actuators;
  setpoint_table: SetpointRow[];
  verification: VerificationResult;
  tool_trace: Array<{ step: number; tool: string; status: string; output: string }>;
  candidates_evaluated: number;
}

export interface OtPacket {
  semantic_id: string;
  ot_tag: string;
  opc_node: string;
  unit_id: string;
  area: string;
  label: string;
  role: string;
  eng_unit: string;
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

export interface BootstrapPayload {
  plant_catalog: {
    plant: {
      enterprise: string;
      site_id: string;
      site_name: string;
      bidding_zone: string;
      units: Array<{
        unit_id: string;
        area: string;
        name: string;
        upstream: string[];
        downstream: string[];
        rated_capacity: string;
      }>;
    };
    sops: Array<{
      sop_id: string;
      title: string;
      unit_id: string;
      rule_summary: string;
      safety_constraint: string;
    }>;
  };
  scenarios: Array<{
    id: string;
    title: string;
    badge: string;
    summary: string;
  }>;
  state: PlantState;
  history: Array<{
    step_idx: number;
    label: string;
    burning_zone_temp_c: number;
    backend_o2_pct: number;
    free_lime_pct: number;
    nox_mg_nm3: number;
    total_power_mw: number;
    epex_price_eur_mwh: number;
    cement_silo_pct: number;
  }>;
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
      total_tags: number;
      good_tags: number;
      fault_count: number;
      excursion_count: number;
      soft_sensor_burning_zone_c: number;
    };
    packets: OtPacket[];
  };
  recommendation: Recommendation;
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
}
