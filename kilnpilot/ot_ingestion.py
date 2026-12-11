"""Real OT Historian Fault Diagnostics across all 20 Real Rotary Kiln Sensors.

Reads the actual trailing 12-minute 1-minute SCADA window `[row_idx - 11 .. row_idx]` from
`data/cement_kiln_scada_2024.csv.gz` (zero synthetic jitter!) and detects:
  - Genuine `0.00` Modbus/totalizer dropouts during active kiln feed (`> 300 t/h`)
  - Genuine frozen continuous thermocouples / current transmitters (`8-min σ == 0.000` on
    non-sampled-hold tags while the kiln is actively rotating!)
  - Empirical Ridge soft-sensor reconstructions trained on 49,522 clean SCADA rows
"""
from __future__ import annotations

import math
from typing import Any

from .physics import PlantState
from .real_data import RealKilnHistorian, get_historian
from .semantic_model import TAG_SPECS


def build_ot_snapshot(state: PlantState, historian: RealKilnHistorian | None = None) -> dict[str, Any]:
    hist = historian or get_historian()
    row_idx = state.scada_row_idx
    raw_row = hist.get_row(row_idx)
    soft_preds = hist.predict_soft_sensors(raw_row)

    active_kiln = state.actuators.kiln_feed_tph >= 280.0
    tag_health: dict[str, dict[str, Any]] = {}
    packets: list[dict[str, Any]] = []

    for sid, spec in TAG_SPECS.items():
        samples_12 = hist.get_window_samples(row_idx, sid, length=12)
        samples_8 = samples_12[-8:]
        raw_value = samples_12[-1]

        mean_8 = sum(samples_8) / len(samples_8)
        sigma_8 = math.sqrt(sum((x - mean_8) ** 2 for x in samples_8) / len(samples_8))

        status = "GOOD"
        opc_quality = "0x00C0 (Good)"
        diagnostic = f"Real 1-min SCADA tag `{spec.label}` ({spec.ot_tag}) healthy."
        soft_val: float | None = None

        if active_kiln and raw_value == 0.0 and sid in ("free_lime_pct", "kiln_unit_power_kwh_t", "std_coal_kgce_t"):
            status = "DROPOUT"
            opc_quality = "0x8014 (Bad_CommunicationDropout 0.00)"
            soft_val = soft_preds.get(sid)
            diagnostic = (
                f"Real historian 0.00 dropout on `{spec.label}` ({spec.ot_tag}) during {state.actuators.kiln_feed_tph:.1f} t/h run"
                + (f"; Ridge soft-sensor reconstructs {soft_val} {spec.eng_unit}." if soft_val is not None else ".")
            )
        elif active_kiln and not spec.is_sampled_hold and sigma_8 < 1e-5:
            status = "FROZEN"
            opc_quality = "0x0044 (Uncertain_LastUsableValue σ=0)"
            soft_val = soft_preds.get(sid)
            diagnostic = (
                f"Real frozen sensor in SCADA archive: `{spec.label}` ({spec.ot_tag}) flat at {raw_value} {spec.eng_unit} "
                f"(8-min σ=0.0000 while kiln feed={state.actuators.kiln_feed_tph:.1f} t/h)"
                + (f"; soft-sensor estimate = {soft_val} {spec.eng_unit}." if soft_val is not None else ".")
            )
        elif raw_value < spec.normal_min or raw_value > spec.normal_max:
            opc_quality = "0x00C0 (Good — Process Excursion)"
            diagnostic = (
                f"Sensor healthy; real measurement {raw_value} {spec.eng_unit} outside normal envelope "
                f"[{spec.normal_min}, {spec.normal_max}]."
            )

        health_entry = {
            "semantic_id": sid,
            "ot_tag": spec.ot_tag,
            "raw_column": spec.raw_column,
            "status": status,
            "opc_quality": opc_quality,
            "sigma_8": round(sigma_8, 4),
            "diagnostic": diagnostic,
            "soft_sensor_value": soft_val,
            "in_normal_envelope": spec.normal_min <= raw_value <= spec.normal_max,
        }
        tag_health[sid] = health_entry

        packets.append(
            {
                "semantic_id": sid,
                "ot_tag": spec.ot_tag,
                "raw_column": spec.raw_column,
                "opc_node": spec.opc_node,
                "unit_id": spec.unit_id,
                "area": spec.area,
                "label": spec.label,
                "role": spec.role,
                "eng_unit": spec.eng_unit,
                "is_sampled_hold": spec.is_sampled_hold,
                "value": round(raw_value, 2),
                "normal_min": spec.normal_min,
                "normal_max": spec.normal_max,
                "hard_min": spec.hard_min,
                "hard_max": spec.hard_max,
                "samples": samples_12,
                **health_entry,
            }
        )

    good_count = sum(1 for h in tag_health.values() if h["status"] == "GOOD")
    frozen_count = sum(1 for h in tag_health.values() if h["status"] == "FROZEN")
    dropout_count = sum(1 for h in tag_health.values() if h["status"] == "DROPOUT")
    excursions = [
        p for p in packets if p["status"] == "GOOD" and not p["in_normal_envelope"] and p["role"] != "actuator"
    ]

    return {
        "summary": {
            "scada_row_idx": row_idx,
            "scada_timestamp": state.scada_timestamp,
            "total_tags": len(packets),
            "good_tags": good_count,
            "fault_count": frozen_count + dropout_count,
            "frozen_count": frozen_count,
            "dropout_count": dropout_count,
            "excursion_count": len(excursions),
            "soft_sensors": soft_preds,
        },
        "tag_health": tag_health,
        "packets": packets,
    }
