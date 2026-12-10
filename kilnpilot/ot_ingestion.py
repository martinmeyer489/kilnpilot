"""Day-1 FDE OT Historian Ingestion, Fault Diagnostics & Semantic Tag Normalization.

Simulates the raw AVEVA PI / OPC-UA ring buffer on a factory edge gateway:
  - Maps cryptic PLC/SCADA tags (`KLN1_PYRO_TI402A_PV`) to ISA-95 semantic entities
  - Computes rolling 8-sample variance (`sigma`) to catch frozen pyrometers / stuck transmitters
  - Detects 4-20mA open-circuit dropouts and cross-checks kiln torque + NOx soft sensors
"""
from __future__ import annotations

import math
from typing import Any

from .physics import PlantState, estimate_soft_sensor_burning_zone_c
from .semantic_model import TAG_SPECS


# Deterministic pseudo-noise offsets so tests & UI telemetry sparklines look authentic and reproducible
_JITTER_WAVE = (-0.42, 0.31, -0.19, 0.55, -0.28, 0.44, -0.12, 0.0)


def build_ot_snapshot(state: PlantState) -> dict[str, Any]:
    """Generate raw OPC-UA historian packets + data quality health diagnostics for all 15 plant tags."""
    act_map = state.actuators.to_dict()
    state_map = state.metrics_dict()

    tag_health: dict[str, dict[str, Any]] = {}
    packets: list[dict[str, Any]] = []

    is_pyro_frozen = state.disturbances.frozen_pyrometer_value_c is not None
    dropouts = set(state.disturbances.dropout_tags)
    soft_bzt_c = estimate_soft_sensor_burning_zone_c(state.kiln_drive_amps, state.nox_mg_nm3)

    for idx, (sid, spec) in enumerate(TAG_SPECS.items()):
        if spec.role == "actuator":
            val = float(act_map[sid])
            noise_scale = 0.08
        else:
            val = float(state_map[sid])
            noise_scale = max(0.04, (spec.normal_max - spec.normal_min) * 0.012)

        # Build 8-sample high-frequency ring buffer
        if sid in dropouts:
            samples = [round(val, 2)] * 5 + [0.0, 0.0, 0.0]
            raw_value = 0.0
        elif sid == "burning_zone_temp_c" and is_pyro_frozen:
            samples = [round(val, 2)] * 8  # Zero variance -> stuck optical pyrometer!
            raw_value = round(val, 2)
        else:
            phase = (state.step_idx + idx) % len(_JITTER_WAVE)
            samples = [
                round(val + _JITTER_WAVE[(phase + k) % len(_JITTER_WAVE)] * noise_scale, 2)
                for k in range(8)
            ]
            samples[-1] = round(val, 2)
            raw_value = samples[-1]

        mean_v = sum(samples) / len(samples)
        sigma = math.sqrt(sum((x - mean_v) ** 2 for x in samples) / len(samples))

        status = "GOOD"
        opc_quality = "0x00C0 (Good)"
        diagnostic = "Nominal historian stream & engineering range."
        soft_sensor_value: float | None = None

        if sid in dropouts:
            status = "DROPOUT"
            opc_quality = "0x8014 (Bad_SensorFailure 4mA_Fault)"
            diagnostic = "4–20 mA current loop dropped < 3.6 mA; hold last verified state."
        elif sid == "burning_zone_temp_c" and is_pyro_frozen and sigma < 0.02:
            status = "FROZEN"
            opc_quality = "0x0044 (Uncertain_StaleValue)"
            soft_sensor_value = soft_bzt_c
            divergence = abs(soft_bzt_c - raw_value)
            diagnostic = (
                f"Zero variance (σ={sigma:.3f} °C over 8 ticks) while kiln torque ({state.kiln_drive_amps:.0f} A) "
                f"& NOx ({state.nox_mg_nm3:.0f} mg/Nm³) diverge by {divergence:.1f} °C (soft-sensor: {soft_bzt_c:.1f} °C)."
            )
        elif raw_value < spec.normal_min or raw_value > spec.normal_max:
            # Valid sensor reading, Process Variable excursion outside normal SOP window
            opc_quality = "0x00C0 (Good — Process Excursion)"
            diagnostic = (
                f"Sensor healthy, process variable outside SOP window [{spec.normal_min}, {spec.normal_max}] {spec.eng_unit}."
            )

        health_entry = {
            "semantic_id": sid,
            "ot_tag": spec.ot_tag,
            "status": status,
            "opc_quality": opc_quality,
            "sigma_8": round(sigma, 4),
            "diagnostic": diagnostic,
            "soft_sensor_value": soft_sensor_value,
            "in_normal_envelope": spec.normal_min <= raw_value <= spec.normal_max,
        }
        tag_health[sid] = health_entry

        packets.append(
            {
                "semantic_id": sid,
                "ot_tag": spec.ot_tag,
                "opc_node": spec.opc_node,
                "unit_id": spec.unit_id,
                "area": spec.area,
                "label": spec.label,
                "role": spec.role,
                "eng_unit": spec.eng_unit,
                "value": raw_value,
                "normal_min": spec.normal_min,
                "normal_max": spec.normal_max,
                "hard_min": spec.hard_min,
                "hard_max": spec.hard_max,
                "samples": samples,
                **health_entry,
            }
        )

    good_count = sum(1 for h in tag_health.values() if h["status"] == "GOOD")
    faults = [h for h in tag_health.values() if h["status"] != "GOOD"]
    excursions = [p for p in packets if p["status"] == "GOOD" and not p["in_normal_envelope"] and p["role"] != "actuator"]

    return {
        "summary": {
            "total_tags": len(packets),
            "good_tags": good_count,
            "fault_count": len(faults),
            "excursion_count": len(excursions),
            "soft_sensor_burning_zone_c": soft_bzt_c,
        },
        "tag_health": tag_health,
        "packets": packets,
    }
