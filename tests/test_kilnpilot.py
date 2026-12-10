"""Unit & integration test suite verifying 100% real industrial sensor data & safety interlocks."""
from __future__ import annotations

from pathlib import Path
import tempfile
import unittest

from kilnpilot.server import PlantController


class KilnPilotRealDataTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_runtime.db"
        self.ctrl = PlantController(db_path=self.db_path)

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_real_datasets_loaded_and_arx_validated(self) -> None:
        bundle = self.ctrl.get_bootstrap()
        prov = bundle["real_data_provenance"]
        self.assertEqual(prov["kiln_scada_rows"], 80882)
        self.assertEqual(len(bundle["ot"]["packets"]), 20)
        self.assertEqual(prov["substation_15m"]["row_count"], 35040)
        self.assertEqual(prov["german_cement_plants"]["count"], 52)
        # Out-of-sample chronological holdout R2 on f_CaO must exceed 0.75
        self.assertGreater(prov["model_validation"]["fcao_arx15"]["test_r2"], 0.75)

    def test_real_fcao_excursion_43894_recovers_clinker_quality(self) -> None:
        bundle = self.ctrl.switch_scenario("real_fcao_excursion_43894")
        self.assertEqual(bundle["state"]["scada_row_idx"], 43894)
        self.assertAlmostEqual(bundle["state"]["free_lime_pct"], 1.87, places=2)
        rec = bundle["recommendation"]
        self.assertTrue(rec["verification"]["approved_to_stage"])
        self.assertGreater(
            rec["proposed_actuators"]["calciner_coal_tph"],
            bundle["state"]["actuators"]["calciner_coal_tph"],
        )
        proj_fcao = rec["verification"]["impact"]["projected_1h"]["free_lime_pct"]
        self.assertLess(proj_fcao, 1.80)

    def test_real_frozen_sensor_2905_locks_out_thermal_writes(self) -> None:
        bundle = self.ctrl.switch_scenario("real_frozen_sensor_2905")
        self.assertEqual(bundle["state"]["scada_row_idx"], 2905)
        ot = bundle["ot"]
        # Real frozen secondary air thermocouple (1071.86 °C) and 0.00 power/coal meter dropouts in raw CSV!
        self.assertEqual(ot["tag_health"]["secondary_air_temp_c"]["status"], "FROZEN")
        self.assertEqual(ot["tag_health"]["kiln_unit_power_kwh_t"]["status"], "DROPOUT")

        # Attempting to change calciner coal while COOL_SEC_TI401_PV is FROZEN must be HARD-BLOCKED!
        ok, res = self.ctrl.approve_and_execute({"calciner_coal_tph": 19.6})
        self.assertFalse(ok)
        blocked_ids = {r["rule_id"] for r in res["verification"]["rules"] if r["status"] == "BLOCKED"}
        self.assertIn("IL-03-OT-HEALTH", blocked_ids)

    def test_real_draft_collapse_50989_restores_negative_suction(self) -> None:
        bundle = self.ctrl.switch_scenario("real_draft_collapse_50989")
        self.assertEqual(bundle["state"]["scada_row_idx"], 50989)
        self.assertGreater(bundle["state"]["kiln_hood_draft_pa"], -80.0)
        rec = bundle["recommendation"]
        self.assertTrue(rec["verification"]["approved_to_stage"])
        self.assertGreater(
            rec["proposed_actuators"]["tail_fan_amps"],
            bundle["state"]["actuators"]["tail_fan_amps"],
        )
        self.assertLess(
            rec["verification"]["impact"]["projected_1h"]["kiln_hood_draft_pa"],
            -140.0,
        )

    def test_real_historian_seek_and_replay(self) -> None:
        b1 = self.ctrl.seek_real_row(13216)
        self.assertEqual(b1["state"]["scada_row_idx"], 13216)
        self.assertEqual(b1["state"]["scada_timestamp"], "2024-03-26 00:13")
        b2 = self.ctrl.step_real_historian(minutes=15)
        self.assertEqual(b2["state"]["scada_row_idx"], 13231)

    def test_ramp_rate_and_draft_interlocks_block_unsafe_what_if(self) -> None:
        self.ctrl.switch_scenario("real_draft_collapse_50989")
        preview = self.ctrl.preview_what_if(
            {
                "kiln_feed_tph": 420.0,  # exceeds +16 t/h 15m ramp cap
                "tail_fan_amps": 72.0,   # drops draft into positive blowback zone
            }
        )
        ver = preview["verification"]
        self.assertFalse(ver["approved_to_stage"])
        blocked_ids = {r["rule_id"] for r in ver["rules"] if r["status"] == "BLOCKED"}
        self.assertIn("IL-02-RAMP", blocked_ids)
        self.assertIn("IL-04-DRAFT", blocked_ids)


if __name__ == "__main__":
    unittest.main()
