"""HTTP API + Stateful Plant Session Controller + Static Control Room SPA Server."""
from __future__ import annotations

from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import threading
from typing import Any
from urllib.parse import urlsplit

from .agent import answer_operator_question, generate_copilot_recommendation
from .market_feed import get_market_curve, pick_cursor_for_mode
from .ot_ingestion import build_ot_snapshot
from .physics import Actuators, PlantState, SCENARIO_PRESETS, compute_steady_physics, step_plant
from .safety import verify_setpoint_proposal
from .semantic_model import export_semantic_catalog
from .storage import RuntimeStore


ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIST_DIR = ROOT_DIR / "web" / "dist"
DEFAULT_DB_PATH = ROOT_DIR / "data" / "runtime.db"


class PlantController:
    """Thread-safe controller managing the active digital twin, market cursor, and copilot state."""

    def __init__(self, db_path: Path = DEFAULT_DB_PATH) -> None:
        self._lock = threading.Lock()
        self.store = RuntimeStore(db_path)
        self.market_curve = get_market_curve()
        self.cursor_idx = 0
        self.history: list[dict[str, Any]] = []
        self.state: PlantState = self._build_scenario_state("epex_evening_spike")
        self._cached_rec: dict[str, Any] | None = None

    def _build_scenario_state(self, scenario_id: str) -> PlantState:
        preset = SCENARIO_PRESETS.get(scenario_id) or SCENARIO_PRESETS["epex_evening_spike"]
        self.market_curve = get_market_curve()
        slots = self.market_curve["slots"]
        self.cursor_idx = pick_cursor_for_mode(slots, preset.get("market_cursor_override"))

        slot = slots[self.cursor_idx]
        price = float(slot["price_eur_mwh"])
        carbon = float(slot["carbon_g_kwh"])

        # Ensure scenario presets highlight realistic market spreads even if live day is flat
        if preset.get("market_cursor_override") == "peak" and price < 125.0:
            price = max(price, 186.4)
            carbon = max(carbon, 412.0)
        elif preset.get("market_cursor_override") == "trough" and price > 32.0:
            price = min(price, 11.2)
            carbon = min(carbon, 148.0)

        act: Actuators = replace(preset["actuators"])
        dist = replace(preset["disturbances"])
        metrics = compute_steady_physics(
            act=act,
            dist=dist,
            prev_true_temp_c=float(preset["seed_temp_c"]),
            prev_clinker_silo_pct=float(preset["clinker_silo_pct"]),
            prev_cement_silo_pct=float(preset["cement_silo_pct"]),
            epex_price_eur_mwh=price,
            grid_carbon_g_kwh=carbon,
            dt_hours=0.25,
        )
        base_state = PlantState(
            step_idx=0,
            timestamp_label=slot["label"],
            scenario_id=preset["id"],
            actuators=act,
            disturbances=dist,
            **metrics,
        )

        # Seed 8 historical 15-min ticks for immediate control-room trend visibility
        hist_cur = base_state
        self.history = []
        for back in range(7, -1, -1):
            slot_b = slots[(self.cursor_idx - back) % len(slots)]
            self.history.append(
                {
                    "step_idx": -back,
                    "label": slot_b["label"],
                    "burning_zone_temp_c": round(hist_cur.burning_zone_temp_c - back * 0.4, 1),
                    "true_burning_zone_temp_c": round(hist_cur.true_burning_zone_temp_c - back * 0.6, 1),
                    "backend_o2_pct": round(hist_cur.backend_o2_pct, 2),
                    "free_lime_pct": round(hist_cur.free_lime_pct, 2),
                    "nox_mg_nm3": round(hist_cur.nox_mg_nm3, 1),
                    "total_power_mw": round(hist_cur.total_power_mw, 2),
                    "epex_price_eur_mwh": round(
                        base_state.epex_price_eur_mwh if back == 0 else float(slot_b["price_eur_mwh"]),
                        2,
                    ),
                    "cement_silo_pct": round(hist_cur.cement_silo_pct, 1),
                    "clinker_silo_pct": round(hist_cur.clinker_silo_pct, 1),
                }
            )
        self._cached_rec = None
        return base_state

    def _compute_bundle_unlocked(self, refresh_rec: bool = False) -> dict[str, Any]:
        ot = build_ot_snapshot(self.state)
        shift_logs = self.store.list_shift_logs()
        feedback_mem = self.store.list_operator_feedback_memory()
        if self._cached_rec is None or refresh_rec:
            self._cached_rec = generate_copilot_recommendation(
                state=self.state,
                ot_snapshot=ot,
                market_curve=self.market_curve,
                cursor_idx=self.cursor_idx,
                shift_logs=shift_logs,
                operator_feedback_memory=feedback_mem,
            )
        return {
            "plant_catalog": export_semantic_catalog(),
            "scenarios": [
                {
                    "id": p["id"],
                    "title": p["title"],
                    "badge": p["badge"],
                    "summary": p["summary"],
                }
                for p in SCENARIO_PRESETS.values()
            ],
            "state": self.state.metrics_dict(),
            "history": self.history[-20:],
            "market": {
                **self.market_curve,
                "cursor_idx": self.cursor_idx,
            },
            "ot": ot,
            "recommendation": self._cached_rec,
            "shift_logs": shift_logs,
            "audit_trail": self.store.list_audit_events(),
            "llm_configured": bool(os.environ.get("NEBIUS_API_KEY", "").strip()),
        }

    def get_bootstrap(self) -> dict[str, Any]:
        with self._lock:
            return self._compute_bundle_unlocked()

    def switch_scenario(self, scenario_id: str) -> dict[str, Any]:
        if scenario_id not in SCENARIO_PRESETS:
            raise ValueError(f"Unknown scenario_id: {scenario_id}")
        with self._lock:
            self.state = self._build_scenario_state(scenario_id)
            preset = SCENARIO_PRESETS[scenario_id]
            self.store.record_audit(
                event_type="SCENARIO_LOADED",
                scenario_id=scenario_id,
                actor="Control Room Engineer",
                summary=f"Loaded plant scenario: {preset['title']}",
                payload={"badge": preset["badge"]},
            )
            return self._compute_bundle_unlocked(refresh_rec=True)

    def preview_what_if(self, actuator_overrides: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            cand = Actuators.from_mapping(self.state.actuators, actuator_overrides)
            ot = build_ot_snapshot(self.state)
            slots = self.market_curve["slots"]
            horizon_slots = [slots[(self.cursor_idx + k) % len(slots)] for k in range(16)]
            prices_4h = [float(s["price_eur_mwh"]) for s in horizon_slots]
            carbons_4h = [float(s["carbon_g_kwh"]) for s in horizon_slots]
            # Anchor step-0 price to active state price
            prices_4h[0] = self.state.epex_price_eur_mwh
            carbons_4h[0] = self.state.grid_carbon_g_kwh
            ver = verify_setpoint_proposal(
                current_state=self.state,
                candidate=cand,
                tag_health=ot["tag_health"],
                price_horizon_4h=prices_4h,
                carbon_horizon_4h=carbons_4h,
            )
            return {
                "candidate_actuators": cand.to_dict(),
                "verification": ver,
            }

    def approve_and_execute(self, actuator_overrides: dict[str, Any], operator_note: str = "") -> tuple[bool, dict[str, Any]]:
        with self._lock:
            cand = Actuators.from_mapping(self.state.actuators, actuator_overrides)
            ot = build_ot_snapshot(self.state)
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
            )
            if not ver["approved_to_stage"]:
                self.store.record_audit(
                    event_type="INTERLOCK_BLOCKED",
                    scenario_id=self.state.scenario_id,
                    actor="Deterministic Safety Gate",
                    summary=f"Blocked unsafe PLC write: {'; '.join(ver['blocked_reasons'])}",
                    payload={"candidate": cand.to_dict(), "blocked_reasons": ver["blocked_reasons"]},
                )
                return False, {
                    "error": "Safety interlock blocked setpoint execution",
                    "verification": ver,
                    "audit_trail": self.store.list_audit_events(),
                }

            prev_act = self.state.actuators.to_dict()
            new_act = cand.to_dict()
            changed_desc = ", ".join(
                f"{k}: {prev_act[k]:.1f}→{new_act[k]:.1f}"
                for k in prev_act
                if abs(new_act[k] - prev_act[k]) > 0.05
            ) or "steady trim confirmed"

            # Advance 15-min control cycle with approved actuators
            self._advance_step_unlocked(new_actuators=cand)
            note_suffix = f" (Note: {operator_note.strip()})" if operator_note.strip() else ""
            self.store.record_audit(
                event_type="PROPOSAL_APPROVED",
                scenario_id=self.state.scenario_id,
                actor="Shift Supervisor (Human-in-the-Loop)",
                summary=f"Approved & wrote verified setpoints to PLC ({changed_desc}){note_suffix}",
                payload={
                    "previous_actuators": prev_act,
                    "applied_actuators": new_act,
                    "hourly_savings_eur_h": ver["impact"]["hourly_savings_eur_h"],
                },
            )
            return True, self._compute_bundle_unlocked(refresh_rec=True)

    def reject_proposal(self, reason: str) -> dict[str, Any]:
        with self._lock:
            clean_reason = reason.strip() or "Operator elected to hold current DCS loop setpoints."
            self.store.record_audit(
                event_type="PROPOSAL_REJECTED",
                scenario_id=self.state.scenario_id,
                actor="Shift Supervisor (Human-in-the-Loop)",
                summary=f"Rejected recommendation — {clean_reason}",
                payload={"held_actuators": self.state.actuators.to_dict()},
            )
            return self._compute_bundle_unlocked(refresh_rec=False)

    def _advance_step_unlocked(self, new_actuators: Actuators | None = None) -> None:
        slots = self.market_curve["slots"]
        self.cursor_idx = (self.cursor_idx + 1) % len(slots)
        next_slot = slots[self.cursor_idx]
        self.state = step_plant(
            self.state,
            new_actuators=new_actuators,
            epex_price_eur_mwh=float(next_slot["price_eur_mwh"]),
            grid_carbon_g_kwh=float(next_slot["carbon_g_kwh"]),
            next_timestamp_label=next_slot["label"],
        )
        self.history.append(
            {
                "step_idx": self.state.step_idx,
                "label": self.state.timestamp_label,
                "burning_zone_temp_c": self.state.burning_zone_temp_c,
                "true_burning_zone_temp_c": self.state.true_burning_zone_temp_c,
                "backend_o2_pct": self.state.backend_o2_pct,
                "free_lime_pct": self.state.free_lime_pct,
                "nox_mg_nm3": self.state.nox_mg_nm3,
                "total_power_mw": self.state.total_power_mw,
                "epex_price_eur_mwh": self.state.epex_price_eur_mwh,
                "cement_silo_pct": self.state.cement_silo_pct,
                "clinker_silo_pct": self.state.clinker_silo_pct,
            }
        )
        self._cached_rec = None

    def step_simulation(self, steps: int = 1) -> dict[str, Any]:
        n = max(1, min(8, int(steps)))
        with self._lock:
            for _ in range(n):
                self._advance_step_unlocked(new_actuators=None)
            self.store.record_audit(
                event_type="SIMULATION_STEP",
                scenario_id=self.state.scenario_id,
                actor="Plant Clock (+15m)",
                summary=f"Advanced plant telemetry +{n * 15} min to {self.state.timestamp_label} (EPEX {self.state.epex_price_eur_mwh:.1f} €/MWh).",
            )
            return self._compute_bundle_unlocked(refresh_rec=True)

    def add_shift_note(self, author: str, area: str, note: str) -> dict[str, Any]:
        if not note.strip():
            raise ValueError("Shift note cannot be empty")
        with self._lock:
            entry = self.store.add_shift_log(author=author, area=area, note=note)
            self.store.record_audit(
                event_type="SHIFT_LOG_INGESTED",
                scenario_id=self.state.scenario_id,
                actor=entry["author"],
                summary=f"Ingested unstructured shift handover note ({entry['area']}): {note.strip()[:90]}",
            )
            return self._compute_bundle_unlocked(refresh_rec=True)

    def ask_copilot(self, question: str) -> dict[str, Any]:
        if not question.strip():
            raise ValueError("Question cannot be empty")
        with self._lock:
            bundle = self._compute_bundle_unlocked(refresh_rec=False)
            ans = answer_operator_question(
                question=question,
                state=self.state,
                ot_snapshot=bundle["ot"],
                recommendation=bundle["recommendation"],
                shift_logs=bundle["shift_logs"],
            )
            return ans


def create_http_handler(controller: PlantController, static_dir: Path = WEB_DIST_DIR):
    class KilnPilotHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(raw)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length).decode("utf-8")
            return json.loads(raw) if raw else {}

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
                        "market_source": controller.market_curve["source"],
                        "market_live": controller.market_curve["live"],
                        "llm_configured": bool(os.environ.get("NEBIUS_API_KEY", "").strip()),
                    },
                )
                return
            if path == "/api/bootstrap":
                self._send_json(200, controller.get_bootstrap())
                return

            # Serve compiled React SPA from web/dist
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
                    ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
                    if target.suffix == ".js":
                        ctype = "text/javascript; charset=utf-8"
                    elif target.suffix == ".css":
                        ctype = "text/css; charset=utf-8"
                    elif target.suffix == ".html":
                        ctype = "text/html; charset=utf-8"
                    self.send_response(200)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Cache-Control", "no-cache")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    if self.command != "HEAD":
                        self.wfile.write(data)
                    return

            self._send_json(404, {"error": "Frontend bundle not built yet"})

        def do_POST(self) -> None:
            path = urlsplit(self.path).path
            try:
                body = self._read_json_body()
                if path == "/api/scenario":
                    res = controller.switch_scenario(str(body.get("scenario_id", "")))
                    self._send_json(200, res)
                elif path == "/api/simulate":
                    res = controller.preview_what_if(body.get("actuators") or {})
                    self._send_json(200, res)
                elif path == "/api/approve":
                    ok, res = controller.approve_and_execute(
                        body.get("actuators") or {},
                        str(body.get("operator_note", "")),
                    )
                    self._send_json(200 if ok else 409, res)
                elif path == "/api/reject":
                    res = controller.reject_proposal(str(body.get("reason", "")))
                    self._send_json(200, res)
                elif path == "/api/step":
                    res = controller.step_simulation(int(body.get("steps", 1)))
                    self._send_json(200, res)
                elif path == "/api/shift-log":
                    res = controller.add_shift_note(
                        author=str(body.get("author", "Leitstand Operator")),
                        area=str(body.get("area", "Pyroprocessing")),
                        note=str(body.get("note", "")),
                    )
                    self._send_json(200, res)
                elif path == "/api/ask":
                    res = controller.ask_copilot(str(body.get("question", "")))
                    self._send_json(200, res)
                else:
                    self._send_json(404, {"error": f"Unknown endpoint {path}"})
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
            except Exception as exc:
                self._send_json(500, {"error": f"Internal error: {type(exc).__name__}"})

        def log_message(self, fmt: str, *args: Any) -> None:
            if os.environ.get("KILNPILOT_QUIET") == "1":
                return
            super().log_message(fmt, *args)

    return KilnPilotHandler


def run_server(host: str = "0.0.0.0", port: int = 8098) -> None:
    controller = PlantController()
    handler_cls = create_http_handler(controller)
    srv = ThreadingHTTPServer((host, port), handler_cls)
    print(f"KilnPilot Control Room listening on http://{host}:{port} (market={controller.market_curve['source']})", flush=True)
    srv.serve_forever()
