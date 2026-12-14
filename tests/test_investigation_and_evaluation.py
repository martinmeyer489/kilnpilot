"""Unit and integration tests for thermal energy investigation, Hist-GBDT baseline, and 5-case evaluation."""
from __future__ import annotations

import json
import math
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.request import urlopen

from kilnpilot.energy_investigation import (
    COAL_CO2_T_PER_GJ,
    PULV_COAL_LHV_GJ_T,
    THERMAL_FUEL_EUR_PER_GJ,
    diagnose_incident,
)
from kilnpilot.evaluation_suite import run_reliability_evaluation_suite
from kilnpilot.ot_ingestion import build_ot_snapshot
from kilnpilot.physics import build_state_from_real_row
from kilnpilot.real_data import KGCE_TO_GJ, get_historian
from kilnpilot.server import PlantController, create_http_handler


class InvestigationAndEvaluationTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_inv.db"
        self.ctrl = PlantController(db_path=self.db_path)

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_hist_gbdt_thermal_baseline_and_cv_comparison(self) -> None:
        hist = get_historian()
        val = hist.model_evaluation["thermal_energy_gbdt"]
        self.assertGreater(val["eligible_rows"], 50000)
        self.assertGreater(val["sampled_rows"], 5000)
        self.assertGreater(val["test_samples"], 2000)
        self.assertEqual(val["cv_folds"], 4)
        # Fuel tags MUST be excluded so excess fuel consumption shows up as positive residual.
        for fuel_col in val["excluded_fuel_columns"]:
            self.assertNotIn(fuel_col, val["input_features"])
        # Hist-GBDT should improve MAE and RMSE over Train-Mean without R2 flooring.
        models = val["models"]
        self.assertLess(models["Hist-GBDT"]["mae_gj_t"], models["Train-Mean"]["mae_gj_t"])
        self.assertLess(models["Hist-GBDT"]["rmse_gj_t"], models["Train-Mean"]["rmse_gj_t"])
        self.assertLess(models["Hist-GBDT"]["r2"], 0.0)  # unfloored honest negative R2

        row_56850 = hist.get_row(56850)
        pred = hist.predict_expected_thermal_gj_t(row_56850)
        self.assertGreater(pred["expected_gj_t"], 2.5)
        self.assertLess(pred["expected_gj_t"], 3.8)
        self.assertGreater(pred["pi80_halfwidth_gj_t"], 0.1)

    def test_default_energy_drift_investigation_payload_and_math(self) -> None:
        boot = self.ctrl.get_bootstrap()
        self.assertEqual(boot["state"]["scenario_id"], "real_energy_drift_56850")
        inv = boot["investigation"]
        self.assertEqual(inv["scenario_id"], "real_energy_drift_56850")
        self.assertEqual(inv["category"], "thermal_energy_excess")
        self.assertEqual(inv["severity"], "high")

        kpis = inv["overview"]["kpis"]
        self.assertEqual(kpis["actual_gj_t"]["origin"], "calculated")
        self.assertEqual(kpis["expected_gj_t"]["origin"], "calculated")
        self.assertEqual(kpis["clinker_output_tph"]["origin"], "calculated")
        # Row 56,850 has elevated thermal energy (+>0.25 GJ/t) while clinker output stayed essentially flat
        self.assertGreater(kpis["energy_deviation_gj_t"]["value"], 0.25)
        self.assertLess(abs(kpis["clinker_output_tph"]["delta_pct"]), 3.0)

        detect = inv["detect"]
        self.assertTrue(detect["anomaly_detected"])
        self.assertEqual(len(detect["series_6h"]), 73)
        self.assertGreaterEqual(len(detect["sensor_shifts"]), 8)
        self.assertTrue(all(s["origin"] == "measured" for s in detect["sensor_shifts"]))

        diagnose = inv["diagnose"]
        self.assertFalse(diagnose["unknown_anomaly"])
        self.assertGreater(len(diagnose["root_causes"]), 0)
        self.assertGreater(len(diagnose["missing_data_and_uncertainties"]), 0)

        impact = inv["impact"]
        assump = impact["assumptions"]
        self.assertAlmostEqual(assump["kgce_to_gj"], KGCE_TO_GJ, places=6)
        self.assertAlmostEqual(assump["pulv_coal_lhv_gj_t"], PULV_COAL_LHV_GJ_T, places=2)

        before = impact["before_after"]["before"]
        after = impact["before_after"]["after_simulated"]
        savings = impact["simulated_savings"]
        self.assertEqual(before["origin"], "calculated")
        self.assertEqual(after["origin"], "simulated")
        self.assertEqual(savings["origin"], "simulated")
        # Deterministic fuel/CO2 identity check
        expected_fuel_eur = (
            before["thermal_gj_t"] * kpis["clinker_output_tph"]["value"] * THERMAL_FUEL_EUR_PER_GJ
        )
        self.assertAlmostEqual(before["fuel_cost_eur_h"], expected_fuel_eur, delta=1.5)
        expected_grid_co2 = (
            before["net_power_mw"] * (boot["state"]["grid_carbon_g_kwh"] / 1000.0)
        )
        self.assertAlmostEqual(
            before["co2_t_h"],
            before["thermal_gj_t"] * kpis["clinker_output_tph"]["value"] * COAL_CO2_T_PER_GJ
            + expected_grid_co2,
            delta=0.2,
        )
        self.assertIn("disclaimer", savings)
        self.assertGreater(len(savings["disclaimer"]), 20)

    def test_diagnostic_edge_cases_missing_conflicting_unknown_normal(self) -> None:
        hist = self.ctrl.historian
        slot = self.ctrl.market_curve["slots"][0]

        # Normal benchmark Row 13,216 should not false-alarm
        normal_boot = self.ctrl.switch_scenario("real_peak_benchmark_13216")
        self.assertEqual(normal_boot["investigation"]["category"], "normal_operation")
        self.assertFalse(normal_boot["investigation"]["detect"]["anomaly_detected"])

        # Missing sensors -> honest withheld causal attribution
        base_row = dict(hist.get_row(13216))
        missing_row = dict(base_row)
        missing_row["std_coal_kgce_t"] = None
        missing_row["c4a_outlet_temp_c"] = float("nan")
        missing_row["secondary_air_temp_c"] = None
        state_base = build_state_from_real_row(
            13216, "real_peak_benchmark_13216", slot["price_eur_mwh"], slot["carbon_g_kwh"], slot["label"], 1.2, hist
        )
        ot_base = build_ot_snapshot(state_base, historian=hist)
        diag_missing = diagnose_incident(missing_row, {}, {}, 3.0, 0.23, ot_base, [])
        self.assertEqual(diag_missing["category"], "sensor_fault_missing_data")
        self.assertLess(diag_missing["evidence_completeness_pct"], 80.0)
        self.assertGreater(len(diag_missing["missing_data_and_uncertainties"]), 0)

        # Conflicting signals -> flagged explicitly
        conflict_row = dict(base_row)
        conflict_row["secondary_air_temp_c"] = 760.0
        conflict_row["tertiary_air_temp_c"] = 980.0
        diag_conflict = diagnose_incident(conflict_row, {}, {}, 3.0, 0.23, ot_base, [])
        self.assertEqual(diag_conflict["category"], "conflicting_measurements")
        self.assertGreater(len(diag_conflict["conflicting_signals"]), 0)
        self.assertTrue(math.isfinite(diag_conflict["confidence_pct"]))

        # Unknown anomaly -> refuses hallucinated root cause
        unknown_row = dict(base_row)
        unknown_row["std_coal_kgce_t"] = 132.0
        diag_unknown = diagnose_incident(unknown_row, base_row, unknown_row, 3.0, 0.23, ot_base, [])
        self.assertEqual(diag_unknown["category"], "unknown_incident")
        self.assertTrue(diag_unknown["unknown_anomaly"])

    def test_evaluation_suite_and_http_endpoints_offline(self) -> None:
        ev = run_reliability_evaluation_suite(self.ctrl, force=True)
        self.assertEqual(ev["total_cases"], 5)
        self.assertEqual(ev["passed_cases"], 5)
        self.assertEqual(ev["pass_rate_pct"], 100.0)
        self.assertEqual([c["case_id"] for c in ev["cases"]], ["TC-01", "TC-02", "TC-03", "TC-04", "TC-05"])
        self.assertGreaterEqual(len(ev["limitations"]), 2)

        from http.server import ThreadingHTTPServer

        handler = create_http_handler(self.ctrl, Path("/home/martin/kilnpilot/web/dist"))
        srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        port = srv.server_port
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            with urlopen(f"http://127.0.0.1:{port}/api/investigation", timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                inv = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(inv["scenario_id"], "real_energy_drift_56850")

            with urlopen(f"http://127.0.0.1:{port}/api/evaluation?rerun=1", timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                ev_http = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(ev_http["passed_cases"], 5)
                self.assertEqual(ev_http["total_cases"], 5)
        finally:
            srv.shutdown()
            srv.server_close()
            t.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
