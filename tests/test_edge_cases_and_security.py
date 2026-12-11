"""Comprehensive test suite covering ML evaluation honesty, BM25 SOP retrieval,
lexicographic optimization, guardrail boundaries, API outages, concurrency, and HTTP security."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request

from kilnpilot import agent, market_feed, real_data
from kilnpilot.physics import Actuators
from kilnpilot.real_data import compute_unfloored_metrics, get_historian
from kilnpilot.safety import verify_setpoint_proposal
from kilnpilot.server import PlantController, create_http_handler


def _http_call(
    url: str,
    *,
    method: str = "GET",
    body: bytes | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], dict]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, hdrs, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        hdrs = {k.lower(): v for k, v in exc.headers.items()}
        return exc.code, hdrs, json.loads(exc.read().decode("utf-8"))


class EdgeCasesAndSecurityTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "edge_sec.db"
        self.ctrl = PlantController(db_path=self.db_path)

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    # 1. ML evaluation honesty & purged rolling-origin validation
    def test_unfloored_r2_allows_negative_scores_and_rolling_cv_beats_baselines(self) -> None:
        mae, rmse, r2, pi80, pi90 = compute_unfloored_metrics([1.0, 2.0, 3.0], [10.0, 10.0, 10.0])
        self.assertLess(r2, 0.0)
        self.assertGreater(mae, 0.0)
        self.assertGreaterEqual(pi90, pi80)

        hist = get_historian()
        self.assertEqual(hist.clean_eligible_rows, 49562)
        self.assertEqual(hist.sampled_model_rows, 12380)

        m = hist.model_metrics
        self.assertIn("fcao_arx60", m)
        self.assertEqual(m["fcao_arx60"]["cv_folds"], 4)
        self.assertEqual(m["fcao_arx60"]["purge_gap_min"], 240)
        # 60m next-titration model genuinely beats persistence on both MAE and R2
        self.assertLess(m["fcao_arx60"]["test_mae"], m["fcao_arx60"]["persistence_mae"])
        self.assertGreater(m["fcao_arx60"]["test_r2"], m["fcao_arx60"]["persistence_r2"])
        # Inlet beats persistence on MAE; draft beats persistence on both MAE and R2
        self.assertLess(m["inlet_arx15"]["test_mae"], m["inlet_arx15"]["persistence_mae"])
        self.assertLess(m["draft_arx15"]["test_mae"], m["draft_arx15"]["persistence_mae"])
        self.assertGreater(m["draft_arx15"]["test_r2"], m["draft_arx15"]["persistence_r2"])
        # Soft sensors report negative mean-baseline R2 without flooring and positive Ridge R2
        for key in ("soft_secondary_air_c", "soft_unit_power_kwh_t", "soft_std_coal_kgce_t"):
            self.assertLess(m[key]["mean_baseline_r2"], 0.0)
            self.assertGreater(m[key]["test_r2"], 0.0)
            self.assertLess(m[key]["test_mae"], m[key]["mean_baseline_mae"])

    # 2. BM25 retrieval, read-only tool guard, structured output schema & LLM outage fallback
    def test_bm25_sop_retrieval_insufficient_evidence_and_read_only_tools(self) -> None:
        good = agent.retrieve_sops_bm25("frozen thermocouple secondary air TI401 sigma zero lockout")
        self.assertFalse(good["insufficient_evidence"])
        self.assertEqual(good["results"][0]["sop_id"], "SOP-INST-03")
        self.assertTrue(good["results"][0]["section_id"])
        self.assertGreater(good["results"][0]["confidence"], 0.3)

        bad = agent.retrieve_sops_bm25("quantum blockchain orbital espresso recipes")
        self.assertTrue(bad["insufficient_evidence"])
        self.assertEqual(bad["results"], [])

        # Out-of-scope Q&A returns explicit insufficient_evidence without fabricating
        self.ctrl.switch_scenario("real_frozen_sensor_2905")
        qa = self.ctrl.ask_copilot("quantum blockchain espresso recipe")
        self.assertTrue(qa["insufficient_evidence"])
        self.assertTrue(qa["structured_answer"]["insufficient_evidence"])

        # Attempting any non-read-only tool must raise PermissionError
        with self.assertRaises(PermissionError):
            agent.execute_read_only_tool(
                "write_setpoint",
                {},
                state=self.ctrl.state,
                ot_snapshot={"packets": [], "summary": {}, "tag_health": {}},
                historian=self.ctrl.historian,
                shift_logs=[],
                market_curve={"slots": []},
                cursor_idx=0,
            )

        # Structured schema validation catches bad fields
        with self.assertRaises(ValueError):
            agent.validate_structured_analysis({"diagnosis": "ok"})

    def test_llm_timeout_and_malformed_json_fallback_gracefully(self) -> None:
        with patch.dict(os.environ, {"OPENAI_API_KEY": "sk-test-fake"}, clear=False):
            agent._LLM_BREAKER["open_until"] = 0.0
            with patch("urllib.request.urlopen", side_effect=TimeoutError("simulated timeout")):
                b = self.ctrl.switch_scenario("real_fcao_excursion_43894")
                rec = b["recommendation"]
                self.assertFalse(rec["llm_live_active"])
                validated = agent.validate_structured_analysis(rec["structured_analysis"])
                self.assertTrue(validated["diagnosis"])

            agent._LLM_BREAKER["open_until"] = 0.0
            bad_msg = ({"choices": [{"message": {"content": "not valid json {{"}}]}, "fake-model", None)
            with patch.object(agent, "_post_chat_completion", return_value=bad_msg):
                b2 = self.ctrl.switch_scenario("real_fcao_excursion_43894")
                self.assertFalse(b2["recommendation"]["llm_live_active"])
                agent.validate_structured_analysis(b2["recommendation"]["structured_analysis"])

    # 3. Lexicographic optimization invariants
    def test_lexicographic_optimization_tiers(self) -> None:
        b = self.ctrl.switch_scenario("real_frozen_sensor_2905")
        tradeoffs = b["recommendation"]["candidate_tradeoffs"]
        self.assertGreaterEqual(len(tradeoffs), 2)
        selected = [t for t in tradeoffs if t["selected"]]
        self.assertEqual(len(selected), 1)
        self.assertEqual(selected[0]["strategy_id"], "hold_current_replay")
        self.assertTrue(any(not t["tier1_feasible"] for t in tradeoffs))

        # Synthetic rank check: Tier 1 blocks infeasible even if cheaper; Tier 4 prefers smallest move on tie
        b4 = self.ctrl.switch_scenario("real_peak_benchmark_13216")
        st = b4["state"]
        act = Actuators(**st["actuators"])
        ver_pass = {"approved_to_stage": True, "impact": {"hourly_savings_eur_h": 0.0, "delta_net_cost_eur_h": 0.0, "delta_grid_co2_kg_h": 0.0, "projected_1h": {"free_lime_pct": 1.25, "kiln_hood_draft_pa": -300.0}}}
        ver_blocked = {"approved_to_stage": False, "impact": {"hourly_savings_eur_h": 500.0, "delta_net_cost_eur_h": -500.0, "delta_grid_co2_kg_h": -50.0, "projected_1h": {"free_lime_pct": 1.20, "kiln_hood_draft_pa": -300.0}}}
        k_pass_zero = agent._lexicographic_rank_key(self.ctrl.state, act, ver_pass)
        k_pass_moved = agent._lexicographic_rank_key(
            self.ctrl.state, Actuators.from_mapping(act, {"tail_fan_amps": act.tail_fan_amps - 2.0}), ver_pass
        )
        k_blocked = agent._lexicographic_rank_key(self.ctrl.state, act, ver_blocked)
        self.assertLess(k_pass_zero, k_pass_moved)
        self.assertLess(k_pass_moved, k_blocked)

    # 4. Boundary checks for all 7 software guardrails
    def test_all_seven_guardrail_boundaries_and_missing_tag_health(self) -> None:
        b = self.ctrl.switch_scenario("real_peak_benchmark_13216")
        st = self.ctrl.state
        hist = self.ctrl.historian
        prices = [st.epex_price_eur_mwh] * 16
        carbons = [st.grid_carbon_g_kwh] * 16

        # Baseline steady passes with ALL_GUARDRAILS_PASSED and includes non-SIL disclaimer
        ok_ver = verify_setpoint_proposal(st, st.actuators, b["ot"]["tag_health"], prices, carbons, historian=hist)
        self.assertEqual(ok_ver["overall_status"], "ALL_GUARDRAILS_PASSED")
        self.assertIn("not a certified", ok_ver["guardrail_disclaimer"].lower())

        def blocked_ids(cand: Actuators, *, extra_health: dict | None = None, custom_state=None) -> set[str]:
            th = extra_health if extra_health is not None else b["ot"]["tag_health"]
            v = verify_setpoint_proposal(custom_state or st, cand, th, prices, carbons, historian=hist)
            return {r["rule_id"] for r in v["rules"] if r["status"] == "BLOCKED"}

        # IL-01: below hard_min raw feed (< 310)
        self.assertIn("IL-01-BOUNDS", blocked_ids(Actuators.from_mapping(st.actuators, {"kiln_feed_tph": 309.0})))
        # IL-02: exceeds 15-min ramp cap (> +16 t/h feed)
        self.assertIn("IL-02-RAMP", blocked_ids(Actuators.from_mapping(st.actuators, {"kiln_feed_tph": st.actuators.kiln_feed_tph - 18.0})))
        # IL-03: frozen continuous tag blocks thermal changes
        th_frozen = {k: dict(v) for k, v in b["ot"]["tag_health"].items()}
        th_frozen["secondary_air_temp_c"]["status"] = "FROZEN"
        self.assertIn("IL-03-OT-HEALTH", blocked_ids(Actuators.from_mapping(st.actuators, {"calciner_coal_tph": st.actuators.calciner_coal_tph + 0.5}), extra_health=th_frozen))
        # IL-04: draft collapse -> positive blowback risk
        st_low_draft = replace(st, kiln_hood_draft_pa=-95.0)
        self.assertIn("IL-04-DRAFT", blocked_ids(Actuators.from_mapping(st.actuators, {"tail_fan_amps": st.actuators.tail_fan_amps - 4.0}), custom_state=st_low_draft))
        # IL-05: kiln inlet temp exceeding 1125 C
        st_hot = replace(st, kiln_inlet_temp_c=1122.0)
        self.assertIn("IL-05-BIMSCHV", blocked_ids(Actuators.from_mapping(st.actuators, {"calciner_coal_tph": st.actuators.calciner_coal_tph + 1.2}), custom_state=st_hot))
        # IL-06: free lime > 1.85 wt% 1h projected
        st_high_fcao = replace(st, free_lime_pct=2.25)
        self.assertIn("IL-06-EN197-FCAO", blocked_ids(Actuators.from_mapping(st.actuators, {"calciner_coal_tph": st.actuators.calciner_coal_tph - 0.8}), custom_state=st_high_fcao))
        # IL-07: coal/meal stoichiometry < 3.1%
        self.assertIn("IL-07-STOICH", blocked_ids(Actuators.from_mapping(st.actuators, {"calciner_coal_tph": 12.2})))

    # 5. API outage fallback state reflected in provenance
    def test_market_and_weather_outage_falls_back_cleanly(self) -> None:
        with patch.dict(os.environ, {"KILNPILOT_OFFLINE_MARKET": "1"}, clear=False):
            market_feed._CACHE["ts"] = 0.0
            real_data._LIVE_SITE_CACHE["ts"] = 0.0
            with patch("urllib.request.urlopen", side_effect=urllib.error.URLError("offline test")):
                ctrl = PlantController(db_path=Path(self.tmpdir.name) / "outage.db")
                b = ctrl.get_bootstrap()
                by_id = {s["id"]: s for s in b["data_lineage"]["sources"]}
                self.assertEqual(by_id["epex_de_lu_market"]["status_category"], "Fallback")
                self.assertTrue(by_id["epex_de_lu_market"]["fallback_active"])
                self.assertEqual(by_id["open_meteo_weather"]["status_category"], "Fallback")
                self.assertTrue(by_id["open_meteo_weather"]["fallback_active"])

    # 6. HTTP Security: input validation, 413, 429, 403 CSRF, 401/403 RBAC, server actor, concurrency
    def test_http_security_validation_rbac_rate_limit_csrf_and_concurrency(self) -> None:
        tokens = {
            "op-secret": {"actor": "M. Weber", "role": "operator"},
            "view-secret": {"actor": "J. Guest", "role": "viewer"},
        }
        handler_cls = create_http_handler(
            self.ctrl,
            rate_limit_rpm=8,
            auth_tokens=tokens,
        )
        srv = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{port}"
            op_hdr = {"Content-Type": "application/json", "Authorization": "Bearer op-secret"}
            view_hdr = {"Content-Type": "application/json", "Authorization": "Bearer view-secret"}

            # Security headers on GET
            st, hdrs, _ = _http_call(f"{base}/api/healthz")
            self.assertEqual(st, 200)
            self.assertEqual(hdrs.get("x-content-type-options"), "nosniff")
            self.assertEqual(hdrs.get("x-frame-options"), "DENY")
            self.assertEqual(hdrs.get("referrer-policy"), "same-origin")

            # 401 when missing or wrong Bearer token
            st, _, _ = _http_call(f"{base}/api/ask", method="POST", body=b'{"question":"hi"}', headers={"Content-Type": "application/json"})
            self.assertEqual(st, 401)

            # 403 when viewer calls operator-only /api/approve
            st, _, _ = _http_call(f"{base}/api/approve", method="POST", body=b"{}", headers=view_hdr)
            self.assertEqual(st, 403)

            # 403 CSRF when cross-origin Origin header differs from Host
            st, _, _ = _http_call(
                f"{base}/api/ask",
                method="POST",
                body=b'{"question":"status"}',
                headers={**op_hdr, "Origin": "https://evil.example"},
            )
            self.assertEqual(st, 403)

            # 413 when payload exceeds 16 KB
            huge = json.dumps({"note": "A" * 17000}).encode("utf-8")
            st, _, _ = _http_call(f"{base}/api/shift-log", method="POST", body=huge, headers=op_hdr)
            self.assertEqual(st, 413)

            # 400 on NaN / Inf / invalid numeric actuator override
            st, _, _ = _http_call(
                f"{base}/api/simulate",
                method="POST",
                body=b'{"actuators":{"kiln_feed_tph": NaN}}',
                headers=op_hdr,
            )
            self.assertEqual(st, 400)

            # Operator approve succeeds & server binds verified principal (ignoring spoofed actor)
            st, _, res = _http_call(
                f"{base}/api/approve",
                method="POST",
                body=b'{"actuators":{},"actor":"attacker","operator_note":"verified"}',
                headers=op_hdr,
            )
            self.assertEqual(st, 200)
            self.assertEqual(res["audit_trail"][0]["actor"], "M. Weber")

            # Shift log ignores spoofed author field when Bearer auth is active
            st, _, res2 = _http_call(
                f"{base}/api/shift-log",
                method="POST",
                body=b'{"author":"Fake Person","area":"Pyroprocessing","note":"Checked TI401 terminal."}',
                headers=op_hdr,
            )
            self.assertEqual(st, 200)
            self.assertEqual(res2["shift_logs"][0]["author"], "M. Weber")

            # Rate limit returns 429 once 8 valid POSTs in window are exceeded
            codes = []
            for _ in range(8):
                c, h, _ = _http_call(f"{base}/api/ask", method="POST", body=b'{"question":"draft"}', headers=op_hdr)
                codes.append(c)
            self.assertIn(429, codes)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_concurrent_operator_requests_do_not_error(self) -> None:
        handler_cls = create_http_handler(self.ctrl, rate_limit_rpm=0)
        srv = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            url = f"http://127.0.0.1:{port}/api/simulate"
            hdrs = {"Content-Type": "application/json"}

            def _hit(delta: float) -> int:
                st, _, _ = _http_call(
                    url,
                    method="POST",
                    body=json.dumps({"actuators": {"tail_fan_amps": 85.0 + delta}}).encode("utf-8"),
                    headers=hdrs,
                )
                return st

            with ThreadPoolExecutor(max_workers=6) as pool:
                statuses = list(pool.map(_hit, [0.1 * i for i in range(12)]))
            self.assertTrue(all(s == 200 for s in statuses), f"Unexpected statuses: {statuses}")
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
