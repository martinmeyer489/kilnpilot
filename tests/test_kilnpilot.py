"""Unit & integration test suite for KilnPilot physics, safety interlocks, OT ingestion, and API."""
from __future__ import annotations

from pathlib import Path
import tempfile
import unittest

from kilnpilot.physics import Actuators, SCENARIO_PRESETS
from kilnpilot.server import PlantController


class KilnPilotTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_runtime.db"
        self.ctrl = PlantController(db_path=self.db_path)

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_bootstrap_and_epex_spike_curtailment(self) -> None:
        bundle = self.ctrl.get_bootstrap()
        self.assertEqual(bundle["state"]["scenario_id"], "epex_evening_spike")
        rec = bundle["recommendation"]
        self.assertTrue(rec["verification"]["approved_to_stage"])
        # During €180+/MWh evening spike, copilot must curtail VRM-02 throughput and save money
        cur_mill = bundle["state"]["actuators"]["mill_throughput_tph"]
        prop_mill = rec["proposed_actuators"]["mill_throughput_tph"]
        self.assertLess(prop_mill, cur_mill)
        self.assertGreater(rec["verification"]["impact"]["hourly_savings_eur_h"], 300.0)

    def test_wet_rdf_disturbance_stabilizes_free_lime(self) -> None:
        bundle = self.ctrl.switch_scenario("wet_rdf_disturbance")
        rec = bundle["recommendation"]
        self.assertTrue(rec["verification"]["approved_to_stage"])
        # Must cite SOP-KILN-04 and trim RDF share while raising thermal fuel & draft fan
        cited_ids = {s["sop_id"] for s in rec["cited_sops"]}
        self.assertIn("SOP-KILN-04", cited_ids)
        self.assertLess(
            rec["proposed_actuators"]["alt_fuel_share_pct"],
            bundle["state"]["actuators"]["alt_fuel_share_pct"],
        )
        proj_fcao = rec["verification"]["impact"]["projected_1h"]["free_lime_pct"]
        self.assertLess(proj_fcao, bundle["state"]["free_lime_pct"])

    def test_frozen_pyrometer_blocks_pyro_automation_but_allows_mill(self) -> None:
        bundle = self.ctrl.switch_scenario("frozen_pyrometer_fault")
        ot = bundle["ot"]
        self.assertEqual(ot["tag_health"]["burning_zone_temp_c"]["status"], "FROZEN")
        # Recommended action holds pyro steady and passes safety gate
        rec = bundle["recommendation"]
        self.assertTrue(rec["verification"]["approved_to_stage"])
        self.assertAlmostEqual(
            rec["proposed_actuators"]["fuel_thermal_mw"],
            bundle["state"]["actuators"]["fuel_thermal_mw"],
        )

        # Now verify that attempting to force a kiln fuel increase while TI402A is FROZEN is HARD-BLOCKED!
        ok, res = self.ctrl.approve_and_execute({"fuel_thermal_mw": 123.5})
        self.assertFalse(ok)
        blocked_ids = [r["rule_id"] for r in res["verification"]["rules"] if r["status"] == "BLOCKED"]
        self.assertIn("IL-03-OT-HEALTH", blocked_ids)

    def test_ramp_rate_and_co_explosion_interlocks(self) -> None:
        self.ctrl.switch_scenario("wet_rdf_disturbance")
        # Excessive ramp (+25 t/h kiln feed in single 15-min step) + extreme ID fan drop -> CO hazard
        preview = self.ctrl.preview_what_if(
            {
                "kiln_feed_tph": 225.0,
                "fuel_thermal_mw": 128.0,
                "id_fan_rpm_pct": 66.0,
            }
        )
        ver = preview["verification"]
        self.assertFalse(ver["approved_to_stage"])
        blocked_ids = {r["rule_id"] for r in ver["rules"] if r["status"] == "BLOCKED"}
        self.assertIn("IL-02-RAMP", blocked_ids)
        self.assertIn("IL-04-CO-TRIP", blocked_ids)

    def test_solar_midday_surplus_ramps_green_grinding(self) -> None:
        bundle = self.ctrl.switch_scenario("solar_midday_surplus")
        rec = bundle["recommendation"]
        self.assertTrue(rec["verification"]["approved_to_stage"])
        self.assertGreater(
            rec["proposed_actuators"]["mill_throughput_tph"],
            bundle["state"]["actuators"]["mill_throughput_tph"],
        )

    def test_shift_note_ingestion_and_operator_qa(self) -> None:
        updated = self.ctrl.add_shift_note(
            author="A. Richter (Schichtleiter)",
            area="Pyroprocessing",
            note="Lab flagged wet RDF pocket at 18% moisture in bunker 2.",
        )
        self.assertEqual(updated["shift_logs"][0]["author"], "A. Richter (Schichtleiter)")
        qa = self.ctrl.ask_copilot("Why are we adjusting VRM-02 mill throughput right now?")
        self.assertIn("answer", qa)
        self.assertTrue(len(qa["answer"]) > 40)


if __name__ == "__main__":
    unittest.main()
