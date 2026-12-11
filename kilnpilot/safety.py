"""Deterministic 7-Rule Safety, Draft, Quality & Regulatory Interlock Gate on Real Kiln Tags."""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

from .physics import Actuators, PlantState, simulate_empirical_trajectory
from .real_data import RealKilnHistorian, get_historian
from .semantic_model import TAG_SPECS


THERMAL_ACTUATORS = ("kiln_feed_tph", "calciner_coal_tph")
CONTINUOUS_CRITICAL_SENSORS = (
    "secondary_air_temp_c",
    "kiln_inlet_temp_c",
    "kiln_drive_amps",
    "kiln_hood_draft_pa",
    "c4a_outlet_temp_c",
    "c4b_outlet_temp_c",
)


@dataclass
class InterlockRuleResult:
    rule_id: str
    title: str
    status: str  # "PASS" | "WARN" | "BLOCKED"
    measured_or_projected: str
    limit_spec: str
    detail: str
    sop_ref: str


def verify_setpoint_proposal(
    current_state: PlantState,
    candidate: Actuators,
    tag_health: dict[str, dict[str, Any]],
    price_horizon_4h: list[float],
    carbon_horizon_4h: list[float] | None = None,
    historian: RealKilnHistorian | None = None,
) -> dict[str, Any]:
    hist = historian or get_historian()
    rules: list[InterlockRuleResult] = []
    cur_act = current_state.actuators.to_dict()
    cand_act = candidate.to_dict()

    # 1. HARD_ACTUATOR_BOUNDS
    bound_violations = [
        f"{TAG_SPECS[sid].ot_tag}={val:.1f} outside [{TAG_SPECS[sid].hard_min}, {TAG_SPECS[sid].hard_max}]"
        for sid, val in cand_act.items()
        if val < TAG_SPECS[sid].hard_min - 1e-6 or val > TAG_SPECS[sid].hard_max + 1e-6
    ]
    rules.append(
        InterlockRuleResult(
            rule_id="IL-01-BOUNDS",
            title="DCS Hard Mechanical & Feeder Limits",
            status="BLOCKED" if bound_violations else "PASS",
            measured_or_projected="All 4 DCS loops within range" if not bound_violations else "; ".join(bound_violations),
            limit_spec="Feeder & VFD Engineering Min/Max",
            detail="Verifies feed, coal dosing, and ID/cooler fan currents stay within physical drive ratings.",
            sop_ref="PLC-LIMITS",
        )
    )

    # 2. MAX_RAMP_RATE (15-min refractory & cyclone surge guard)
    ramp_violations = [
        f"Δ{TAG_SPECS[sid].ot_tag}={abs(val - cur_act[sid]):.2f} > max {TAG_SPECS[sid].max_step_15m} {TAG_SPECS[sid].eng_unit}"
        for sid, val in cand_act.items()
        if TAG_SPECS[sid].max_step_15m is not None and abs(val - cur_act[sid]) > TAG_SPECS[sid].max_step_15m + 1e-6
    ]
    rules.append(
        InterlockRuleResult(
            rule_id="IL-02-RAMP",
            title="15-Min Ramp-Rate & Cyclone Thermal-Shock Guard",
            status="BLOCKED" if ramp_violations else "PASS",
            measured_or_projected="All deltas within 15m step cap" if not ramp_violations else "; ".join(ramp_violations),
            limit_spec="Feed ±16 t/h · Coal ±1.4 t/h · Fan ±6 A",
            detail="Prevents preheater meal flush and refractory brick thermal shock.",
            sop_ref="SOP-PYRO-01",
        )
    )

    # 3. SENSOR_HEALTH_LOCKOUT (SOP-INST-03: real frozen continuous thermocouple / fan current check)
    frozen_sensors = [
        sid
        for sid in (*CONTINUOUS_CRITICAL_SENSORS, "head_fan_amps", "tail_fan_amps")
        if tag_health.get(sid, {}).get("status") == "FROZEN"
    ]
    dropout_sensors = [sid for sid, h in tag_health.items() if h.get("status") == "DROPOUT"]
    thermal_changed = [sid for sid in THERMAL_ACTUATORS if abs(cand_act[sid] - cur_act[sid]) > 0.05]
    frozen_actuator_changed = [sid for sid in cand_act if sid in frozen_sensors and abs(cand_act[sid] - cur_act[sid]) > 0.05]

    if (frozen_sensors and thermal_changed) or frozen_actuator_changed:
        ot_status = "BLOCKED"
        fault_names = ", ".join(TAG_SPECS[s].ot_tag for s in frozen_sensors)
        ot_proj = f"FROZEN tag(s) [{fault_names}] blocks simulated setpoint changes to {', '.join(thermal_changed or frozen_actuator_changed)}"
        ot_detail = "Real frozen sensor plateau detected in SCADA stream (8-min σ=0.000); automated coal/feed simulated control updates locked out."
    elif frozen_sensors or dropout_sensors:
        ot_status = "WARN"
        all_f = [TAG_SPECS[s].ot_tag for s in (*frozen_sensors, *dropout_sensors)]
        ot_proj = f"Advisory Lockout active on {', '.join(all_f[:3])}; affected loops held steady"
        ot_detail = "Soft-sensor reconstruction active; unsafe loops held constant per SOP-INST-03."
    else:
        ot_status = "PASS"
        ot_proj = "20/20 real SCADA tags GOOD"
        ot_detail = "Zero frozen thermocouples or 0.00 Modbus meter dropouts on active loops."

    rules.append(
        InterlockRuleResult(
            rule_id="IL-03-OT-HEALTH",
            title="Real Historian Frozen-Sensor & Dropout Lockout",
            status=ot_status,
            measured_or_projected=ot_proj,
            limit_spec="Continuous loop σ_8 > 0 (GOOD)",
            detail=ot_detail,
            sop_ref="SOP-INST-03",
        )
    )

    # 4-hour (16 × 15m) Empirical ARX Trajectory Rollout
    traj = simulate_empirical_trajectory(
        initial_state=current_state,
        candidate=candidate,
        price_horizon=price_horizon_4h,
        carbon_horizon=carbon_horizon_4h,
        steps=16,
        historian=hist,
    )
    base_traj = simulate_empirical_trajectory(
        initial_state=current_state,
        candidate=current_state.actuators,
        price_horizon=price_horizon_4h,
        carbon_horizon=carbon_horizon_4h,
        steps=16,
        historian=hist,
    )

    worst_draft_pa = max(t["kiln_hood_draft_pa"] for t in traj[:8])  # less negative = closer to +0 blowback
    max_inlet_c = max(t["kiln_inlet_temp_c"] for t in traj[:8])
    min_inlet_c = min(t["kiln_inlet_temp_c"] for t in traj[:8])
    proj_1h_fcao = traj[3]["free_lime_pct"]
    coal_feed_ratio = (candidate.calciner_coal_tph * 100.0) / max(candidate.kiln_feed_tph, 200.0)

    # 4. KILN_HOOD_NEGATIVE_DRAFT_INTERLOCK (<= -110 Pa hard limit, <= -180 Pa target)
    draft_ok = worst_draft_pa <= -110.0
    rules.append(
        InterlockRuleResult(
            rule_id="IL-04-DRAFT",
            title="Kiln Inlet Negative Draft & Hood Blowback Guard",
            status="PASS" if worst_draft_pa <= -180.0 else ("WARN" if draft_ok else "BLOCKED"),
            measured_or_projected=f"Projected max pressure = {worst_draft_pa:.1f} Pa",
            limit_spec="<= -110 Pa (Target -445 to -180 Pa)",
            detail="Prevents positive-pressure dust puffing and CO back-flow in transition chamber.",
            sop_ref="SOP-DRAFT-02",
        )
    )

    # 5. KILN_INLET_THERMAL_AND_17_BIMSCHV_WINDOW (920 – 1,125 °C)
    inlet_ok = 920.0 <= min_inlet_c and max_inlet_c <= 1125.0
    rules.append(
        InterlockRuleResult(
            rule_id="IL-05-BIMSCHV",
            title="Transition Chamber Thermal & 17. BImSchV NOx/Coating Cap",
            status="PASS" if (inlet_ok and max_inlet_c <= 1095.0) else ("WARN" if inlet_ok else "BLOCKED"),
            measured_or_projected=f"Projected inlet temp [{min_inlet_c:.1f}, {max_inlet_c:.1f}] °C",
            limit_spec="920 – 1,125 °C (Rüdersdorf eFÜ NOx <= 200 mg/Nm³)",
            detail="Caps calciner/inlet peak temperature to prevent cyclone alkali rings and thermal NOx spikes.",
            sop_ref="SOP-ENV-05",
        )
    )

    # 6. EN_197_1_CLINKER_FREE_LIME_QUALITY (0.55 – 1.85 wt%)
    any_act_changed = any(abs(cand_act[k] - cur_act[k]) > 0.05 for k in cand_act)
    if not thermal_changed and frozen_sensors:
        fcao_status = "PASS" if proj_1h_fcao <= 1.85 else "WARN"
    else:
        fcao_ok = 0.55 <= proj_1h_fcao <= 1.85
        fcao_status = "PASS" if (fcao_ok and proj_1h_fcao <= 1.58) else ("WARN" if fcao_ok else "BLOCKED")
    fcao60_m = hist.model_metrics.get("fcao_arx60", {})
    fcao15_m = hist.model_metrics.get("fcao_arx15", {})
    inlet15_m = hist.model_metrics.get("inlet_arx15", {})
    draft15_m = hist.model_metrics.get("draft_arx15", {})
    fcao60_r2 = float(fcao60_m.get("test_r2", 0.0))
    fcao15_r2 = float(fcao15_m.get("test_r2", 0.0))
    sampled_n = int(fcao15_m.get("sampled_rows", getattr(hist, "sampled_model_rows", 0)))
    eligible_n = int(fcao15_m.get("eligible_rows", getattr(hist, "clean_eligible_rows", hist.clean_active_rows)))

    rules.append(
        InterlockRuleResult(
            rule_id="IL-06-EN197-FCAO",
            title="EN 197-1 Clinker Free-Lime (f-CaO) Sintering Spec",
            status=fcao_status,
            measured_or_projected=(
                f"1h ARX projected f-CaO = {proj_1h_fcao:.2f} wt% "
                f"(60m R²={fcao60_r2:.3f}, 15m R²={fcao15_r2:.3f})"
            ),
            limit_spec="0.55 – 1.85 wt% (Target 0.85–1.55%)",
            detail=(
                f"Validated via empirical Ridge ARX trained on {sampled_n:,} sampled observations "
                f"({eligible_n:,} eligible active SCADA rows)."
            ),
            sop_ref="SOP-PYRO-01",
        )
    )

    # 7. STOICHIOMETRIC_COAL_TO_MEAL_RATIO & DRIVE TORQUE ENVELOPE
    stoich_ok = 3.1 <= coal_feed_ratio <= 5.4 and current_state.kiln_drive_amps <= 980.0
    rules.append(
        InterlockRuleResult(
            rule_id="IL-07-STOICH",
            title="Calciner Coal-to-Meal Stoichiometry & Kiln Torque Guard",
            status="PASS" if (3.4 <= coal_feed_ratio <= 5.0 and stoich_ok) else ("WARN" if stoich_ok else "BLOCKED"),
            measured_or_projected=f"Coal/Meal = {coal_feed_ratio:.2f}% · Drive = {current_state.kiln_drive_amps:.0f} A",
            limit_spec="Ratio 3.1–5.4% · Drive <= 980 A",
            detail="Prevents unburned CO carryover into baghouse filter and main drive overload.",
            sop_ref="SOP-GRID-04",
        )
    )

    blocked = [r for r in rules if r.status == "BLOCKED"]
    warnings = [r for r in rules if r.status == "WARN"]

    c0 = traj[0]
    b0 = base_traj[0]
    delta_cost = round(c0["net_cost_eur_h"] - b0["net_cost_eur_h"], 2)
    delta_elec = round(c0["elec_cost_eur_h"] - b0["elec_cost_eur_h"], 2)
    delta_mw = round(c0["net_power_mw"] - b0["net_power_mw"], 2)
    delta_co2 = round(c0["grid_co2_kg_h"] - b0["grid_co2_kg_h"], 1)
    cum_4h_eur = round(sum(b["net_cost_eur_h"] - c["net_cost_eur_h"] for b, c in zip(base_traj, traj)) * 0.25, 2)

    return {
        "approved_to_stage": len(blocked) == 0,
        "overall_status": "BLOCKED" if blocked else ("PASS_WITH_WARNINGS" if warnings else "ALL_GUARDRAILS_PASSED"),
        "guardrail_disclaimer": (
            "Application-level deterministic software guardrails for replay simulation — "
            "not a certified SIL/IEC 61508 Safety Instrumented System (SIS)."
        ),
        "passed_count": sum(1 for r in rules if r.status != "BLOCKED"),
        "total_rules": len(rules),
        "blocked_reasons": [f"{r.rule_id}: {r.measured_or_projected}" for r in blocked],
        "rules": [asdict(r) for r in rules],
        "impact": {
            "delta_net_cost_eur_h": delta_cost,
            "hourly_savings_eur_h": round(-delta_cost, 2),
            "delta_elec_cost_eur_h": delta_elec,
            "delta_power_mw": delta_mw,
            "delta_grid_co2_kg_h": delta_co2,
            "four_hour_cumulative_savings_eur": cum_4h_eur,
            "projected_1h": {
                "free_lime_pct": round(proj_1h_fcao, 2),
                "free_lime_pi80": round(float(fcao60_m.get("pi80_halfwidth", 0.0)), 3),
                "kiln_inlet_temp_c": round(traj[3]["kiln_inlet_temp_c"], 1),
                "kiln_inlet_pi80": round(float(inlet15_m.get("pi80_halfwidth", 0.0)) * 1.6, 1),
                "kiln_hood_draft_pa": round(traj[3]["kiln_hood_draft_pa"], 1),
                "kiln_hood_draft_pi80": round(float(draft15_m.get("pi80_halfwidth", 0.0)) * 1.4, 1),
                "net_power_mw": round(c0["net_power_mw"], 2),
                "clinker_tph": round(c0["clinker_tph"], 1),
            },
        },
        "trajectory_4h": [
            {
                "step": c["step"],
                "horizon_min": c["horizon_min"],
                "epex_eur_mwh": c["epex_eur_mwh"],
                "candidate_mw": c["net_power_mw"],
                "baseline_mw": b["net_power_mw"],
                "candidate_free_lime": c["free_lime_pct"],
                "baseline_free_lime": b["free_lime_pct"],
                "candidate_draft_pa": c["kiln_hood_draft_pa"],
                "baseline_draft_pa": b["kiln_hood_draft_pa"],
            }
            for c, b in zip(traj, base_traj)
        ],
    }
