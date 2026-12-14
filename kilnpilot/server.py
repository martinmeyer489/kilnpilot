"""HTTP API + Real-Data Historian Replay Controller + Static Control Room SPA Server."""
from __future__ import annotations

from collections import deque
from dataclasses import replace
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import threading
import time
from typing import Any
from urllib.parse import parse_qs, urlsplit

from .agent import answer_operator_question, generate_copilot_recommendation
from .energy_investigation import build_investigation_payload
from .evaluation_suite import run_reliability_evaluation_suite
from .lineage import METRIC_GLOSSARY, build_data_lineage, build_plain_english_story
from .market_feed import get_market_curve, pick_cursor_for_mode
from .multi_vertical import get_multi_vertical_showcase
from .ot_ingestion import build_ot_snapshot
from .physics import Actuators, PlantState, REAL_SCENARIO_EPISODES, build_state_from_real_row
from .real_data import (
    fetch_ruedersdorf_live_context,
    get_historian,
    get_substation_15m_profile,
    load_german_cement_plants,
)
from .realtime_telemetry import (
    get_cached_live_summary,
    get_live_telemetry_snapshot,
    warm_live_telemetry_async,
)
from .safety import verify_setpoint_proposal
from .semantic_model import export_semantic_catalog
from .storage import RuntimeStore


ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIST_DIR = ROOT_DIR / "web" / "dist"
DEFAULT_DB_PATH = ROOT_DIR / "data" / "runtime.db"

MAX_BODY_BYTES = 16384
DEFAULT_RATE_LIMIT_RPM = 120
_VALID_ACTUATOR_KEYS = frozenset(
    {"kiln_feed_tph", "calciner_coal_tph", "tail_fan_amps", "head_fan_amps"}
)
_OPERATOR_ONLY_ROUTES = frozenset({"/api/approve", "/api/reject", "/api/shift-log"})
_CTRL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")


class _PayloadTooLargeError(Exception):
    """Raised when an HTTP request body exceeds MAX_BODY_BYTES."""


def _sanitize_text(val: Any, *, default: str = "", max_len: int = 400) -> str:
    if val is None:
        return default
    if not isinstance(val, str):
        val = str(val)
    cleaned = _CTRL_CHARS_RE.sub(" ", val).strip()
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].strip()
    return cleaned or default


def _parse_int_param(val: Any, default: int, name: str) -> int:
    if val is None:
        return default
    if isinstance(val, bool):
        raise ValueError(f"Invalid integer for '{name}': boolean not permitted")
    if isinstance(val, int):
        return val
    if isinstance(val, float):
        if not math.isfinite(val) or not val.is_integer():
            raise ValueError(f"Invalid integer for '{name}': must be a finite whole number")
        return int(val)
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return default
        try:
            return int(s)
        except ValueError as exc:
            raise ValueError(f"Invalid integer for '{name}': {val!r}") from exc
    raise ValueError(f"Invalid integer for '{name}'")


def _validate_actuator_overrides(overrides: Any) -> dict[str, float]:
    if not isinstance(overrides, dict):
        raise ValueError("actuators must be a JSON object")
    cleaned: dict[str, float] = {}
    for key, val in overrides.items():
        if key not in _VALID_ACTUATOR_KEYS:
            raise ValueError(f"Unknown actuator key: {key!r}")
        if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(float(val)):
            raise ValueError(f"Invalid actuator value for {key!r}: must be a finite number")
        cleaned[key] = float(val)
    return cleaned


def _normalize_origin_set(raw_origins: set[str] | list[str] | str | None) -> set[str]:
    if raw_origins is None:
        return set()
    if isinstance(raw_origins, str):
        items = [part.strip() for part in raw_origins.split(",") if part.strip()]
    else:
        items = [str(part).strip() for part in raw_origins if str(part).strip()]
    out: set[str] = set()
    for item in items:
        if item.lower() == "null":
            continue
        parsed = urlsplit(item)
        netloc = parsed.netloc.lower()
        if netloc:
            out.add(netloc)
        elif "://" not in item and "/" not in item:
            out.add(item.lower())
    return out


class PlantController:
    """Thread-safe controller replaying 80,882 real 1-min SCADA rows + live German grid/site feeds."""

    def __init__(self, db_path: Path = DEFAULT_DB_PATH) -> None:
        self._lock = threading.Lock()
        self.historian = get_historian()
        self.substation_15m = get_substation_15m_profile()
        self.german_plants = load_german_cement_plants()
        self.site_context = fetch_ruedersdorf_live_context()
        self.store = RuntimeStore(db_path)
        self.market_curve = get_market_curve()
        self.cursor_idx = 0
        self._cached_rec: dict[str, Any] | None = None
        self._cached_eval: dict[str, Any] | None = None
        self.state: PlantState = self._load_episode_state("real_energy_drift_56850")

    def _load_episode_state(self, scenario_id: str) -> PlantState:
        ep = REAL_SCENARIO_EPISODES.get(scenario_id) or REAL_SCENARIO_EPISODES["real_energy_drift_56850"]
        self.market_curve = get_market_curve()
        self.site_context = fetch_ruedersdorf_live_context()
        slots = self.market_curve["slots"]
        self.cursor_idx = pick_cursor_for_mode(slots, ep.get("market_cursor_override"))
        slot = slots[self.cursor_idx]
        orc_mw = float(self.site_context["mastr"].get("orc_waste_heat_total_mw", 1.20))

        self._cached_rec = None
        return build_state_from_real_row(
            row_idx=int(ep["scada_row_idx"]),
            scenario_id=ep["id"],
            epex_price_eur_mwh=float(slot["price_eur_mwh"]),
            grid_carbon_g_kwh=float(slot["carbon_g_kwh"]),
            market_time_label=slot["label"],
            orc_waste_heat_mw=orc_mw,
            historian=self.historian,
        )

    def _real_history_window(self, center_row_idx: int, minutes: int = 60, stride: int = 2) -> list[dict[str, Any]]:
        """Extract trailing 60 minutes of real recorded 1-minute SCADA history straight from the CSV archive."""
        start = max(0, center_row_idx - minutes)
        pts: list[dict[str, Any]] = []
        for idx in range(start, center_row_idx + 1, stride):
            r = self.historian.get_row(idx)
            pts.append(
                {
                    "row_idx": idx,
                    "timestamp": r["timestamp"][11:16],
                    "full_timestamp": r["timestamp"],
                    "free_lime_pct": round(r["free_lime_pct"], 2),
                    "kiln_inlet_temp_c": round(r["kiln_inlet_temp_c"], 1),
                    "secondary_air_temp_c": round(r["secondary_air_temp_c"], 1),
                    "kiln_drive_amps": round(r["kiln_drive_amps"], 1),
                    "kiln_hood_draft_pa": round(r["kiln_hood_draft_pa"], 1),
                    "kiln_feed_tph": round(r["kiln_feed_tph"], 1),
                    "calciner_coal_tph": round(r["calciner_coal_tph"], 2),
                }
            )
        return pts

    def _compute_bundle_unlocked(self, refresh_rec: bool = False) -> dict[str, Any]:
        ot = build_ot_snapshot(self.state, historian=self.historian)
        shift_logs = self.store.list_shift_logs()
        if self._cached_rec is None or refresh_rec:
            self._cached_rec = generate_copilot_recommendation(
                state=self.state,
                ot_snapshot=ot,
                market_curve=self.market_curve,
                cursor_idx=self.cursor_idx,
                site_context=self.site_context,
                shift_logs=shift_logs,
                historian=self.historian,
            )
        fcao_m = (self.historian.model_metrics or {}).get("fcao_arx15") or {}
        sampled_fallback = int(fcao_m.get("train_rows", 0)) + int(fcao_m.get("test_rows", 0))
        return {
            "plant_catalog": export_semantic_catalog(),
            "real_data_provenance": {
                "kiln_scada_rows": self.historian.row_count,
                "kiln_eligible_active_rows": int(
                    getattr(self.historian, "clean_eligible_rows", self.historian.clean_active_rows)
                ),
                "kiln_sampled_model_rows": int(
                    getattr(self.historian, "sampled_model_rows", sampled_fallback or self.historian.clean_active_rows)
                ),
                "kiln_clean_train_rows": int(
                    getattr(self.historian, "sampled_model_rows", self.historian.clean_active_rows)
                ),
                "kiln_time_range": f"{self.historian.timestamps[0]} → {self.historian.timestamps[-1]}",
                "model_validation": self.historian.model_metrics,
                "model_evaluation": getattr(self.historian, "model_evaluation", self.historian.model_metrics),
                "substation_15m": self.substation_15m,
                "german_cement_plants": {
                    "source": self.german_plants.get("source"),
                    "count": self.german_plants.get("count", 0),
                    "featured": [
                        p
                        for p in self.german_plants.get("plants", [])
                        if p.get("city") in ("Rüdersdorf bei Berlin", "Eisenhüttenstadt", "Deuna", "Bernburg", "Geseke", "Lengerich")
                    ][:8],
                },
                "ruedersdorf_live": self.site_context,
            },
            "scenarios": [
                {
                    "id": ep["id"],
                    "scada_row_idx": ep["scada_row_idx"],
                    "title": ep["title"],
                    "badge": ep["badge"],
                    "summary": ep["summary"],
                }
                for ep in REAL_SCENARIO_EPISODES.values()
            ],
            "state": self.state.metrics_dict(),
            "real_history_60m": self._real_history_window(self.state.scada_row_idx, minutes=60, stride=2),
            "market": {
                **self.market_curve,
                "cursor_idx": self.cursor_idx,
            },
            "ot": ot,
            "recommendation": self._cached_rec,
            "investigation": build_investigation_payload(
                state=self.state,
                ot_snapshot=ot,
                recommendation=self._cached_rec,
                historian=self.historian,
            ),
            "story": build_plain_english_story(self.state, ot, self._cached_rec),
            "data_lineage": build_data_lineage(
                state=self.state,
                historian=self.historian,
                market_curve=self.market_curve,
                site_context=self.site_context,
                german_plants=self.german_plants,
                substation_15m=self.substation_15m,
            ),
            "metric_glossary": METRIC_GLOSSARY,
            "multi_vertical": get_multi_vertical_showcase(self.state.epex_price_eur_mwh),
            "live_ticker": get_cached_live_summary(),
            "shift_logs": shift_logs,
            "audit_trail": self.store.list_audit_events(),
            "llm_configured": bool(
                os.environ.get("OPENAI_API_KEY", "").strip() or os.environ.get("NEBIUS_API_KEY", "").strip()
            ),
        }

    def get_bootstrap(self) -> dict[str, Any]:
        with self._lock:
            return self._compute_bundle_unlocked()

    def get_investigation(self) -> dict[str, Any]:
        with self._lock:
            ot = build_ot_snapshot(self.state, historian=self.historian)
            if self._cached_rec is None:
                shift_logs = self.store.list_shift_logs()
                self._cached_rec = generate_copilot_recommendation(
                    state=self.state,
                    ot_snapshot=ot,
                    market_curve=self.market_curve,
                    cursor_idx=self.cursor_idx,
                    site_context=self.site_context,
                    shift_logs=shift_logs,
                    historian=self.historian,
                )
            return build_investigation_payload(
                state=self.state,
                ot_snapshot=ot,
                recommendation=self._cached_rec,
                historian=self.historian,
            )

    def switch_scenario(self, scenario_id: str) -> dict[str, Any]:
        if scenario_id not in REAL_SCENARIO_EPISODES:
            raise ValueError(f"Unknown scenario_id: {scenario_id}")
        with self._lock:
            self.state = self._load_episode_state(scenario_id)
            ep = REAL_SCENARIO_EPISODES[scenario_id]
            self.store.record_audit(
                event_type="REAL_EPISODE_LOADED",
                scenario_id=scenario_id,
                actor="Control Room Engineer",
                summary=f"Jumped to real SCADA Row #{ep['scada_row_idx']}: {ep['title']}",
                payload={"scada_row_idx": ep["scada_row_idx"]},
            )
            return self._compute_bundle_unlocked(refresh_rec=True)

    def seek_real_row(self, row_idx: int) -> dict[str, Any]:
        """Jump directly to any of the 80,882 real 1-minute SCADA rows (0 .. 80,881)."""
        parsed_idx = _parse_int_param(row_idx, 0, "row_idx")
        with self._lock:
            clamped = max(0, min(self.historian.row_count - 1, parsed_idx))
            slot = self.market_curve["slots"][self.cursor_idx]
            orc_mw = float(self.site_context["mastr"].get("orc_waste_heat_total_mw", 1.20))
            self.state = build_state_from_real_row(
                row_idx=clamped,
                scenario_id=self.state.scenario_id,
                epex_price_eur_mwh=float(slot["price_eur_mwh"]),
                grid_carbon_g_kwh=float(slot["carbon_g_kwh"]),
                market_time_label=slot["label"],
                orc_waste_heat_mw=orc_mw,
                historian=self.historian,
            )
            self._cached_rec = None
            return self._compute_bundle_unlocked(refresh_rec=True)

    def preview_what_if(self, actuator_overrides: dict[str, Any]) -> dict[str, Any]:
        cleaned = _validate_actuator_overrides(actuator_overrides)
        with self._lock:
            cand = Actuators.from_mapping(self.state.actuators, cleaned)
            ot = build_ot_snapshot(self.state, historian=self.historian)
            slots = self.market_curve["slots"]
            horizon_slots = [slots[(self.cursor_idx + k) % len(slots)] for k in range(16)]
            prices_4h = [float(s["price_eur_mwh"]) for s in horizon_slots]
            carbons_4h = [float(s["carbon_g_kwh"]) for s in horizon_slots]
            prices_4h[0] = self.state.epex_price_eur_mwh
            carbons_4h[0] = self.state.grid_carbon_g_kwh
            ver = verify_setpoint_proposal(
                current_state=self.state,
                candidate=cand,
                tag_health=ot["tag_health"],
                price_horizon_4h=prices_4h,
                carbon_horizon_4h=carbons_4h,
                historian=self.historian,
            )
            return {
                "candidate_actuators": cand.to_dict(),
                "verification": ver,
            }

    def approve_and_apply_replay(
        self,
        actuator_overrides: dict[str, Any],
        operator_note: str = "",
        actor: str = "Demo Visitor (Replay Only)",
    ) -> tuple[bool, dict[str, Any]]:
        cleaned = _validate_actuator_overrides(actuator_overrides)
        clean_note = _sanitize_text(operator_note, default="", max_len=400)
        clean_actor = _sanitize_text(actor, default="Demo Visitor (Replay Only)", max_len=80)

        with self._lock:
            cand = Actuators.from_mapping(self.state.actuators, cleaned)
            ot = build_ot_snapshot(self.state, historian=self.historian)
            slots = self.market_curve["slots"]
            horizon_slots = [slots[(self.cursor_idx + k) % len(slots)] for k in range(16)]
            prices_4h = [float(s["price_eur_mwh"]) for s in horizon_slots]
            carbons_4h = [float(s["carbon_g_kwh"]) for s in horizon_slots]
            prices_4h[0] = self.state.epex_price_eur_mwh
            carbons_4h[0] = self.state.grid_carbon_g_kwh

            ver = verify_setpoint_proposal(
                current_state=self.state,
                candidate=cand,
                tag_health=ot["tag_health"],
                price_horizon_4h=prices_4h,
                carbon_horizon_4h=carbons_4h,
                historian=self.historian,
            )
            if not ver["approved_to_stage"]:
                self.store.record_audit(
                    event_type="INTERLOCK_BLOCKED",
                    scenario_id=self.state.scenario_id,
                    actor="Deterministic Safety Gate",
                    summary=f"Blocked unsafe simulated setpoint @ Row #{self.state.scada_row_idx}: {'; '.join(ver['blocked_reasons'])}",
                    payload={"candidate": cand.to_dict(), "blocked_reasons": ver["blocked_reasons"]},
                )
                return False, {
                    "error": "Safety interlock blocked simulated setpoint",
                    "verification": ver,
                    "audit_trail": self.store.list_audit_events(),
                }

            prev_act = self.state.actuators.to_dict()
            new_act = cand.to_dict()
            changed_desc = ", ".join(
                f"{k}: {prev_act[k]:.2f}→{new_act[k]:.2f}"
                for k in prev_act
                if abs(new_act[k] - prev_act[k]) > 0.05
            ) or "steady setpoints confirmed"

            # Apply empirical 15-min ARX response on top of current replay state and advance market slot
            proj_1h = ver["impact"]["projected_1h"]
            self.cursor_idx = (self.cursor_idx + 1) % len(slots)
            next_slot = slots[self.cursor_idx]
            next_row_idx = min(self.historian.row_count - 1, self.state.scada_row_idx + 15)
            next_base = build_state_from_real_row(
                row_idx=next_row_idx,
                scenario_id=self.state.scenario_id,
                epex_price_eur_mwh=float(next_slot["price_eur_mwh"]),
                grid_carbon_g_kwh=float(next_slot["carbon_g_kwh"]),
                market_time_label=next_slot["label"],
                orc_waste_heat_mw=self.state.orc_waste_heat_mw,
                historian=self.historian,
            )
            step1 = ver["trajectory_4h"][0]
            self.state = replace(
                next_base,
                actuators=cand,
                free_lime_pct=step1["candidate_free_lime"],
                kiln_hood_draft_pa=step1["candidate_draft_pa"],
                kiln_inlet_temp_c=proj_1h["kiln_inlet_temp_c"],
                net_grid_power_mw=step1["candidate_mw"],
            )
            self._cached_rec = None

            note_suffix = f" ({clean_note})" if clean_note else ""
            self.store.record_audit(
                event_type="PROPOSAL_APPROVED",
                scenario_id=self.state.scenario_id,
                actor=clean_actor,
                summary=f"Simulated setpoint change applied to replay ({changed_desc}){note_suffix}",
                payload={"previous": prev_act, "applied": new_act, "proj_1h": proj_1h},
            )
            return True, self._compute_bundle_unlocked(refresh_rec=True)

    approve_and_execute = approve_and_apply_replay

    def reject_proposal(
        self,
        reason: str,
        actor: str = "Demo Visitor (Replay Only)",
    ) -> dict[str, Any]:
        clean_reason = _sanitize_text(
            reason,
            default="Operator elected to continue monitoring replay trajectory.",
            max_len=400,
        )
        clean_actor = _sanitize_text(actor, default="Demo Visitor (Replay Only)", max_len=80)
        with self._lock:
            self.store.record_audit(
                event_type="PROPOSAL_REJECTED",
                scenario_id=self.state.scenario_id,
                actor=clean_actor,
                summary=f"Rejected simulated recommendation @ Row #{self.state.scada_row_idx} — {clean_reason}",
                payload={"scada_row_idx": self.state.scada_row_idx},
            )
            return self._compute_bundle_unlocked(refresh_rec=False)

    def step_real_historian(self, minutes: int = 15) -> dict[str, Any]:
        """Replay actual recorded consecutive minutes from the 80,882-row SCADA CSV archive."""
        parsed_m = _parse_int_param(minutes, 15, "minutes")
        delta_m = max(1, min(240, parsed_m))
        with self._lock:
            slots = self.market_curve["slots"]
            if delta_m >= 15:
                self.cursor_idx = (self.cursor_idx + max(1, delta_m // 15)) % len(slots)
            slot = slots[self.cursor_idx]
            next_row = (self.state.scada_row_idx + delta_m) % self.historian.row_count
            orc_mw = float(self.site_context["mastr"].get("orc_waste_heat_total_mw", 1.20))
            self.state = build_state_from_real_row(
                row_idx=next_row,
                scenario_id=self.state.scenario_id,
                epex_price_eur_mwh=float(slot["price_eur_mwh"]),
                grid_carbon_g_kwh=float(slot["carbon_g_kwh"]),
                market_time_label=slot["label"],
                orc_waste_heat_mw=orc_mw,
                historian=self.historian,
            )
            self._cached_rec = None
            self.store.record_audit(
                event_type="HISTORIAN_REPLAY_STEP",
                scenario_id=self.state.scenario_id,
                actor="Real SCADA Replay",
                summary=f"Replayed +{delta_m} min in 2024 SCADA archive → Row #{next_row} ({self.state.scada_timestamp}).",
            )
            return self._compute_bundle_unlocked(refresh_rec=True)

    def add_shift_note(self, author: str, area: str, note: str) -> dict[str, Any]:
        clean_note = _sanitize_text(note, default="", max_len=1000)
        if not clean_note:
            raise ValueError("Shift note cannot be empty")
        clean_author = _sanitize_text(author, default="Leitstand Operator", max_len=60)
        clean_area = _sanitize_text(area, default="Pyroprocessing", max_len=40)
        with self._lock:
            entry = self.store.add_shift_log(author=clean_author, area=clean_area, note=clean_note)
            self.store.record_audit(
                event_type="SHIFT_LOG_INGESTED",
                scenario_id=self.state.scenario_id,
                actor=entry["author"],
                summary=f"Ingested shift handover note ({entry['area']}): {clean_note[:90]}",
            )
            return self._compute_bundle_unlocked(refresh_rec=True)

    def ask_copilot(self, question: str) -> dict[str, Any]:
        clean_q = _sanitize_text(question, default="", max_len=1000)
        if not clean_q:
            raise ValueError("Question cannot be empty")
        with self._lock:
            bundle = self._compute_bundle_unlocked(refresh_rec=False)
            return answer_operator_question(
                question=clean_q,
                state=self.state,
                ot_snapshot=bundle["ot"],
                recommendation=bundle["recommendation"],
                site_context=self.site_context,
                shift_logs=bundle["shift_logs"],
                historian=self.historian,
                market_curve=self.market_curve,
                cursor_idx=self.cursor_idx,
            )


def _resolve_rate_limit_rpm(rate_limit_rpm: int | None) -> int:
    if rate_limit_rpm is not None:
        return max(0, int(rate_limit_rpm))
    raw = os.environ.get("KILNPILOT_RATE_LIMIT_RPM", str(DEFAULT_RATE_LIMIT_RPM)).strip()
    try:
        return max(0, int(raw))
    except ValueError:
        return DEFAULT_RATE_LIMIT_RPM


def _resolve_auth_tokens(auth_tokens: dict[str, dict[str, str]] | None) -> dict[str, dict[str, str]]:
    if auth_tokens is not None:
        return {
            str(k): {
                "actor": _sanitize_text((v or {}).get("actor"), default="Authenticated User", max_len=60),
                "role": str((v or {}).get("role") or "viewer").strip().lower(),
            }
            for k, v in auth_tokens.items()
            if str(k).strip()
        }
    raw = os.environ.get("KILNPILOT_AUTH_TOKENS", "").strip()
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    if not isinstance(parsed, dict):
        return {}
    out: dict[str, dict[str, str]] = {}
    for k, v in parsed.items():
        if isinstance(k, str) and k.strip() and isinstance(v, dict):
            out[k] = {
                "actor": _sanitize_text(v.get("actor"), default="Authenticated User", max_len=60),
                "role": str(v.get("role") or "viewer").strip().lower(),
            }
    return out


def create_http_handler(
    controller: PlantController,
    static_dir: Path = WEB_DIST_DIR,
    *,
    rate_limit_rpm: int | None = None,
    auth_tokens: dict[str, dict[str, str]] | None = None,
    allowed_origins: set[str] | None = None,
):
    effective_rpm = _resolve_rate_limit_rpm(rate_limit_rpm)
    effective_tokens = _resolve_auth_tokens(auth_tokens)
    effective_origins = (
        _normalize_origin_set(allowed_origins)
        if allowed_origins is not None
        else _normalize_origin_set(os.environ.get("KILNPILOT_ALLOWED_ORIGINS", ""))
    )
    rate_lock = threading.Lock()
    rate_buckets: dict[str, deque[float]] = {}

    class KilnPilotHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def _send_security_headers(self) -> None:
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "same-origin")

        def _send_json(
            self,
            status: int,
            payload: dict[str, Any],
            extra_headers: dict[str, str] | None = None,
        ) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            if extra_headers:
                for hk, hv in extra_headers.items():
                    self.send_header(hk, hv)
            self._send_security_headers()
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(raw)

        def _read_json_body(self) -> dict[str, Any]:
            te = (self.headers.get("Transfer-Encoding") or "").strip().lower()
            if "chunked" in te:
                raise ValueError("Chunked transfer encoding is not supported")
            raw_cl = self.headers.get("Content-Length")
            if raw_cl is None:
                return {}
            try:
                length = int(raw_cl.strip())
            except ValueError as exc:
                raise ValueError("Invalid Content-Length header") from exc
            if length < 0:
                raise ValueError("Negative Content-Length header")
            if length > MAX_BODY_BYTES:
                raise _PayloadTooLargeError("Payload too large")
            if length == 0:
                return {}
            raw_bytes = self.rfile.read(length)
            if len(raw_bytes) > MAX_BODY_BYTES:
                raise _PayloadTooLargeError("Payload too large")
            try:
                raw_text = raw_bytes.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise ValueError("Request body must be valid UTF-8") from exc
            if not raw_text.strip():
                return {}
            parsed = json.loads(raw_text)
            if not isinstance(parsed, dict):
                raise ValueError("Request JSON body must be an object")
            return parsed

        def _check_rate_limit(self) -> int | None:
            if effective_rpm <= 0:
                return None
            client_ip = str(self.client_address[0]) if self.client_address else "unknown"
            now = time.monotonic()
            cutoff = now - 60.0
            with rate_lock:
                dq = rate_buckets.setdefault(client_ip, deque())
                while dq and dq[0] <= cutoff:
                    dq.popleft()
                if len(dq) >= effective_rpm:
                    return max(1, int(math.ceil(60.0 - (now - dq[0]))))
                dq.append(now)
            return None

        def _check_csrf_origin(self) -> bool:
            origin = self.headers.get("Origin")
            if origin is None or not origin.strip():
                return True
            origin_netloc = urlsplit(origin.strip()).netloc.lower()
            if not origin_netloc:
                return False
            host_header = (self.headers.get("Host") or "").strip().lower()
            if host_header and origin_netloc == host_header:
                return True
            if effective_origins and origin_netloc in effective_origins:
                return True
            return False

        def _authenticate_post(self) -> dict[str, str] | None:
            if not effective_tokens:
                return None
            auth_hdr = (self.headers.get("Authorization") or "").strip()
            parts = auth_hdr.split(None, 1)
            if len(parts) != 2 or parts[0].lower() != "bearer":
                return None
            presented = parts[1].strip()
            for tok, principal in effective_tokens.items():
                if hmac.compare_digest(presented, tok):
                    return principal
            return None

        def do_HEAD(self) -> None:
            self.do_GET()

        def do_GET(self) -> None:
            path = urlsplit(self.path).path
            if path in ("/api/healthz", "/healthz"):
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "service": "kilnpilot",
                        "real_scada_rows": controller.historian.row_count,
                        "paper_mill_rows": 18398,
                        "substation_15m_rows": controller.substation_15m.get("row_count", 0),
                        "german_cement_plants": controller.german_plants.get("count", 0),
                        "market_source": controller.market_curve["source"],
                        "market_live": controller.market_curve["live"],
                        "weather_live": controller.site_context["weather"]["live"],
                        "efue_cems_live": controller.site_context["efue_cems"]["live_reachable"],
                    },
                )
                return
            if path == "/api/bootstrap":
                self._send_json(200, controller.get_bootstrap())
                return
            if path == "/api/investigation":
                self._send_json(200, controller.get_investigation())
                return
            if path == "/api/evaluation":
                qs = parse_qs(urlsplit(self.path).query)
                force = qs.get("rerun", ["0"])[0] == "1"
                self._send_json(200, run_reliability_evaluation_suite(controller, force=force))
                return
            if path == "/api/live-telemetry":
                qs = parse_qs(urlsplit(self.path).query)
                force = qs.get("force", ["0"])[0] == "1"
                self._send_json(
                    200,
                    get_live_telemetry_snapshot(
                        controller.state.epex_price_eur_mwh,
                        controller.state.grid_carbon_g_kwh,
                        force=force,
                    ),
                )
                return

            rel = path.lstrip("/") or "index.html"
            target = (static_dir / rel).resolve()
            if static_dir.exists():
                if static_dir not in target.parents and target != static_dir:
                    self._send_json(403, {"error": "Forbidden"})
                    return
                if not target.is_file():
                    target = static_dir / "index.html"
                if target.is_file():
                    data = target.read_bytes()
                    if target.name == "index.html":
                        html = data.decode("utf-8")
                        css_file = static_dir / "styles.css"
                        js_file = static_dir / "app.js"
                        if css_file.is_file():
                            css_v = int(css_file.stat().st_mtime)
                            html = html.replace('"/styles.css"', f'"/styles.css?v={css_v}"')
                        if js_file.is_file():
                            js_v = int(js_file.stat().st_mtime)
                            html = html.replace('"/app.js"', f'"/app.js?v={js_v}"')
                        data = html.encode("utf-8")
                    ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
                    if target.suffix == ".js":
                        ctype = "text/javascript; charset=utf-8"
                    elif target.suffix == ".css":
                        ctype = "text/css; charset=utf-8"
                    elif target.suffix == ".html":
                        ctype = "text/html; charset=utf-8"
                    self.send_response(200)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                    self.send_header("Pragma", "no-cache")
                    self.send_header("Expires", "0")
                    self._send_security_headers()
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    if self.command != "HEAD":
                        self.wfile.write(data)
                    return
            self._send_json(404, {"error": "Frontend bundle not built yet"})

        def do_POST(self) -> None:
            path = urlsplit(self.path).path

            retry_after = self._check_rate_limit()
            if retry_after is not None:
                self._send_json(
                    429,
                    {"error": "Rate limit exceeded", "retry_after_s": retry_after},
                    extra_headers={"Retry-After": str(retry_after)},
                )
                return

            if not self._check_csrf_origin():
                self._send_json(403, {"error": "Cross-origin POST rejected (CSRF check)"})
                return

            principal: dict[str, str] | None = None
            if effective_tokens:
                principal = self._authenticate_post()
                if principal is None:
                    self._send_json(
                        401,
                        {"error": "Authentication required (missing or invalid Bearer token)"},
                        extra_headers={"WWW-Authenticate": "Bearer"},
                    )
                    return
                if path in _OPERATOR_ONLY_ROUTES and principal.get("role") != "operator":
                    self._send_json(403, {"error": "Forbidden: operator role required"})
                    return

            try:
                body = self._read_json_body()
                verified_actor = (
                    principal["actor"] if principal is not None else "Demo Visitor (Replay Only)"
                )
                if path == "/api/scenario":
                    scen = body.get("scenario_id", "")
                    if not isinstance(scen, str):
                        raise ValueError("scenario_id must be a string")
                    self._send_json(200, controller.switch_scenario(scen))
                elif path == "/api/seek":
                    row_idx = _parse_int_param(body.get("row_idx"), 0, "row_idx")
                    self._send_json(200, controller.seek_real_row(row_idx))
                elif path == "/api/simulate":
                    acts = body.get("actuators")
                    if acts is None:
                        acts = {}
                    self._send_json(200, controller.preview_what_if(acts))
                elif path == "/api/approve":
                    acts = body.get("actuators")
                    if acts is None:
                        acts = {}
                    ok, res = controller.approve_and_apply_replay(
                        acts,
                        str(body.get("operator_note") or ""),
                        actor=verified_actor,
                    )
                    self._send_json(200 if ok else 409, res)
                elif path == "/api/reject":
                    self._send_json(
                        200,
                        controller.reject_proposal(
                            str(body.get("reason") or ""),
                            actor=verified_actor,
                        ),
                    )
                elif path in ("/api/step", "/api/replay"):
                    mins = _parse_int_param(body.get("minutes"), 15, "minutes")
                    self._send_json(200, controller.step_real_historian(mins))
                elif path == "/api/shift-log":
                    author = (
                        principal["actor"]
                        if principal is not None
                        else _sanitize_text(
                            body.get("author"),
                            default="Leitstand Operator",
                            max_len=60,
                        )
                    )
                    self._send_json(
                        200,
                        controller.add_shift_note(
                            author=author,
                            area=str(body.get("area") or "Pyroprocessing"),
                            note=str(body.get("note") or ""),
                        ),
                    )
                elif path == "/api/ask":
                    q = body.get("question", "")
                    if not isinstance(q, str):
                        raise ValueError("question must be a string")
                    self._send_json(200, controller.ask_copilot(q))
                else:
                    self._send_json(404, {"error": f"Unknown endpoint {path}"})
            except _PayloadTooLargeError:
                self._send_json(413, {"error": "Payload too large"})
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
            except Exception as exc:
                self._send_json(500, {"error": f"Internal error: {type(exc).__name__}: {exc}"})

        def log_message(self, fmt: str, *args: Any) -> None:
            if os.environ.get("KILNPILOT_QUIET") == "1":
                return
            super().log_message(fmt, *args)

    return KilnPilotHandler


def run_server(host: str = "127.0.0.1", port: int = 8098) -> None:
    controller = PlantController()
    if os.environ.get("KILNPILOT_OFFLINE") != "1":
        warm_live_telemetry_async(
            controller.state.epex_price_eur_mwh,
            controller.state.grid_carbon_g_kwh,
        )
    handler_cls = create_http_handler(controller)
    srv = ThreadingHTTPServer((host, port), handler_cls)
    print(
        f"KilnPilot Real-Data Control Room on http://{host}:{port} "
        f"(scada_rows={controller.historian.row_count}, substation_rows={controller.substation_15m.get('row_count')}, "
        f"market={controller.market_curve['source']})",
        flush=True,
    )
    srv.serve_forever()
