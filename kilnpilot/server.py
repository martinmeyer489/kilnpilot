"""HTTP API + Real-Data Historian Replay Controller + Static Control Room SPA Server."""
from __future__ import annotations

from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import threading
from typing import Any
from urllib.parse import parse_qs, urlsplit

from .agent import answer_operator_question, generate_copilot_recommendation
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
        self.state: PlantState = self._load_episode_state("real_fcao_excursion_43894")
        self._cached_rec: dict[str, Any] | None = None

    def _load_episode_state(self, scenario_id: str) -> PlantState:
        ep = REAL_SCENARIO_EPISODES.get(scenario_id) or REAL_SCENARIO_EPISODES["real_fcao_excursion_43894"]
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
        return {
            "plant_catalog": export_semantic_catalog(),
            "real_data_provenance": {
                "kiln_scada_rows": self.historian.row_count,
                "kiln_clean_train_rows": self.historian.clean_active_rows,
                "kiln_time_range": f"{self.historian.timestamps[0]} → {self.historian.timestamps[-1]}",
                "model_validation": self.historian.model_metrics,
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
        with self._lock:
            clamped = max(0, min(self.historian.row_count - 1, int(row_idx)))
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
        with self._lock:
            cand = Actuators.from_mapping(self.state.actuators, actuator_overrides)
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

    def approve_and_execute(self, actuator_overrides: dict[str, Any], operator_note: str = "") -> tuple[bool, dict[str, Any]]:
        with self._lock:
            cand = Actuators.from_mapping(self.state.actuators, actuator_overrides)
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
                    summary=f"Blocked unsafe DCS write @ Row #{self.state.scada_row_idx}: {'; '.join(ver['blocked_reasons'])}",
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
                f"{k}: {prev_act[k]:.2f}→{new_act[k]:.2f}"
                for k in prev_act
                if abs(new_act[k] - prev_act[k]) > 0.05
            ) or "steady setpoints confirmed"

            # Apply empirical 15-min ARX response on top of current state and advance market slot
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

            note_suffix = f" ({operator_note.strip()})" if operator_note.strip() else ""
            self.store.record_audit(
                event_type="PROPOSAL_APPROVED",
                scenario_id=self.state.scenario_id,
                actor="Shift Supervisor (Human-in-the-Loop)",
                summary=f"Approved verified setpoints ({changed_desc}){note_suffix}",
                payload={"previous": prev_act, "applied": new_act, "proj_1h": proj_1h},
            )
            return True, self._compute_bundle_unlocked(refresh_rec=True)

    def reject_proposal(self, reason: str) -> dict[str, Any]:
        with self._lock:
            clean_reason = reason.strip() or "Operator elected to continue monitoring real DCS trajectory."
            self.store.record_audit(
                event_type="PROPOSAL_REJECTED",
                scenario_id=self.state.scenario_id,
                actor="Shift Supervisor (Human-in-the-Loop)",
                summary=f"Rejected recommendation @ Row #{self.state.scada_row_idx} — {clean_reason}",
                payload={"scada_row_idx": self.state.scada_row_idx},
            )
            return self._compute_bundle_unlocked(refresh_rec=False)

    def step_real_historian(self, minutes: int = 15) -> dict[str, Any]:
        """Replay actual recorded consecutive minutes from the 80,882-row SCADA CSV archive."""
        delta_m = max(1, min(240, int(minutes)))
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
        if not note.strip():
            raise ValueError("Shift note cannot be empty")
        with self._lock:
            entry = self.store.add_shift_log(author=author, area=area, note=note)
            self.store.record_audit(
                event_type="SHIFT_LOG_INGESTED",
                scenario_id=self.state.scenario_id,
                actor=entry["author"],
                summary=f"Ingested shift handover note ({entry['area']}): {note.strip()[:90]}",
            )
            return self._compute_bundle_unlocked(refresh_rec=True)

    def ask_copilot(self, question: str) -> dict[str, Any]:
        if not question.strip():
            raise ValueError("Question cannot be empty")
        with self._lock:
            bundle = self._compute_bundle_unlocked(refresh_rec=False)
            return answer_operator_question(
                question=question,
                state=self.state,
                ot_snapshot=bundle["ot"],
                recommendation=bundle["recommendation"],
                site_context=self.site_context,
            )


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
                    self._send_json(200, controller.switch_scenario(str(body.get("scenario_id", ""))))
                elif path == "/api/seek":
                    self._send_json(200, controller.seek_real_row(int(body.get("row_idx", 0))))
                elif path == "/api/simulate":
                    self._send_json(200, controller.preview_what_if(body.get("actuators") or {}))
                elif path == "/api/approve":
                    ok, res = controller.approve_and_execute(
                        body.get("actuators") or {},
                        str(body.get("operator_note", "")),
                    )
                    self._send_json(200 if ok else 409, res)
                elif path == "/api/reject":
                    self._send_json(200, controller.reject_proposal(str(body.get("reason", ""))))
                elif path in ("/api/step", "/api/replay"):
                    self._send_json(200, controller.step_real_historian(int(body.get("minutes", 15))))
                elif path == "/api/shift-log":
                    self._send_json(
                        200,
                        controller.add_shift_note(
                            author=str(body.get("author", "Leitstand Operator")),
                            area=str(body.get("area", "Pyroprocessing")),
                            note=str(body.get("note", "")),
                        ),
                    )
                elif path == "/api/ask":
                    self._send_json(200, controller.ask_copilot(str(body.get("question", ""))))
                else:
                    self._send_json(404, {"error": f"Unknown endpoint {path}"})
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
            except Exception as exc:
                self._send_json(500, {"error": f"Internal error: {type(exc).__name__}: {exc}"})

        def log_message(self, fmt: str, *args: Any) -> None:
            if os.environ.get("KILNPILOT_QUIET") == "1":
                return
            super().log_message(fmt, *args)

    return KilnPilotHandler


def run_server(host: str = "0.0.0.0", port: int = 8098) -> None:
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
