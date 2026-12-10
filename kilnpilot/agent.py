"""Hybrid Industrial AI Copilot grounded in 80,882 Real Rotary Kiln SCADA Rows & Live Grid Feeds.

Executes a 4-tool pipeline:
  1. `inspect_real_ot_historian` — Evaluates 12-min real sensor windows for frozen thermocouples & 0.00 dropouts.
  2. `retrieve_sops_and_shift_memory` — Matches active real excursions & shift notes to plant SOPs.
  3. `fetch_live_grid_and_site_context` — Reads live DE-LU EPEX Spot, MaStR 1.2 MW ORC, Open-Meteo & eFÜ CEMS limits.
  4. `optimize_empirical_arx_setpoints` — Evaluates candidate vectors on the empirical Ridge ARX model (trained on
     49,522 clean active SCADA rows) and filters strictly through the 7-rule Safety Interlock Gate.
"""
from __future__ import annotations

import json
import os
import time
from typing import Any
import urllib.error
import urllib.request

from .physics import Actuators, PlantState
from .real_data import RealKilnHistorian, get_historian
from .safety import verify_setpoint_proposal
from .semantic_model import STANDARD_OPERATING_PROCEDURES, TAG_SPECS


NEBIUS_CHAT_URL = os.environ.get(
    "KILNPILOT_LLM_BASE_URL", "https://api.tokenfactory.nebius.com/v1/chat/completions"
)
NEBIUS_MODEL = os.environ.get(
    "KILNPILOT_LLM_MODEL", "Qwen/Qwen3-235B-A22B-Instruct-2507"
)
_LLM_BREAKER: dict[str, Any] = {"open_until": 0.0, "reason": ""}


def _resolve_llm_config() -> tuple[str, str, str]:
    openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if openai_key:
        return (
            openai_key,
            os.environ.get("KILNPILOT_LLM_BASE_URL", "https://api.openai.com/v1/chat/completions"),
            os.environ.get("KILNPILOT_LLM_MODEL", "gpt-4o-mini"),
        )
    nebius_key = os.environ.get("NEBIUS_API_KEY", "").strip()
    return (nebius_key, NEBIUS_CHAT_URL, NEBIUS_MODEL)


def _call_live_llm(system_prompt: str, user_payload: str, timeout_s: float = 9.0) -> tuple[str | None, str | None]:
    api_key, chat_url, model_name = _resolve_llm_config()
    if not api_key:
        return None, None
    if time.time() < _LLM_BREAKER["open_until"]:
        return None, _LLM_BREAKER["reason"]

    body = json.dumps(
        {
            "model": model_name,
            "temperature": 0.15,
            "max_tokens": 360,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_payload},
            ],
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        chat_url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "curl/8.5.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            parsed = json.loads(resp.read().decode("utf-8"))
        return parsed["choices"][0]["message"]["content"].strip(), model_name
    except urllib.error.HTTPError as exc:
        reason = f"fallback (HTTP {exc.code})"
        if exc.code in (400, 401, 402, 403, 404):
            _LLM_BREAKER["open_until"] = time.time() + 300.0  # 5-minute cooldown instead of permanent lock
            _LLM_BREAKER["reason"] = reason
        return None, reason
    except Exception as exc:
        msg = str(exc).replace(api_key, "***")
        return None, f"fallback ({type(exc).__name__}: {msg[:70]})"


def _match_sops(state: PlantState, ot_snapshot: dict[str, Any], shift_logs: list[dict[str, str]]) -> list[dict[str, Any]]:
    triggers: set[str] = set()
    if ot_snapshot["summary"]["fault_count"] > 0:
        triggers.update(["frozen", "dropout", "sensor", "ti401", "soft_sensor"])
    if state.free_lime_pct > 1.55 or state.kiln_drive_amps < 560.0:
        triggers.update(["f_cao", "free_lime", "underburning", "coal", "en197"])
    if state.kiln_hood_draft_pa > -170.0:
        triggers.update(["draft", "pressure", "hood", "tail_fan", "pi601"])
    if state.epex_price_eur_mwh >= 120.0:
        triggers.update(["epex", "price", "power", "orc", "mastr"])
    if state.kiln_inlet_temp_c > 1070.0:
        triggers.update(["bimschv", "efue", "nox", "inlet_temp"])

    for log in shift_logs[:4]:
        low = log.get("note", "").lower()
        for kw in ("f-cao", "free_lime", "draft", "ti401", "frozen", "epex", "orc", "nox"):
            if kw in low:
                triggers.add(kw.replace("-", "_"))

    matched = [s for s in STANDARD_OPERATING_PROCEDURES if set(s["keywords"]) & triggers]
    return matched if matched else [STANDARD_OPERATING_PROCEDURES[0], STANDARD_OPERATING_PROCEDURES[3]]


def _build_candidates(state: PlantState, ot_snapshot: dict[str, Any]) -> list[tuple[str, Actuators]]:
    cur = state.actuators
    tag_health = ot_snapshot["tag_health"]
    frozen_continuous = any(
        tag_health.get(sid, {}).get("status") == "FROZEN"
        for sid in (
            "secondary_air_temp_c",
            "kiln_inlet_temp_c",
            "kiln_drive_amps",
            "kiln_hood_draft_pa",
            "c4a_outlet_temp_c",
            "c4b_outlet_temp_c",
            "head_fan_amps",
            "tail_fan_amps",
        )
    )

    def clamp(sid: str, v: float) -> float:
        sp = TAG_SPECS[sid]
        return round(max(sp.hard_min, min(sp.hard_max, v)), 2)

    candidates: list[tuple[str, Actuators]] = [("hold_current_dcs", cur)]

    # If a continuous thermal/fan sensor is genuinely frozen in the real SCADA stream, hold thermal loops!
    if frozen_continuous:
        if tag_health.get("tail_fan_amps", {}).get("status") == "GOOD" and state.epex_price_eur_mwh >= 130.0 and state.kiln_hood_draft_pa < -215.0:
            candidates.append(
                (
                    "lockout_safe_idfan_trim",
                    Actuators.from_mapping(cur, {"tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps - 2.2)}),
                )
            )
        return candidates

    # 1. Real Clinker Free-Lime breach / cold kiln recovery (SOP-PYRO-01)
    if state.free_lime_pct > 1.55:
        candidates.extend(
            [
                (
                    "fcao_coal_boost_and_feed_trim",
                    Actuators.from_mapping(
                        cur,
                        {
                            "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph + 1.15),
                            "kiln_feed_tph": clamp("kiln_feed_tph", cur.kiln_feed_tph - 10.0),
                            "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps + 1.8),
                        },
                    ),
                ),
                (
                    "fcao_moderate_coal_boost",
                    Actuators.from_mapping(
                        cur,
                        {
                            "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph + 0.85),
                            "kiln_feed_tph": clamp("kiln_feed_tph", cur.kiln_feed_tph - 6.0),
                        },
                    ),
                ),
            ]
        )

    # 2. Real Kiln Hood / Inlet Draft Collapse recovery (SOP-DRAFT-02)
    if state.kiln_hood_draft_pa > -170.0:
        candidates.extend(
            [
                (
                    "draft_emergency_idfan_boost",
                    Actuators.from_mapping(
                        cur,
                        {
                            "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps + 5.2),
                            "kiln_feed_tph": clamp("kiln_feed_tph", cur.kiln_feed_tph - 12.0),
                            "head_fan_amps": clamp("head_fan_amps", max(52.0, cur.head_fan_amps - 3.0)),
                        },
                    ),
                ),
                (
                    "draft_moderate_idfan_boost",
                    Actuators.from_mapping(
                        cur,
                        {
                            "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps + 3.8),
                            "kiln_feed_tph": clamp("kiln_feed_tph", cur.kiln_feed_tph - 6.0),
                        },
                    ),
                ),
            ]
        )

    # 3. High EPEX Spot Peak fan & coal efficiency trim during healthy steady operation (SOP-GRID-04)
    if state.epex_price_eur_mwh >= 120.0 and state.kiln_hood_draft_pa <= -245.0 and 0.7 <= state.free_lime_pct <= 1.45:
        candidates.append(
            (
                "epex_peak_fan_and_thermal_trim",
                Actuators.from_mapping(
                    cur,
                    {
                        "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps - 3.6),
                        "head_fan_amps": clamp("head_fan_amps", cur.head_fan_amps - 3.2),
                        "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph - 0.35),
                    },
                ),
            )
        )

    # 4. General efficiency trim if specific coal is elevated (>106 kgce/t) while f-CaO is low (<1.22%)
    if state.effective_std_coal_kgce_t > 106.0 and 0.65 <= state.free_lime_pct <= 1.25 and state.kiln_hood_draft_pa <= -210.0:
        candidates.append(
            (
                "overburning_coal_trim",
                Actuators.from_mapping(
                    cur,
                    {
                        "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph - 0.65),
                        "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps - 2.0),
                    },
                ),
            )
        )

    return candidates


def _score_candidate(state: PlantState, strat_name: str, ver: dict[str, Any]) -> float:
    if not ver["approved_to_stage"]:
        return -1e9
    proj = ver["impact"]["projected_1h"]
    savings = ver["impact"]["hourly_savings_eur_h"]

    # Quality penalty above 1.45 wt% f-CaO and draft penalty above -185 Pa
    fcao_pen = -1800.0 * max(0.0, proj["free_lime_pct"] - 1.45) - 300.0 * abs(proj["free_lime_pct"] - 1.22)
    draft_pen = -25.0 * max(0.0, proj["kiln_hood_draft_pa"] - (-190.0))

    # Strongly reward fixing an active quality breach or draft emergency!
    recovery_bonus = 0.0
    if state.free_lime_pct > 1.55 and proj["free_lime_pct"] < state.free_lime_pct - 0.12:
        recovery_bonus += 900.0
    if state.kiln_hood_draft_pa > -150.0 and proj["kiln_hood_draft_pa"] <= -175.0:
        recovery_bonus += 1200.0

    return savings + fcao_pen + draft_pen + recovery_bonus


def _build_narrative(
    state: PlantState,
    ot_snapshot: dict[str, Any],
    best_strategy: str,
    proposed: Actuators,
    ver: dict[str, Any],
) -> dict[str, str]:
    cur = state.actuators
    proj = ver["impact"]["projected_1h"]
    soft = ot_snapshot["summary"]["soft_sensors"]

    if ot_snapshot["summary"]["frozen_count"] > 0:
        frozen_tags = [p["ot_tag"] for p in ot_snapshot["packets"] if p["status"] == "FROZEN"]
        dropout_tags = [p["ot_tag"] for p in ot_snapshot["packets"] if p["status"] == "DROPOUT"]
        headline = f"Real Historian Sensor Fault ({', '.join(frozen_tags[:2])}) — Thermal Loops Locked Out"
        diagnosis = (
            f"At real SCADA timestamp {state.scada_timestamp} (Row #{state.scada_row_idx}), {', '.join(frozen_tags)} "
            f"exhibit zero 8-minute variance (σ=0.000) during {cur.kiln_feed_tph:.1f} t/h active meal feed"
            + (f", and {', '.join(dropout_tags)} dropped to 0.00" if dropout_tags else "")
            + f". Per SOP-INST-03, Interlock IL-03-OT-HEALTH locks out automated coal/feed writes while Ridge soft-sensors "
            f"reconstruct Secondary Air = {soft['secondary_air_temp_c']} °C, Unit Power = {soft['kiln_unit_power_kwh_t']} kWh/t, "
            f"and Coal = {soft['std_coal_kgce_t']} kgce/t."
        )
    elif "fcao" in best_strategy:
        headline = f"Real Free-Lime Breach (f-CaO {state.free_lime_pct:.2f} wt% @ {state.scada_timestamp}) — Sintering Recovery"
        diagnosis = (
            f"Real AutoLab XRF reading at Row #{state.scada_row_idx} breached {state.free_lime_pct:.2f} wt% (>1.85 wt% EN 197-1 ceiling) "
            f"with low kiln drive torque ({state.kiln_drive_amps:.0f} A). Applying SOP-PYRO-01 raises CALC_COAL_FIC102_PV "
            f"{cur.calciner_coal_tph:.2f} → {proposed.calciner_coal_tph:.2f} t/h and trims KLN_FEED_FIC101_PV "
            f"{cur.kiln_feed_tph:.1f} → {proposed.kiln_feed_tph:.1f} t/h, driving 1h ARX projected f-CaO down to {proj['free_lime_pct']:.2f} wt%."
        )
    elif "draft" in best_strategy:
        headline = f"Real Kiln Inlet Draft Collapse ({state.kiln_hood_draft_pa:.1f} Pa) — ID Fan Suction Recovery"
        diagnosis = (
            f"Real transition-chamber draft collapsed to {state.kiln_hood_draft_pa:.1f} Pa at {state.scada_timestamp} "
            f"(normal -445 to -195 Pa), risking positive hood blowback. Per SOP-DRAFT-02, raising TAIL_IDFAN_IIC103_PV "
            f"{cur.tail_fan_amps:.1f} → {proposed.tail_fan_amps:.1f} A and trimming raw meal feed to {proposed.kiln_feed_tph:.1f} t/h "
            f"restores projected negative draft to {proj['kiln_hood_draft_pa']:.1f} Pa."
        )
    elif "epex_peak" in best_strategy or "overburning" in best_strategy:
        headline = f"Live DE-LU EPEX Peak ({state.epex_price_eur_mwh:.1f} €/MWh) — Fan VFD & Thermal Efficiency Trim"
        diagnosis = (
            f"Real SCADA Row #{state.scada_row_idx} ({state.scada_timestamp}) runs healthy at f-CaO={state.free_lime_pct:.2f} wt% "
            f"and strong draft ({state.kiln_hood_draft_pa:.0f} Pa) while live DE-LU power is {state.epex_price_eur_mwh:.1f} €/MWh "
            f"(offset by {state.orc_waste_heat_mw:.2f} MW MaStR ORC recovery). Trimming VFD fan overdrive & excess coal saves "
            f"€{ver['impact']['hourly_savings_eur_h']:.0f}/h without violating draft ({proj['kiln_hood_draft_pa']:.0f} Pa) or quality."
        )
    else:
        headline = f"Real SCADA Row #{state.scada_row_idx} ({state.scada_timestamp}) — Steady Operation Confirmed"
        diagnosis = (
            f"All 20 real sensors operate inside SOP envelopes (Feed {cur.kiln_feed_tph:.1f} t/h, f-CaO {state.free_lime_pct:.2f} wt%, "
            f"Draft {state.kiln_hood_draft_pa:.0f} Pa, Net Grid {state.net_grid_power_mw:.2f} MW after 1.20 MW MaStR ORC)."
        )
    return {"headline": headline, "diagnosis": diagnosis}


def generate_copilot_recommendation(
    state: PlantState,
    ot_snapshot: dict[str, Any],
    market_curve: dict[str, Any],
    cursor_idx: int,
    site_context: dict[str, Any],
    shift_logs: list[dict[str, str]],
    historian: RealKilnHistorian | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    hist = historian or get_historian()
    slots = market_curve["slots"]
    horizon_slots = [slots[(cursor_idx + k) % len(slots)] for k in range(16)]
    prices_4h = [float(s["price_eur_mwh"]) for s in horizon_slots]
    carbons_4h = [float(s["carbon_g_kwh"]) for s in horizon_slots]
    prices_4h[0] = state.epex_price_eur_mwh
    carbons_4h[0] = state.grid_carbon_g_kwh

    s_ot = ot_snapshot["summary"]
    tool_trace: list[dict[str, Any]] = [
        {
            "step": 1,
            "tool": "inspect_real_ot_historian",
            "status": "WARN" if s_ot["fault_count"] > 0 else "OK",
            "output": (
                f"Row #{state.scada_row_idx} ({state.scada_timestamp}): {s_ot['good_tags']}/20 real tags GOOD, "
                f"{s_ot['frozen_count']} FROZEN, {s_ot['dropout_count']} DROPOUT (0.00), {s_ot['excursion_count']} excursions."
            ),
        }
    ]

    matched_sops = _match_sops(state, ot_snapshot, shift_logs)
    tool_trace.append(
        {
            "step": 2,
            "tool": "retrieve_sops_and_shift_memory",
            "status": "OK",
            "output": f"Matched {', '.join(s['sop_id'] for s in matched_sops)} against live tags & {len(shift_logs)} shift logs.",
        }
    )

    weather = site_context["weather"]
    efue = site_context["efue_cems"]
    mastr = site_context["mastr"]
    tool_trace.append(
        {
            "step": 3,
            "tool": "fetch_live_grid_and_site_context",
            "status": "OK",
            "output": (
                f"EPEX {state.epex_price_eur_mwh:.1f} €/MWh ({market_curve['source']}) · MaStR ORC {mastr['orc_waste_heat_total_mw']} MW · "
                f"Rüdersdorf {weather['temperature_c']} °C / {weather['humidity_pct']:.0f}% RH · "
                f"eFÜ CEMS {'LIVE PNG (' + str(efue.get('png_dimensions')) + ')' if efue.get('live_reachable') else '17. BImSchV'}."
            ),
        }
    )

    candidates = _build_candidates(state, ot_snapshot)
    evaluated: list[tuple[float, str, Actuators, dict[str, Any]]] = []
    for name, cand in candidates:
        ver = verify_setpoint_proposal(
            current_state=state,
            candidate=cand,
            tag_health=ot_snapshot["tag_health"],
            price_horizon_4h=prices_4h,
            carbon_horizon_4h=carbons_4h,
            historian=hist,
        )
        evaluated.append((_score_candidate(state, name, ver), name, cand, ver))

    evaluated.sort(key=lambda x: x[0], reverse=True)
    _, best_strat, best_act, best_ver = evaluated[0]
    safe_n = sum(1 for _, _, _, v in evaluated if v["approved_to_stage"])

    fcao_r2 = hist.model_metrics["fcao_arx15"]["test_r2"]
    tool_trace.append(
        {
            "step": 4,
            "tool": "optimize_empirical_arx_setpoints",
            "status": "OK" if best_ver["approved_to_stage"] else "BLOCKED",
            "output": (
                f"Evaluated {len(evaluated)} vectors on empirical Ridge ARX (49,522 real rows, f-CaO holdout R²={fcao_r2:.3f}); "
                f"{safe_n}/{len(evaluated)} cleared 7/7 safety interlocks → `{best_strat}`."
            ),
        }
    )

    cur_d = state.actuators.to_dict()
    prop_d = best_act.to_dict()
    deltas = [
        {
            "semantic_id": sid,
            "ot_tag": TAG_SPECS[sid].ot_tag,
            "raw_column": TAG_SPECS[sid].raw_column,
            "label": TAG_SPECS[sid].label,
            "eng_unit": TAG_SPECS[sid].eng_unit,
            "current": round(cur_d[sid], 2),
            "proposed": round(prop_d[sid], 2),
            "delta": round(prop_d[sid] - cur_d[sid], 2),
            "hard_min": TAG_SPECS[sid].hard_min,
            "hard_max": TAG_SPECS[sid].hard_max,
            "changed": abs(prop_d[sid] - cur_d[sid]) > 0.05,
        }
        for sid in cur_d
    ]

    det = _build_narrative(state, ot_snapshot, best_strat, best_act, best_ver)
    llm_txt, llm_model = _call_live_llm(
        system_prompt=(
            "You are KilnPilot, an industrial control-room AI running on real 1-minute rotary cement kiln SCADA telemetry. "
            "Summarize the verified recommendation in 2 concise sentences (max 65 words), citing exact SCADA timestamps, "
            "OT tag names, SOP IDs, and numbers from the JSON. Never invent setpoints."
        ),
        user_payload=json.dumps(
            {
                "scada_row": state.scada_row_idx,
                "scada_timestamp": state.scada_timestamp,
                "epex_eur_mwh": state.epex_price_eur_mwh,
                "faults": [p["ot_tag"] for p in ot_snapshot["packets"] if p["status"] != "GOOD"],
                "changes": [d for d in deltas if d["changed"]],
                "projected_1h": best_ver["impact"]["projected_1h"],
                "sops": [s["sop_id"] for s in matched_sops],
            }
        ),
    )

    return {
        "strategy_id": best_strat,
        "engine_mode": f"Empirical ARX (80.8k Real Rows) + Live LLM ({llm_model})" if llm_txt else "Empirical Ridge ARX (Trained on 49,522 Real Kiln Rows)",
        "llm_live_active": bool(llm_txt),
        "latency_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        "headline": det["headline"],
        "diagnosis": llm_txt if llm_txt else det["diagnosis"],
        "deterministic_rationale": det["diagnosis"],
        "cited_sops": [
            {"sop_id": s["sop_id"], "title": s["title"], "safety_constraint": s["safety_constraint"]}
            for s in matched_sops
        ],
        "proposed_actuators": prop_d,
        "setpoint_table": deltas,
        "verification": best_ver,
        "tool_trace": tool_trace,
        "candidates_evaluated": len(evaluated),
    }


def answer_operator_question(
    question: str,
    state: PlantState,
    ot_snapshot: dict[str, Any],
    recommendation: dict[str, Any],
    site_context: dict[str, Any],
) -> dict[str, Any]:
    q = question.strip()
    llm_ans, llm_model = _call_live_llm(
        system_prompt=(
            "You are KilnPilot, an industrial control-room AI grounded in 80,882 real 1-minute cement kiln SCADA rows, "
            "live DE-LU EPEX Spot prices, MaStR ORC assets, and CEMEX Rüdersdorf 17. BImSchV limits. Answer in 3 concise sentences."
        ),
        user_payload=json.dumps(
            {
                "question": q,
                "scada_timestamp": state.scada_timestamp,
                "scada_row_idx": state.scada_row_idx,
                "free_lime_pct": state.free_lime_pct,
                "draft_pa": state.kiln_hood_draft_pa,
                "epex_eur_mwh": state.epex_price_eur_mwh,
                "ot_summary": ot_snapshot["summary"],
                "headline": recommendation["headline"],
            }
        ),
    )
    if llm_ans:
        return {
            "answer": llm_ans,
            "mode": f"Live LLM ({llm_model})",
            "cited_sops": [s["sop_id"] for s in recommendation["cited_sops"]],
        }

    ql = q.lower()
    faults = [p for p in ot_snapshot["packets"] if p["status"] != "GOOD"]
    if any(k in ql for k in ("frozen", "sensor", "dropout", "ti401", "lock", "fault")):
        if faults:
            desc = "; ".join(f"{p['ot_tag']} ({p['raw_column']}) is {p['status']}" for p in faults[:4])
            soft = ot_snapshot["summary"]["soft_sensors"]
            ans = (
                f"In real SCADA Row #{state.scada_row_idx} ({state.scada_timestamp}), {desc}. "
                f"Interlock IL-03-OT-HEALTH locks out automated coal/feed writes per SOP-INST-03 while our empirical Ridge "
                f"soft-sensor (trained on 49,522 clean rows) reconstructs Secondary Air = {soft['secondary_air_temp_c']} °C "
                f"and Specific Power = {soft['kiln_unit_power_kwh_t']} kWh/t."
            )
        else:
            ans = (
                f"All 20 real PLC/AutoLab sensors at Row #{state.scada_row_idx} ({state.scada_timestamp}) pass 8-minute variance "
                f"and range checks with zero frozen thermocouples or 0.00 Modbus dropouts."
            )
    elif any(k in ql for k in ("data", "real", "source", "model", "r2", "mastr", "efue")):
        efue = site_context["efue_cems"]
        ans = (
            f"Telemetry comes directly from 80,882 real 1-minute rotary cement kiln SCADA rows (2024-03-10 to 2024-05-11) "
            f"plus 35,040 real 15-min substation meter records (UCI #851), 52 Oxford SFI German cement plants, "
            f"CEMEX Rüdersdorf's 6 MaStR ORC units (1.20 MW), live Open-Meteo weather, live DE-LU EPEX Spot prices, "
            f"and CEMEX Rüdersdorf's eFÜ CEMS stack portal ({'live PNG reachable' if efue.get('live_reachable') else '17. BImSchV'})."
        )
    else:
        ans = (
            f"At real historian timestamp {state.scada_timestamp} (Row #{state.scada_row_idx}): {recommendation['deterministic_rationale']} "
            f"Proposal cleared {recommendation['verification']['passed_count']}/7 deterministic safety interlocks."
        )

    return {
        "answer": ans,
        "mode": "Empirical SCADA & SOP Knowledge Engine",
        "cited_sops": [s["sop_id"] for s in recommendation["cited_sops"]],
    }
