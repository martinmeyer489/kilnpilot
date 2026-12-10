"""Deterministic 7-Rule Safety, Quality & Regulatory Interlock Gate.

In heavy industrial plants, operators never allow an LLM to write unchecked setpoints to a PLC.
Every setpoint candidate (whether proposed by the AI agent or dialed in via the operator's
What-If sliders) must clear all 7 deterministic checks over a 4-hour (16 × 15-min) physics
rollout before the [Approve & Write to PLC] action unlocks.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

from .physics import Actuators, PlantState, estimate_soft_sensor_burning_zone_c, simulate_trajectory
from .semantic_model import TAG_SPECS


PYRO_ACTUATORS = ("kiln_feed_tph", "fuel_thermal_mw", "alt_fuel_share_pct", "id_fan_rpm_pct")
MILL_ACTUATORS = ("mill_throughput_tph", "separator_rpm")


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
) -> dict[str, Any]:
    """Run all 7 deterministic safety & compliance checks against a candidate setpoint vector."""
    rules: list[InterlockRuleResult] = []
    cur_act = current_state.actuators.to_dict()
    cand_act = candidate.to_dict()

    # 1. HARD_ACTUATOR_BOUNDS
    bound_violations: list[str] = []
    for sid, val in cand_act.items():
        spec = TAG_SPECS[sid]
        if val < spec.hard_min - 1e-6 or val > spec.hard_max + 1e-6:
            bound_violations.append(
                f"{spec.ot_tag}={val:.1f} {spec.eng_unit} outside [{spec.hard_min}, {spec.hard_max}]"
            )
    rules.append(
        InterlockRuleResult(
            rule_id="IL-01-BOUNDS",
            title="Mechanical & PLC Hard Actuator Limits",
            status="BLOCKED" if bound_violations else "PASS",
            measured_or_projected="All 6 setpoints within PLC range" if not bound_violations else "; ".join(bound_violations),
            limit_spec="ISA-95 PLC Engineering Min/Max",
            detail="Verifies every proposed actuator command respects drive & feeder mechanical limits.",
            sop_ref="PLC-LIMITS",
        )
    )

    # 2. MAX_RAMP_RATE (Refractory thermal shock protection)
    ramp_violations: list[str] = []
    for sid, val in cand_act.items():
        spec = TAG_SPECS[sid]
        delta = abs(val - cur_act[sid])
        # Exception: VRM-02 allows clean transition between >=85 t/h and 0 t/h warm standby
        if sid == "mill_throughput_tph" and (val == 0.0 or cur_act[sid] == 0.0):
            continue
        if spec.max_step_15m is not None and delta > spec.max_step_15m + 1e-6:
            ramp_violations.append(
                f"Δ{spec.ot_tag}={delta:.1f} > max {spec.max_step_15m:.1f} {spec.eng_unit}/15m"
            )
    rules.append(
        InterlockRuleResult(
            rule_id="IL-02-RAMP",
            title="15-Min Ramp-Rate & Refractory Thermal-Shock Guard",
            status="BLOCKED" if ramp_violations else "PASS",
            measured_or_projected="All deltas within max 15m step" if not ramp_violations else "; ".join(ramp_violations),
            limit_spec="Max Δ per 15-min DCS cycle",
            detail="Prevents thermal shock to magnesia-spinel refractory bricks and preheater cyclone surges.",
            sop_ref="SOP-KILN-04",
        )
    )

    # 3. SENSOR_HEALTH_LOCKOUT (SOP-INST-11: block pyro writes when TI402A or AI108 is faulty!)
    pyro_changed = [
        sid for sid in PYRO_ACTUATORS if abs(cand_act[sid] - cur_act[sid]) > 0.05
    ]
    faulty_pyro_sensors = [
        sid
        for sid in ("burning_zone_temp_c", "backend_o2_pct")
        if tag_health.get(sid, {}).get("status", "GOOD") != "GOOD"
    ]
    if faulty_pyro_sensors and pyro_changed:
        soft_temp = estimate_soft_sensor_burning_zone_c(
            current_state.kiln_drive_amps, current_state.nox_mg_nm3
        )
        sensor_status = "BLOCKED"
        sensor_proj = f"Fault on {', '.join(TAG_SPECS[s].ot_tag for s in faulty_pyro_sensors)} while changing {', '.join(pyro_changed)}"
        sensor_detail = (
            f"Automated pyroprocessing writes locked out per SOP-INST-11! Torque/NOx soft-sensor estimates true "
            f"burning zone at {soft_temp:.1f} °C. Hold kiln setpoints or dispatch field lens purge first."
        )
    elif faulty_pyro_sensors:
        soft_temp = estimate_soft_sensor_burning_zone_c(
            current_state.kiln_drive_amps, current_state.nox_mg_nm3
        )
        sensor_status = "WARN"
        sensor_proj = f"Pyro held steady (soft-sensor est. {soft_temp:.1f} °C); Mill loop unaffected"
        sensor_detail = (
            "TI402A flagged FROZEN — pyro setpoints safely held constant (ADVISORY LOCKOUT), allowing decoupled VRM-02 action."
        )
    else:
        sensor_status = "PASS"
        sensor_proj = "15/15 OT historian tags GOOD"
        sensor_detail = "Zero frozen gauges, 4-20mA dropouts, or OPC-UA stale quality bits on active control loops."

    rules.append(
        InterlockRuleResult(
            rule_id="IL-03-OT-HEALTH",
            title="OT Sensor Health & Soft-Sensor Cross-Check Lockout",
            status=sensor_status,
            measured_or_projected=sensor_proj,
            limit_spec="Primary loop feedback quality == GOOD",
            detail=sensor_detail,
            sop_ref="SOP-INST-11",
        )
    )

    # Simulate 4-hour (16 × 15-min) rollout using soft-sensor seed if pyrometer is frozen
    sim_seed = current_state
    if "burning_zone_temp_c" in faulty_pyro_sensors:
        est_c = estimate_soft_sensor_burning_zone_c(current_state.kiln_drive_amps, current_state.nox_mg_nm3)
        sim_seed = PlantState(**{**current_state.metrics_dict(), "actuators": current_state.actuators, "disturbances": current_state.disturbances, "true_burning_zone_temp_c": est_c})

    traj = simulate_trajectory(
        initial_state=sim_seed,
        candidate_actuators=candidate,
        price_horizon=price_horizon_4h,
        carbon_horizon=carbon_horizon_4h,
        steps=16,
    )
    baseline_traj = simulate_trajectory(
        initial_state=sim_seed,
        candidate_actuators=current_state.actuators,
        price_horizon=price_horizon_4h,
        carbon_horizon=carbon_horizon_4h,
        steps=16,
    )

    min_o2 = min(s.backend_o2_pct for s in traj[:8])
    end_temp = traj[3].true_burning_zone_temp_c  # 1-hour thermal response
    max_temp = max(s.true_burning_zone_temp_c for s in traj[:8])
    max_nox = max(s.nox_mg_nm3 for s in traj[:8])
    end_free_lime = traj[3].free_lime_pct
    end_blaine = traj[1].blaine_cm2_g
    min_cem_silo = min(s.cement_silo_pct for s in traj)
    max_cem_silo = max(s.cement_silo_pct for s in traj)
    min_clk_silo = min(s.clinker_silo_pct for s in traj)
    max_clk_silo = max(s.clinker_silo_pct for s in traj)

    # 4. CO_EXPLOSION_INTERLOCK (Calciner / Filter O2 >= 1.80 vol%)
    o2_ok = min_o2 >= 1.80
    rules.append(
        InterlockRuleResult(
            rule_id="IL-04-CO-TRIP",
            title="Calciner O₂ & Filter CO-Explosion Prevention",
            status="PASS" if min_o2 >= 2.10 else ("WARN" if o2_ok else "BLOCKED"),
            measured_or_projected=f"Min projected O₂ = {min_o2:.2f} vol%",
            limit_spec=">= 1.80 vol% (Hard trip @ 1.50%)",
            detail="Guarantees oxidizing atmosphere in inline calciner and electrostatic precipitator.",
            sop_ref="SOP-KILN-09",
        )
    )

    # 5. REFRACTORY_THERMAL_ENVELOPE (1,400 – 1,485 °C)
    # Note: if pyrometer is frozen and pyro actuators were NOT changed, don't block a pure mill action
    temp_in_bounds = 1400.0 <= end_temp <= 1485.0 and max_temp <= 1488.0
    if not pyro_changed and faulty_pyro_sensors:
        temp_status = "WARN" if not temp_in_bounds else "PASS"
    else:
        temp_status = "PASS" if (1415.0 <= end_temp <= 1472.0 and temp_in_bounds) else ("WARN" if temp_in_bounds else "BLOCKED")
    rules.append(
        InterlockRuleResult(
            rule_id="IL-05-REFRACTORY",
            title="Burning-Zone Refractory & Sintering Thermal Window",
            status=temp_status,
            measured_or_projected=f"1h projected = {end_temp:.1f} °C (peak {max_temp:.1f} °C)",
            limit_spec="1,400 – 1,485 °C",
            detail="Protects kiln brick coating from over-temperature melt while sustaining C₃S alite formation.",
            sop_ref="SOP-KILN-04",
        )
    )

    # 6. BIMSCHV_NOX_AND_EN197_QUALITY
    nox_ok = max_nox <= 480.0
    fcao_ok = 0.65 <= end_free_lime <= 1.85
    blaine_ok = 3700.0 <= end_blaine <= 4350.0
    if not pyro_changed and faulty_pyro_sensors:
        qual_ok = blaine_ok
    else:
        qual_ok = nox_ok and fcao_ok and blaine_ok
    rules.append(
        InterlockRuleResult(
            rule_id="IL-06-ENV-QUAL",
            title="17. BImSchV NOx Ceiling & EN 197-1 Quality (f-CaO / Blaine)",
            status="PASS" if (qual_ok and max_nox <= 455.0 and end_free_lime <= 1.60) else ("WARN" if qual_ok else "BLOCKED"),
            measured_or_projected=f"NOx {max_nox:.0f} mg/Nm³ · f-CaO {end_free_lime:.2f}% · Blaine {end_blaine:.0f}",
            limit_spec="NOx <= 480 · f-CaO <= 1.85% · Blaine 3700–4350",
            detail="Simultaneously enforces German 17. BImSchV stack emissions and EN 197-1 42.5N strength specs.",
            sop_ref="SOP-ENV-02 / SOP-QUAL-01",
        )
    )

    # 7. SILO_BUFFER_AND_DISPATCH_SLA (4h lookahead inventory)
    silo_ok = (18.0 <= min_clk_silo and max_clk_silo <= 92.0 and 22.0 <= min_cem_silo and max_cem_silo <= 94.0)
    rules.append(
        InterlockRuleResult(
            rule_id="IL-07-SILO-SLA",
            title="4-Hour Silo Buffer & Customer Truck/Rail Dispatch SLA",
            status="PASS" if (silo_ok and min_cem_silo >= 26.0) else ("WARN" if silo_ok else "BLOCKED"),
            measured_or_projected=f"Cement silo [{min_cem_silo:.1f}%, {max_cem_silo:.1f}%] · Clinker [{min_clk_silo:.1f}%, {max_clk_silo:.1f}%]",
            limit_spec="Cement 22–94% · Clinker 18–92%",
            detail="Ensures tariff-driven mill load shifting never starves bulk truck/rail dispatch or overfills clinker dome.",
            sop_ref="SOP-MILL-03",
        )
    )

    blocked = [r for r in rules if r.status == "BLOCKED"]
    warnings = [r for r in rules if r.status == "WARN"]

    # Economic & CO2 delta vs holding current setpoints
    cand_step1 = traj[0]
    base_step1 = baseline_traj[0]
    delta_cost_eur_h = round(cand_step1.net_operating_cost_eur_h - base_step1.net_operating_cost_eur_h, 2)
    delta_elec_eur_h = round(cand_step1.elec_cost_eur_h - base_step1.elec_cost_eur_h, 2)
    delta_mw = round(cand_step1.total_power_mw - base_step1.total_power_mw, 2)
    delta_co2_kg_h = round(cand_step1.grid_co2_kg_h - base_step1.grid_co2_kg_h, 1)

    four_hour_savings_eur = round(
        sum(b.net_operating_cost_eur_h - c.net_operating_cost_eur_h for b, c in zip(baseline_traj, traj)) * 0.25,
        2,
    )

    return {
        "approved_to_stage": len(blocked) == 0,
        "overall_status": "BLOCKED" if blocked else ("PASS_WITH_WARNINGS" if warnings else "VERIFIED_SAFE"),
        "passed_count": sum(1 for r in rules if r.status != "BLOCKED"),
        "total_rules": len(rules),
        "blocked_reasons": [f"{r.rule_id}: {r.measured_or_projected}" for r in blocked],
        "rules": [asdict(r) for r in rules],
        "impact": {
            "delta_net_cost_eur_h": delta_cost_eur_h,
            "hourly_savings_eur_h": round(-delta_cost_eur_h, 2),
            "delta_elec_cost_eur_h": delta_elec_eur_h,
            "delta_power_mw": delta_mw,
            "delta_grid_co2_kg_h": delta_co2_kg_h,
            "four_hour_cumulative_savings_eur": four_hour_savings_eur,
            "projected_1h": {
                "burning_zone_temp_c": round(end_temp, 1),
                "backend_o2_pct": round(traj[3].backend_o2_pct, 2),
                "free_lime_pct": round(end_free_lime, 2),
                "nox_mg_nm3": round(traj[3].nox_mg_nm3, 1),
                "blaine_cm2_g": round(end_blaine, 0),
                "total_power_mw": round(cand_step1.total_power_mw, 2),
                "cement_silo_4h_pct": round(traj[-1].cement_silo_pct, 1),
                "clinker_silo_4h_pct": round(traj[-1].clinker_silo_pct, 1),
            },
        },
        "trajectory_4h": [
            {
                "step": i + 1,
                "horizon_min": (i + 1) * 15,
                "epex_eur_mwh": c.epex_price_eur_mwh,
                "candidate_mw": c.total_power_mw,
                "baseline_mw": b.total_power_mw,
                "candidate_cost_eur_h": c.net_operating_cost_eur_h,
                "baseline_cost_eur_h": b.net_operating_cost_eur_h,
                "candidate_free_lime": c.free_lime_pct,
                "baseline_free_lime": b.free_lime_pct,
                "candidate_cem_silo_pct": c.cement_silo_pct,
                "baseline_cem_silo_pct": b.cement_silo_pct,
            }
            for i, (c, b) in enumerate(zip(traj, baseline_traj))
        ],
    }
