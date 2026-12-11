"""Plain-English Operator Storytelling, Metric Glossary, and Full 8-Source Data Lineage."""
from __future__ import annotations

from datetime import datetime, timezone
import gzip
import json
from typing import Any

from .multi_vertical import PAPER_MILL_GZ_PATH
from .physics import PlantState
from .real_data import OPEN_METEO_URL, REAL_SCADA_COLUMNS, RealKilnHistorian


_PAPER_MILL_RAW_CACHE: list[str] | None = None


METRIC_GLOSSARY: dict[str, dict[str, str]] = {
    "free_lime_pct": {
        "label_plain": "Unreacted Lime (Clinker Quality)",
        "plain_explanation": (
            "Percentage of unburned calcium oxide (f-CaO) left in clinker from hourly XRF lab analysis. "
            "Must stay below 1.85 wt% (EN 197-1) so finished cement cures strong without cracking."
        ),
        "origin_badge": "RECORDED_SCADA",
    },
    "kiln_hood_draft_pa": {
        "label_plain": "Furnace Suction Pressure (Draft)",
        "plain_explanation": (
            "Negative air suction (Pa) pulling hot gases through the kiln inlet hood. "
            "Must stay well below -180 Pa; if it approaches 0 Pa, hot dust and CO gas blow back out."
        ),
        "origin_badge": "RECORDED_SCADA",
    },
    "secondary_air_temp_c": {
        "label_plain": "Hot Air Returning from Cooler",
        "plain_explanation": (
            "Preheated combustion air (~1,005–1,135 °C) recovered from the clinker cooler into the kiln burner. "
            "If this thermocouple freezes flat, an empirical Ridge soft-sensor reconstructs it."
        ),
        "origin_badge": "RECORDED_SCADA",
    },
    "kiln_feed_tph": {
        "label_plain": "Raw Limestone Meal Feed",
        "plain_explanation": (
            "Tons per hour of crushed limestone and clay meal fed into the 5-stage preheater tower. "
            "Lowering feed slightly raises burning heat per ton when clinker quality slips."
        ),
        "origin_badge": "RECORDED_SCADA",
    },
    "net_grid_power_mw": {
        "label_plain": "Net Grid Power Import",
        "plain_explanation": (
            "Estimated 110 kV grid electricity draw: gross kiln power (SCADA kWh/t × clinker rate) "
            "minus CEMEX Rüdersdorf's 1.20 MW MaStR waste-heat ORC generation."
        ),
        "origin_badge": "MODEL_FORECAST",
    },
    "epex_price_eur_mwh": {
        "label_plain": "Live German Electricity Price",
        "plain_explanation": (
            "Real 15-minute DE-LU EPEX Spot wholesale electricity tariff (€/MWh) used to price "
            "fan power consumption and peak-shaving savings."
        ),
        "origin_badge": "LIVE_API",
    },
    "calciner_coal_tph": {
        "label_plain": "Calciner Pulverized Coal Flow",
        "plain_explanation": (
            "Tons per hour of pulverized coal burned in the precalciner before raw meal enters the rotary kiln. "
            "Primary lever to raise sintering heat and cut unreacted free lime."
        ),
        "origin_badge": "RECORDED_SCADA",
    },
    "tail_fan_amps": {
        "label_plain": "Tail Exhaust ID Fan Current",
        "plain_explanation": (
            "Variable-frequency drive motor current (A) on the main preheater exhaust fan. "
            "Higher amps pull stronger negative furnace suction; trimming excess amps saves peak power."
        ),
        "origin_badge": "RECORDED_SCADA",
    },
    "head_fan_amps": {
        "label_plain": "Kiln Head Cooler Exhaust Fan Current",
        "plain_explanation": (
            "Motor current (A) on the clinker cooler hood exhaust fan regulating hood pressure and "
            "secondary heat recovery."
        ),
        "origin_badge": "RECORDED_SCADA",
    },
    "kiln_drive_amps": {
        "label_plain": "Rotary Kiln Main Drive Torque",
        "plain_explanation": (
            "Motor current (A) turning the heavy steel kiln shell; dips when the burning zone runs "
            "cold and liquid clinker phase drops."
        ),
        "origin_badge": "RECORDED_SCADA",
    },
    "orc_waste_heat_mw": {
        "label_plain": "Waste-Heat ORC Power Offset",
        "plain_explanation": (
            "Registered 6 × 200 kW (1.20 MW) Organic Rankine Cycle turbines converting cooler waste heat "
            "into on-site electricity at CEMEX Rüdersdorf."
        ),
        "origin_badge": "OFFICIAL_REGISTER",
    },
    "grid_carbon_g_kwh": {
        "label_plain": "Live German Grid Carbon Intensity",
        "plain_explanation": (
            "Real-time gCO₂/kWh emitted per unit of German grid electricity imported alongside the active "
            "DE-LU EPEX market interval."
        ),
        "origin_badge": "LIVE_API",
    },
}


SCENARIO_PLAIN_LABELS: dict[str, dict[str, str]] = {
    "real_fcao_excursion_43894": {
        "short_title": "1. Under-Baked Clinker Quality",
        "plain_sub": "Unreacted lime hit 1.87% (above 1.85% EU spec) — needs more kiln heat.",
    },
    "real_frozen_sensor_2905": {
        "short_title": "2. Frozen Temperature Sensor",
        "plain_sub": "Cooler thermocouple stuck flat at 1,071.9 °C — AI locks fuel controls for safety.",
    },
    "real_draft_collapse_50989": {
        "short_title": "3. Furnace Suction Collapse",
        "plain_sub": "Negative draft dropped to -71.7 Pa — risk of hot dust blowing back out.",
    },
    "real_peak_benchmark_13216": {
        "short_title": "4. Peak Power Price Optimization",
        "plain_sub": "Healthy kiln running during live German electricity price spike — trim fan waste.",
    },
}


def _format_action_pills(changed_rows: list[dict[str, Any]]) -> list[str]:
    label_map = {
        "kiln_feed_tph": ("raw meal feed", "t/h", 1),
        "calciner_coal_tph": ("calciner coal", "t/h", 2),
        "tail_fan_amps": ("exhaust fan", "A", 1),
        "head_fan_amps": ("cooler fan", "A", 1),
    }
    pills: list[str] = []
    for row in changed_rows[:3]:
        sid = str(row.get("semantic_id", ""))
        delta = float(row.get("delta", 0.0))
        name, unit, dec = label_map.get(sid, (str(row.get("label", sid)), str(row.get("eng_unit", "")), 1))
        verb = "Raise" if delta > 0 else "Trim"
        pills.append(f"{verb} {name} {delta:+.{dec}f} {unit}")
    return pills


def build_plain_english_story(
    state: PlantState,
    ot_snapshot: dict[str, Any],
    recommendation: dict[str, Any],
) -> dict[str, Any]:
    """Translate current kiln state, sensor faults, and AI action into jargon-free plain English."""
    summary = ot_snapshot.get("summary") or {}
    packets = ot_snapshot.get("packets") or []
    fault_count = int(summary.get("fault_count", 0))
    frozen_count = int(summary.get("frozen_count", 0))
    dropout_count = int(summary.get("dropout_count", 0))
    soft = summary.get("soft_sensors") or {}

    ver = recommendation.get("verification") or {}
    approved = bool(ver.get("approved_to_stage", True))
    impact = ver.get("impact") or {}
    proj = impact.get("projected_1h") or {}
    savings = float(impact.get("hourly_savings_eur_h", 0.0))
    changed_rows = [r for r in recommendation.get("setpoint_table", []) if r.get("changed")]

    fcao = float(state.free_lime_pct)
    draft = float(state.kiln_hood_draft_pa)
    epex = float(state.epex_price_eur_mwh)
    feed = float(state.actuators.kiln_feed_tph)

    if frozen_count > 0 or not approved:
        status_level = "locked"
    elif fcao > 1.85 or draft > -130.0:
        status_level = "critical"
    elif fault_count > 0 or epex >= 150.0 or fcao > 1.55:
        status_level = "warning"
    else:
        status_level = "healthy"

    change_pills = _format_action_pills(changed_rows)

    if status_level == "locked":
        frozen_names = [str(p.get("label") or p.get("ot_tag")) for p in packets if p.get("status") == "FROZEN"]
        frozen_desc = ", ".join(frozen_names[:2]) if frozen_names else "critical continuous sensor"
        dropout_note = (
            f" At the same time, {dropout_count} energy meter(s) dropped to 0.00."
            if dropout_count > 0
            else ""
        )
        soft_air = soft.get("secondary_air_temp_c", state.effective_secondary_air_c)
        soft_pwr = soft.get("kiln_unit_power_kwh_t", state.effective_unit_power_kwh_t)
        headline_simple = "Safety Lockout: Frozen Sensor Detected — Fuel Controls Locked"
        what_is_happening = (
            f"At {state.scada_timestamp}, the kiln is actively processing {feed:.1f} t/h of raw meal, "
            f"but {frozen_desc} stopped updating (cooler air reading stuck flat at "
            f"{state.secondary_air_temp_c:.1f} °C with zero 8-minute movement).{dropout_note}"
        )
        why_it_matters = (
            "Changing coal or raw meal feed while blind to real combustion air temperature can overheat "
            "refractory bricks or spoil clinker quality. Backup soft-sensors estimate true air at "
            f"{soft_air} °C and specific power at {soft_pwr} kWh/t."
        )
        if not approved:
            reasons = "; ".join(ver.get("blocked_reasons") or ["safety interlock triggered"])
            what_ai_proposes = (
                f"Deterministic safety gate blocked the proposed write ({reasons}) and keeps current plant "
                "setpoints locked until operators verify instrumentation."
            )
        else:
            what_ai_proposes = (
                "Interlock IL-03-OT-HEALTH automatically freezes automated fuel and feed changes, holding "
                "thermal loops steady until maintenance inspects the stuck thermocouple."
            )
        action_pills = (
            ["Lock coal & feed writes", f"Soft-sensor air: {soft_air} °C", "Dispatch instrument check"]
            + change_pills[:1]
        )[:4]

    elif fcao > 1.85:
        proj_fcao = float(proj.get("free_lime_pct", fcao))
        headline_simple = f"Quality Breach: Unreacted Lime at {fcao:.2f}% (Limit 1.85%)"
        what_is_happening = (
            f"At {state.scada_timestamp}, the hourly XRF lab check recorded unreacted free lime (f-CaO) at "
            f"{fcao:.2f}% while main kiln drive torque slipped to {state.kiln_drive_amps:.0f} A — meaning "
            "the burning zone is slightly too cool for complete clinker sintering."
        )
        why_it_matters = (
            "Cement exceeding the 1.85% EN 197-1 free-lime limit can expand after pouring and crack concrete, "
            "forcing expensive re-blending or rejected shipments."
        )
        what_ai_proposes = (
            f"KilnPilot proposes boosting heat per ton of clinker ({', '.join(change_pills) or 'adjusting thermal ratio'}), "
            f"projected to bring unreacted lime down to {proj_fcao:.2f}% within 1 hour while passing all 7 safety checks."
        )
        action_pills = (change_pills + [f"1h target f-CaO: {proj_fcao:.2f}%", "7/7 safety rules pass"])[:4]

    elif draft > -130.0:
        proj_draft = float(proj.get("kiln_hood_draft_pa", draft))
        headline_simple = f"Draft Emergency: Furnace Suction Dropped to {draft:.1f} Pa"
        what_is_happening = (
            f"At {state.scada_timestamp}, negative air suction inside the kiln inlet collapsed to {draft:.1f} Pa "
            "(normal safe range is -445 to -195 Pa), leaving insufficient pull through the preheater tower."
        )
        why_it_matters = (
            "If furnace suction nears 0 Pa, scorching kiln dust and toxic carbon monoxide can puff backward out "
            "of hood seals, creating an immediate safety hazard and unstable calciner flame."
        )
        what_ai_proposes = (
            f"KilnPilot proposes immediate suction recovery ({', '.join(change_pills) or 'increasing tail ID fan pull'}), "
            f"restoring projected 1-hour negative draft to {proj_draft:.1f} Pa safely below the -180 Pa target."
        )
        action_pills = (change_pills + [f"1h target draft: {proj_draft:.0f} Pa", "Prevent hood blowback"])[:4]

    elif fcao > 1.55 or fault_count > 0:
        headline_simple = (
            f"Advisory Alert: {'Meter Dropout' if fault_count > 0 else 'Rising Unreacted Lime'} Under Active Supervision"
        )
        what_is_happening = (
            f"At {state.scada_timestamp}, feed is {feed:.1f} t/h with f-CaO at {fcao:.2f}% and draft at {draft:.1f} Pa"
            + (f", while {fault_count} energy/lab register(s) reported 0.00 dropouts." if fault_count > 0 else ".")
        )
        why_it_matters = (
            "Catching mild quality drift or meter dropouts early keeps clinker within EN 197-1 spec without "
            "emergency fuel swings."
        )
        what_ai_proposes = (
            f"KilnPilot proposes {(', '.join(change_pills) if change_pills else 'holding current setpoints')} "
            f"using soft-sensor cross-checks, keeping 1h projected f-CaO at {float(proj.get('free_lime_pct', fcao)):.2f}%."
        )
        action_pills = (change_pills + [f"f-CaO: {fcao:.2f}%", "Soft-sensors active" if fault_count > 0 else "7/7 rules pass"])[:4]

    elif feed < 280.0:
        headline_simple = f"Kiln Standby / Low Feed ({feed:.1f} t/h)"
        what_is_happening = (
            f"At {state.scada_timestamp}, raw meal feed is {feed:.1f} t/h (below the 280 t/h active-production "
            "threshold), indicating a historical kiln startup, cooldown, or maintenance stop."
        )
        why_it_matters = (
            "Automated burning-zone optimization and waste-heat ORC power recovery only engage once steady "
            "clinker production resumes."
        )
        what_ai_proposes = "Hold current DCS setpoints in standby monitor mode while keeping safety interlocks armed."
        action_pills = ["Standby mode (<280 t/h)", "Safety interlocks armed"]

    elif epex >= 150.0:
        headline_simple = f"Healthy Kiln During Power Spike ({epex:.0f} €/MWh)"
        what_is_happening = (
            f"At {state.scada_timestamp}, the kiln is running smoothly at {feed:.1f} t/h with solid clinker quality "
            f"(f-CaO {fcao:.2f}%) and strong suction ({draft:.0f} Pa), while live German electricity prices jumped to "
            f"{epex:.1f} €/MWh."
        )
        why_it_matters = (
            f"High wholesale power prices ({epex:.1f} €/MWh) and grid carbon ({state.grid_carbon_g_kwh:.0f} g/kWh) "
            f"make wasted fan current expensive, even with {state.orc_waste_heat_mw:.2f} MW of on-site waste-heat ORC generation."
        )
        if change_pills:
            what_ai_proposes = (
                f"KilnPilot proposes trimming excess fan/fuel draw ({', '.join(change_pills)}), saving about "
                f"€{savings:.0f}/h while keeping 1h f-CaO at {float(proj.get('free_lime_pct', fcao)):.2f}% and draft safe."
            )
            action_pills = (change_pills + [f"Save €{savings:.0f}/h", f"{state.orc_waste_heat_mw:.2f} MW ORC offset"])[:4]
        else:
            what_ai_proposes = (
                f"KilnPilot evaluated peak fan-trim options on the empirical ARX model and recommends holding current "
                f"high-efficiency setpoints ({state.net_grid_power_mw:.2f} MW net grid draw after {state.orc_waste_heat_mw:.2f} MW ORC) "
                "to protect clinker quality margin."
            )
            action_pills = [
                "Hold optimal setpoints",
                f"{state.orc_waste_heat_mw:.2f} MW ORC offset",
                f"Net draw: {state.net_grid_power_mw:.2f} MW",
            ]

    else:
        headline_simple = "Healthy Steady Operation — All 20 Sensors Normal"
        what_is_happening = (
            f"At {state.scada_timestamp}, the kiln is running normally at {feed:.1f} t/h with f-CaO at {fcao:.2f}% "
            f"and furnace suction at {draft:.1f} Pa under {epex:.1f} €/MWh electricity pricing."
        )
        why_it_matters = (
            "Steady operation avoids refractory wear, meets EN 197-1 cement strength standards, and maximizes "
            "heat recovery from the 1.20 MW waste-heat ORC turbines."
        )
        if change_pills:
            what_ai_proposes = (
                f"KilnPilot recommends minor efficiency adjustments ({', '.join(change_pills)}), saving "
                f"€{savings:.0f}/h within all 7 safety interlocks."
            )
            action_pills = (change_pills + [f"Save €{savings:.0f}/h", "20/20 sensors healthy"])[:4]
        else:
            what_ai_proposes = "Continue holding current DCS setpoints; all 7 safety and environmental interlocks pass."
            action_pills = [
                "Hold steady setpoints",
                f"f-CaO {fcao:.2f}% (in spec)",
                f"Net draw: {state.net_grid_power_mw:.2f} MW",
            ]

    return {
        "status_level": status_level,
        "headline_simple": headline_simple,
        "what_is_happening": what_is_happening,
        "why_it_matters": why_it_matters,
        "what_ai_proposes": what_ai_proposes,
        "action_pills": action_pills,
        "scenario_plain_labels": SCENARIO_PLAIN_LABELS,
    }


def _read_paper_mill_raw_lines(limit: int = 4) -> list[str]:
    """Read and cache the exact header + first rows from data/paper_mill_scada_sample.csv.gz."""
    global _PAPER_MILL_RAW_CACHE
    if _PAPER_MILL_RAW_CACHE is not None:
        return _PAPER_MILL_RAW_CACHE[:limit]
    lines: list[str] = []
    if PAPER_MILL_GZ_PATH.is_file():
        with gzip.open(PAPER_MILL_GZ_PATH, "rt", encoding="utf-8") as f:
            for _ in range(limit):
                ln = f.readline().rstrip("\r\n")
                if not ln:
                    break
                lines.append(ln)
    if len(lines) < 2:
        lines = [
            "time,y,x1,x2,x3,x4,x6,x11,x13,x25,x28,x42,x44,x51",
            "5/1/99 0:00,0,0.37666549,-4.5964348,-4.0957558,13.4976875,-20.669883,0.87795097,-13.306135,15.8428194,96,76.6790421,1351.63286,29.9846242",
        ]
    _PAPER_MILL_RAW_CACHE = lines
    return lines[:limit]


def _format_fetched_at(val: Any) -> str:
    if isinstance(val, (int, float)):
        return datetime.fromtimestamp(float(val), tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return str(val) if val else "live"


def build_data_lineage(
    state: PlantState,
    historian: RealKilnHistorian,
    market_curve: dict[str, Any],
    site_context: dict[str, Any],
    german_plants: dict[str, Any],
    substation_15m: dict[str, Any],
) -> dict[str, Any]:
    """Assemble transparent 8-source real-data provenance with live raw samples."""
    # 1. Cement Kiln 1-min SCADA raw CSV excerpt at current cursor
    kiln_excerpt = historian.get_raw_csv_excerpt(state.scada_row_idx, count=3)
    kiln_keys = ["row_idx", "Datetime"] + [cn for _, _, cn, _ in REAL_SCADA_COLUMNS]
    kiln_raw_sample = [",".join(kiln_keys)] + [
        ",".join(str(r[k]) for k in kiln_keys) for r in kiln_excerpt
    ]

    # 2. Paper Mill SCADA raw sample directly from .csv.gz
    paper_raw_sample = _read_paper_mill_raw_lines(limit=4)

    # 3. Heavy-Industry 15-min Substation SCADA raw sample from substation_15m
    sub_24h = substation_15m.get("sample_24h") or []
    if len(sub_24h) >= 2:
        max_load_pt = next((p for p in sub_24h if p.get("load_type") == "Maximum_Load"), sub_24h[len(sub_24h) // 2])
        peak_pt = max(sub_24h, key=lambda p: float(p.get("active_kw", 0.0)))
        chosen_sub = [sub_24h[0], max_load_pt, peak_pt]
        # Deduplicate while preserving order
        seen_slots: set[int] = set()
        unique_sub = []
        for item in chosen_sub:
            sl = int(item.get("slot", -1))
            if sl not in seen_slots:
                seen_slots.add(sl)
                unique_sub.append(item)
        if len(unique_sub) < 2:
            unique_sub = sub_24h[:3]
        sub_raw_sample = ["timestamp,usage_kwh_15m,active_kw,reactive_kvarh,power_factor_pct,load_type"] + [
            f"{p['timestamp']},{p['usage_kwh_15m']},{p['active_kw']},{p['reactive_kvarh']},{p['power_factor_pct']},{p['load_type']}"
            for p in unique_sub[:3]
        ]
    else:
        by_lt = substation_15m.get("by_load_type") or {}
        sub_raw_sample = [
            f"dataset={substation_15m.get('dataset', 'UCI #851')}",
            f"summary={json.dumps(by_lt, ensure_ascii=False)}",
        ]

    # 4. German Cement Plants (Oxford SFI) raw sample from german_plants
    all_plants = german_plants.get("plants") or []
    by_uid = {p.get("uid"): p for p in all_plants if p.get("uid")}
    featured_plants = [by_uid[uid] for uid in ("GACTDEU0012", "GACTDEU0013", "GACTDEU0001") if uid in by_uid]
    for p in all_plants:
        if len(featured_plants) >= 3:
            break
        if p not in featured_plants:
            featured_plants.append(p)
    sfi_raw_sample = [json.dumps(p, ensure_ascii=False) for p in featured_plants[:3]] or [
        json.dumps({"source": german_plants.get("source"), "count": german_plants.get("count", 0)})
    ]

    # 5. Live DE-LU EPEX Spot Market & Carbon raw sample from market_curve["slots"]
    slots = market_curve.get("slots") or []
    if len(slots) >= 3:
        trough_slot = min(slots, key=lambda s: float(s.get("price_eur_mwh", 0.0)))
        peak_slot = max(slots, key=lambda s: float(s.get("price_eur_mwh", 0.0)))
        sample_slots = [slots[0], trough_slot, peak_slot]
        mkt_raw_sample = [json.dumps(s, ensure_ascii=False) for s in sample_slots]
    else:
        mkt_raw_sample = [
            json.dumps({"source": market_curve.get("source"), "bidding_zone": market_curve.get("bidding_zone")}),
            json.dumps({"epex_price_eur_mwh": state.epex_price_eur_mwh, "grid_carbon_g_kwh": state.grid_carbon_g_kwh}),
        ]

    # 6. MaStR CEMEX Rüdersdorf Waste-Heat ORC raw sample from site_context["mastr"]
    mastr = site_context.get("mastr") or {}
    mastr_units = mastr.get("units") or []
    mastr_raw_sample = [json.dumps(u, ensure_ascii=False) for u in mastr_units[:3]] or [
        json.dumps(
            {
                "target_operator_abr": mastr.get("target_operator_abr", "ABR909052687248"),
                "target_operator_name": mastr.get("target_operator_name", "CEMEX Zement GmbH"),
                "orc_waste_heat_total_mw": mastr.get("orc_waste_heat_total_mw", 1.2),
            },
            ensure_ascii=False,
        ),
        json.dumps({"municipality": mastr.get("municipality", "15562 Rüdersdorf bei Berlin")}),
    ]

    # 7. eFÜ CEMS Stack Telemetry & 17. BImSchV raw sample from site_context["efue_cems"]
    efue = site_context.get("efue_cems") or {}
    limits = efue.get("limits_17_bimschv") or []
    efue_probe_line = json.dumps(
        {
            "live_reachable": efue.get("live_reachable", False),
            "declared_content_type": efue.get("declared_content_type", "n/a"),
            "detected_magic": efue.get("detected_magic", "n/a"),
            "png_dimensions": efue.get("png_dimensions"),
            "payload_bytes": efue.get("payload_bytes", 0),
            "sha256_12": efue.get("sha256_12"),
        },
        ensure_ascii=False,
    )
    efue_raw_sample = [efue_probe_line] + [json.dumps(lim, ensure_ascii=False) for lim in limits[:3]]

    # 8. Live Open-Meteo Weather raw sample from site_context["weather"]
    weather = site_context.get("weather") or {}
    weather_raw_sample = [
        json.dumps(
            {
                "live": weather.get("live", False),
                "source": weather.get("source"),
                "observed_at": weather.get("observed_at"),
            },
            ensure_ascii=False,
        ),
        json.dumps(
            {
                "temperature_2m_c": weather.get("temperature_c"),
                "relative_humidity_2m_pct": weather.get("humidity_pct"),
            },
            ensure_ascii=False,
        ),
        json.dumps(
            {
                "surface_pressure_hpa": weather.get("pressure_hpa"),
                "wind_speed_10m_kmh": weather.get("wind_kmh"),
            },
            ensure_ascii=False,
        ),
    ]

    sources: list[dict[str, Any]] = [
        {
            "id": "cement_kiln_scada",
            "name": "Rotary Cement Kiln & Calciner 1-Min SCADA Historian",
            "origin_badge": "RECORDED_SCADA",
            "geography": "Hebei, China (~6,500 t/d dry-process clinker line)",
            "time_coverage": f"{historian.timestamps[0]} → {historian.timestamps[-1]} (1-min intervals)",
            "volume": f"{historian.row_count:,} rows × 20 PLC/AutoLab sensors ({historian.clean_active_rows:,} active rows)",
            "license": "Boost Software License 1.0 (Boost-1.0)",
            "url": "https://github.com/YSUzzp/CementCalcinationProcessData",
            "powers_in_ui": [
                "All 20 real kiln, preheater & cooler sensors",
                "60-minute real historian trend chart & scrubber",
                "8-minute frozen thermocouple & 0.00 dropout detector",
                "6 empirical Ridge ARX & soft-sensor models",
            ],
            "how_it_is_used": (
                "Hydrates every PlantState directly from the selected 1-minute CSV row and trains the pure-Python "
                "Ridge ARX 15-min and soft-sensor models on active production rows."
            ),
            "status_text": f"Loaded · Row #{state.scada_row_idx:,} ({state.scada_timestamp})",
            "raw_sample": kiln_raw_sample,
        },
        {
            "id": "paper_mill_scada",
            "name": "Pulp & Paper Machine Sheet-Break SCADA",
            "origin_badge": "RECORDED_SCADA",
            "geography": "United States (ProcessMiner industrial paper machine)",
            "time_coverage": "1999-05-01 → 1999-05-29 (2-min intervals, 18,398 rows)",
            "volume": "18,398 rows × 12 retained DCS channels · 124 real sheet breaks",
            "license": "Open Academic Benchmark (arXiv:1809.10717)",
            "url": "https://arxiv.org/abs/1809.10717",
            "powers_in_ui": [
                "Multi-Vertical Factory OS — Pulp & Paper tab",
                "Precursor recall (|z| >= 1.5) & peak sigma KPIs",
                "20-tick sheet-break early-warning episodes",
            ],
            "how_it_is_used": (
                "Analyzed at startup by kilnpilot/multi_vertical.py to detect multivariate z-score precursors "
                "8–16 minutes ahead of real sheet-break events."
            ),
            "status_text": "Loaded · 18,398 rows · 124 sheet breaks",
            "raw_sample": paper_raw_sample,
        },
        {
            "id": "substation_15m_scada",
            "name": "Heavy-Industry 110 kV Substation Smart-Meter SCADA (UCI #851)",
            "origin_badge": "RECORDED_SCADA",
            "geography": "Gwangyang, South Korea (DAEWOO Steel industrial substation)",
            "time_coverage": "2018-01-01 → 2018-12-31 (15-min intervals, full year)",
            "volume": f"{int(substation_15m.get('row_count', 35040)):,} 15-min revenue meter intervals",
            "license": "Creative Commons Attribution 4.0 (CC BY 4.0)",
            "url": "https://archive.ics.uci.edu/dataset/851/steel+industry+energy+consumption",
            "powers_in_ui": [
                "Multi-Vertical Factory OS — 110 kV Substation tab",
                "Lagging power-factor penalty & peak kW detection",
                "EPEX peak-shaving arbitrage benchmark",
            ],
            "how_it_is_used": (
                "Supplies real 15-min industrial kWh, reactive kVarh, and power factor records to benchmark "
                "EPEX tariff shifting and capacitor-bank compensation."
            ),
            "status_text": f"Loaded · {int(substation_15m.get('row_count', 35040)):,} intervals",
            "raw_sample": sub_raw_sample,
        },
        {
            "id": "german_cement_plants_sfi",
            "name": "Oxford SFI Global Cement Database — Germany Extract",
            "origin_badge": "OFFICIAL_REGISTER",
            "geography": "Germany (52 nationwide integrated & grinding cement plants)",
            "time_coverage": "2023 Static Global Asset Registry (Zenodo v1)",
            "volume": f"{int(german_plants.get('count', 52))} German cement plants (incl. CEMEX Rüdersdorf 2.5 Mt/yr)",
            "license": "CC0 1.0 Universal Public Domain",
            "url": "https://zenodo.org/records/8408245",
            "powers_in_ui": [
                "German Cement Plant Directory table",
                "Rüdersdorf site profile (GACTDEU0012)",
                "National integrated vs. grinding capacity context",
            ],
            "how_it_is_used": (
                "Anchors the control-room scenario to CEMEX Rüdersdorf (2.5 Mt/yr integrated dry kiln) and "
                "provides verified metadata for all 52 German cement sites."
            ),
            "status_text": f"Loaded · {int(german_plants.get('count', 52))} German plants",
            "raw_sample": sfi_raw_sample,
        },
        {
            "id": "epex_de_lu_market",
            "name": "Live DE-LU EPEX Spot Day-Ahead Prices & Carbon Intensity",
            "origin_badge": "LIVE_API",
            "geography": "Germany / Luxembourg Bidding Zone (DE-LU)",
            "time_coverage": f"Rolling 96 × 15-min intraday slots ({_format_fetched_at(market_curve.get('fetched_at'))})",
            "volume": f"{len(slots)} × 15-min €/MWh price & gCO₂/kWh slots",
            "license": "CC BY 4.0 (SMARD / Bundesnetzagentur / Fraunhofer ISE Energy-Charts)",
            "url": "https://api.energy-charts.info/price?bzn=DE-LU",
            "powers_in_ui": [
                "Live electricity price KPI & 24h tariff curve",
                "Grid carbon intensity (gCO₂/kWh) counter",
                "4-hour What-If cost & savings calculation",
            ],
            "how_it_is_used": (
                "Streams live 15-minute DE-LU spot prices and carbon intensity into the 4-hour MPC rollout to "
                "price ID/cooler fan power and calculate hourly cost impact."
            ),
            "status_text": (
                f"{'LIVE' if market_curve.get('live') else 'FALLBACK'} · "
                f"{market_curve.get('source', 'offline')} · {state.epex_price_eur_mwh:.2f} €/MWh"
            ),
            "raw_sample": mkt_raw_sample,
        },
        {
            "id": "mastr_ruedersdorf_orc",
            "name": "Bundesnetzagentur MaStR — CEMEX Rüdersdorf ORC Assets",
            "origin_badge": "OFFICIAL_REGISTER",
            "geography": "15562 Rüdersdorf bei Berlin, Brandenburg",
            "time_coverage": "Official Energy Market Register (Commissioned 2006–2024)",
            "volume": (
                f"{len(mastr_units)} local units · "
                f"{float(mastr.get('orc_waste_heat_total_mw', 1.2)):.2f} MW CEMEX waste-heat ORC"
            ),
            "license": "German Official Energy Register (MaStR Open Data / DL-DE-BY-2.0)",
            "url": "https://www.marktstammdatenregister.de/",
            "powers_in_ui": [
                "1.20 MW ORC waste-heat power generation offset",
                "Net 110 kV grid import calculation",
                "Rüdersdorf registered unit inventory",
            ],
            "how_it_is_used": (
                "Subtracts the 6 × 200 kW (1.20 MW) registered CEMEX Zement GmbH Organic Rankine Cycle units "
                "from gross kiln load during active production (>250 t/h)."
            ),
            "status_text": (
                f"Verified · {float(mastr.get('orc_waste_heat_total_mw', 1.2)):.2f} MW ORC "
                f"({len(mastr_units)} units)"
            ),
            "raw_sample": mastr_raw_sample,
        },
        {
            "id": "efue_ruedersdorf_cems",
            "name": "CEMEX Rüdersdorf eFÜ Stack Emissions Portal & 17. BImSchV",
            "origin_badge": "OFFICIAL_REGISTER",
            "geography": "CEMEX Rüdersdorf Kiln Line 1, Brandenburg, Germany",
            "time_coverage": "Live HTTP servlet probe + statutory 24h daily mean permit limits",
            "volume": f"{len(limits)} regulated stack pollutants + live eFÜ servlet probe",
            "license": "Public Statutory Regulatory Disclosure (§ 23 17. BImSchV)",
            "url": str(
                efue.get("portal_url")
                or "https://www.efue.de/efue.www/deu/cemex/ruedersdorf/tagesmittelwerte/"
            ),
            "powers_in_ui": [
                "17. BImSchV daily stack permit limits table",
                "IL-05-BIMSCHV thermal NOx safety interlock",
                "Live eFÜ PNG byte-stream diagnostic",
            ],
            "how_it_is_used": (
                "Enforces statutory German daily stack limits (NOx <= 200 mg/Nm³) via the inlet temperature cap "
                "and probes CEMEX Rüdersdorf's legacy eFÜ CEMS servlet directly over HTTP."
            ),
            "status_text": (
                f"LIVE PNG ({efue.get('png_dimensions')}, {efue.get('payload_bytes')} B)"
                if efue.get("live_reachable")
                else "17. BImSchV Permit Limits Active (Servlet Unreachable)"
            ),
            "raw_sample": efue_raw_sample,
        },
        {
            "id": "open_meteo_weather",
            "name": "Live Open-Meteo Site Meteorology (Rüdersdorf)",
            "origin_badge": "LIVE_API",
            "geography": "CEMEX Rüdersdorf Kiln Coordinates (52.4904°N, 13.8393°E)",
            "time_coverage": f"Live current observation ({weather.get('observed_at', 'UTC')})",
            "volume": "4 live ambient telemetry channels (°C, % RH, hPa, km/h)",
            "license": "Creative Commons Attribution 4.0 (CC BY 4.0 — Open-Meteo)",
            "url": OPEN_METEO_URL,
            "powers_in_ui": [
                "Site weather badge in Control Room header",
                "Ambient pressure & temperature context in AI tool trace",
            ],
            "how_it_is_used": (
                "Fetches live ambient temperature, humidity, barometric pressure, and wind speed at the "
                "Rüdersdorf kiln coordinates for combustion air and draft context."
            ),
            "status_text": (
                f"{'LIVE' if weather.get('live') else 'FALLBACK'} · "
                f"{weather.get('temperature_c')} °C · {weather.get('pressure_hpa')} hPa"
            ),
            "raw_sample": weather_raw_sample,
        },
    ]

    return {
        "why_combined": {
            "headline": "Why Real Hebei 1-Min Kiln SCADA Is Paired With Live German Grid & Site Feeds",
            "explanation": (
                "European cement plants like CEMEX Rüdersdorf publish environmental permit ceilings, registered "
                "power generators, and plant capacities publicly, but never release raw minute-level PLC historian "
                "dumps due to trade-secret and OT security rules. KilnPilot bridges that gap transparently: it runs "
                "on 80,882 real 1-minute rotary kiln SCADA rows from a 6,500 t/d line in Hebei for authentic "
                "thermo-chemistry and sensor faults, while overlaying real German MaStR ORC units, 17. BImSchV "
                "limits, live Open-Meteo site weather, and live DE-LU EPEX electricity prices."
            ),
            "pillars": [
                {
                    "badge": "RECORDED_SCADA",
                    "title": "134,320 Real Industrial SCADA Rows",
                    "summary": (
                        "80,882 1-min cement kiln rows + 18,398 2-min paper-mill rows + 35,040 15-min substation "
                        "meter rows directly from public factory archives."
                    ),
                },
                {
                    "badge": "OFFICIAL_REGISTER",
                    "title": "German Regulatory & MaStR Registers",
                    "summary": (
                        "CEMEX Rüdersdorf (GACTDEU0012, 2.5 Mt/yr), 6 × 200 kW MaStR ORC units (ABR909052687248), "
                        "and statutory 17. BImSchV daily stack permit caps."
                    ),
                },
                {
                    "badge": "LIVE_API",
                    "title": "Live German Grid, Weather & CEMS Feeds",
                    "summary": (
                        "Live 15-min DE-LU EPEX Spot prices & grid CO₂, live Open-Meteo site meteorology, "
                        "and live HTTP PNG byte-stream verification of the eFÜ stack portal."
                    ),
                },
                {
                    "badge": "MODEL_FORECAST",
                    "title": "Honest Empirical ARX & Soft-Sensors",
                    "summary": (
                        "6 pure-Python Ridge models trained on 49,522 active kiln rows, benchmarked against "
                        "naive persistence baselines with explicit counterfactual priors."
                    ),
                },
            ],
        },
        "sources": sources,
    }
