"""Unit tests for data lineage, persistence baselines, metric glossary, and plain-English storytelling."""
from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest

from kilnpilot.lineage import METRIC_GLOSSARY, build_plain_english_story
from kilnpilot.real_data import REAL_SCADA_COLUMNS
from kilnpilot.server import PlantController


class LineageAndStoryTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_lineage.db"
        self.ctrl = PlantController(db_path=self.db_path)

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_eight_lineage_sources_and_raw_samples(self) -> None:
        bundle = self.ctrl.get_bootstrap()
        # Verify full bundle serializes cleanly to JSON
        serialized = json.dumps(bundle)
        self.assertIsInstance(serialized, str)

        lineage = bundle["data_lineage"]
        why = lineage["why_combined"]
        self.assertTrue(why["headline"])
        self.assertIn("Hebei", why["explanation"])
        self.assertIn("Rüdersdorf", why["explanation"])
        self.assertGreaterEqual(len(why["pillars"]), 3)
        for pillar in why["pillars"]:
            self.assertIn(
                pillar["badge"],
                {"RECORDED_SCADA", "LIVE_API", "OFFICIAL_REGISTER", "MODEL_FORECAST"},
            )
            self.assertTrue(pillar["title"])
            self.assertTrue(pillar["summary"])

        sources = lineage["sources"]
        self.assertEqual(len(sources), 10)
        required_keys = {
            "id",
            "name",
            "origin_badge",
            "data_type",
            "status_category",
            "data_timestamp",
            "retrieved_at_utc",
            "fallback_active",
            "geography",
            "time_coverage",
            "volume",
            "license",
            "url",
            "powers_in_ui",
            "how_it_is_used",
            "status_text",
            "raw_sample",
        }
        for src in sources:
            self.assertTrue(required_keys.issubset(src.keys()), f"Missing keys in {src.get('id')}")
            self.assertIn(src["origin_badge"], {"RECORDED_SCADA", "LIVE_API", "OFFICIAL_REGISTER"})
            self.assertTrue(str(src["url"]).strip())
            self.assertTrue(str(src["license"]).strip())
            self.assertIsInstance(src["powers_in_ui"], list)
            self.assertGreaterEqual(len(src["powers_in_ui"]), 1)
            self.assertIsInstance(src["raw_sample"], list)
            self.assertGreaterEqual(len(src["raw_sample"]), 2, f"Too few raw_sample lines in {src['id']}")
            self.assertLessEqual(len(src["raw_sample"]), 4, f"Too many raw_sample lines in {src['id']}")
            for line in src["raw_sample"]:
                self.assertIsInstance(line, str)
                self.assertTrue(line.strip())

    def test_persistence_baselines_and_modeling_notes(self) -> None:
        bundle = self.ctrl.get_bootstrap()
        metrics = bundle["real_data_provenance"]["model_validation"]

        for model_key in ("fcao_arx15", "fcao_arx60", "inlet_arx15", "draft_arx15"):
            m = metrics[model_key]
            self.assertEqual(m["baseline_type"], "persistence")
            self.assertIsInstance(m["persistence_mae"], float)
            self.assertIsInstance(m["persistence_r2"], float)
            self.assertGreater(m["eligible_rows"], m["sampled_rows"])
            self.assertEqual(m["purge_gap_min"], 240)
            self.assertGreater(m["pi80_halfwidth"], 0.0)
            self.assertGreaterEqual(len(m.get("model_comparison", [])), 3)
            self.assertTrue(str(m["modeling_note"]).strip())

        for soft_key in ("soft_secondary_air_c", "soft_unit_power_kwh_t", "soft_std_coal_kgce_t"):
            m = metrics[soft_key]
            self.assertEqual(m["baseline_type"], "mean")
            self.assertIsNone(m["persistence_mae"])
            self.assertIsNone(m["persistence_r2"])
            self.assertIsInstance(m.get("mean_baseline_r2"), float)
            self.assertLess(m["mean_baseline_r2"], 0.0)
            self.assertGreater(m["test_r2"], 0.0)
            self.assertTrue(str(m["modeling_note"]).strip())

    def test_raw_csv_excerpt(self) -> None:
        excerpt = self.ctrl.historian.get_raw_csv_excerpt(43894, count=3)
        self.assertEqual([r["row_idx"] for r in excerpt], [43892, 43893, 43894])
        expected_headers = {"row_idx", "Datetime"} | {cn for _, _, cn, _ in REAL_SCADA_COLUMNS}
        for row in excerpt:
            self.assertEqual(set(row.keys()), expected_headers)
        self.assertEqual(excerpt[-1]["Datetime"], "2024-04-16 07:31")
        self.assertAlmostEqual(excerpt[-1]["f_CaO"], 1.87, places=2)

        edge_excerpt = self.ctrl.historian.get_raw_csv_excerpt(0, count=3)
        self.assertEqual([r["row_idx"] for r in edge_excerpt], [0])

    def test_metric_glossary_coverage(self) -> None:
        bundle = self.ctrl.get_bootstrap()
        glossary = bundle["metric_glossary"]
        self.assertEqual(glossary, METRIC_GLOSSARY)
        required_ids = (
            "free_lime_pct",
            "kiln_hood_draft_pa",
            "secondary_air_temp_c",
            "kiln_feed_tph",
            "net_grid_power_mw",
            "epex_price_eur_mwh",
            "calciner_coal_tph",
            "tail_fan_amps",
            "head_fan_amps",
            "kiln_drive_amps",
        )
        for mid in required_ids:
            self.assertIn(mid, glossary)
            entry = glossary[mid]
            self.assertTrue(entry["label_plain"])
            self.assertTrue(entry["plain_explanation"])
            self.assertIn(
                entry["origin_badge"],
                {"RECORDED_SCADA", "LIVE_API", "OFFICIAL_REGISTER", "MODEL_FORECAST"},
            )

    def test_plain_english_story_across_all_four_episodes(self) -> None:
        expected_statuses = {
            "real_energy_drift_56850": {"critical", "warning"},
            "real_fcao_excursion_43894": {"critical"},
            "real_frozen_sensor_2905": {"locked"},
            "real_draft_collapse_50989": {"critical"},
            "real_peak_benchmark_13216": {"warning", "healthy"},
        }
        expected_scenarios = set(expected_statuses.keys())

        for ep_id, valid_statuses in expected_statuses.items():
            bundle = self.ctrl.switch_scenario(ep_id)
            story = bundle["story"]
            direct_story = build_plain_english_story(self.ctrl.state, bundle["ot"], bundle["recommendation"])
            self.assertEqual(story, direct_story)

            self.assertIn(story["status_level"], valid_statuses, f"Unexpected status for {ep_id}")
            self.assertTrue(story["headline_simple"])
            self.assertTrue(story["what_is_happening"])
            self.assertTrue(story["why_it_matters"])
            self.assertTrue(story["what_ai_proposes"])
            self.assertGreaterEqual(len(story["action_pills"]), 2)
            self.assertLessEqual(len(story["action_pills"]), 4)
            self.assertEqual(set(story["scenario_plain_labels"].keys()), expected_scenarios)
            for lbl in story["scenario_plain_labels"].values():
                self.assertTrue(lbl["short_title"])
                self.assertTrue(lbl["plain_sub"])


if __name__ == "__main__":
    unittest.main()
