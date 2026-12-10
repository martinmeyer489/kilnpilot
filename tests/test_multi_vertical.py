"""Unit tests for the multi-vertical Agentic Factory OS showcase."""
from __future__ import annotations

import json
from pathlib import Path
import time
import unittest

from kilnpilot import multi_vertical


class MultiVerticalShowcaseTestSuite(unittest.TestCase):
    def test_paper_mill_dataset_size_and_exists(self) -> None:
        gz_path = Path(multi_vertical.PAPER_MILL_GZ_PATH)
        self.assertTrue(gz_path.exists(), f"Missing {gz_path}")
        size_bytes = gz_path.stat().st_size
        self.assertLess(size_bytes, 1_500_000, f"Dataset too large: {size_bytes} bytes")

    def test_cold_load_performance_and_schema(self) -> None:
        multi_vertical._SHOWCASE_BASE_CACHE = None
        t0 = time.perf_counter()
        payload = multi_vertical.get_multi_vertical_showcase(epex_price_eur_mwh=220.0)
        elapsed = time.perf_counter() - t0
        self.assertLess(elapsed, 0.4, f"Cold load took {elapsed:.3f}s (>= 0.4s)")

        serialized = json.dumps(payload)
        self.assertIsInstance(serialized, str)

        self.assertIn("verticals", payload)
        verticals = payload["verticals"]
        self.assertEqual(len(verticals), 2)

        by_id = {v["id"]: v for v in verticals}
        self.assertIn("pulp_paper_mill", by_id)
        self.assertIn("steel_substation_15m", by_id)

        paper = by_id["pulp_paper_mill"]
        self.assertEqual(paper["total_rows"], 18398)
        self.assertEqual(paper["event_count"], 124)
        self.assertEqual(paper["resolution"], "2-min real DCS telemetry")
        self.assertEqual(
            [k["label"] for k in paper["kpis"]],
            [
                "Real SCADA Rows",
                "Recorded Sheet Breaks",
                "Early-Warning Lead",
                "Precursor Recall / Z-Score",
            ],
        )
        self.assertGreaterEqual(len(paper["featured_episodes"]), 3)
        for ep in paper["featured_episodes"]:
            self.assertIsInstance(ep["row_idx"], int)
            self.assertIsInstance(ep["timestamp"], str)
            self.assertGreater(ep["break_in_minutes"], 0)
            self.assertGreater(ep["risk_score_pct"], 50.0)
            self.assertGreaterEqual(len(ep["top_drifting_sensors"]), 1)
            for sensor in ep["top_drifting_sensors"]:
                self.assertTrue(sensor["tag"].startswith("PM1_"))
                self.assertIsInstance(sensor["z_score"], float)
            self.assertGreaterEqual(abs(ep["top_drifting_sensors"][0]["z_score"]), 2.0)
            self.assertIsInstance(ep["agent_action"], str)
            self.assertEqual(len(ep["trend_20_ticks"]), 20)
            self.assertEqual(ep["trend_20_ticks"][-1]["break_flag"], 1)

        steel = by_id["steel_substation_15m"]
        self.assertEqual(steel["total_rows"], 35040)
        self.assertEqual(steel["event_count"], 7272)
        self.assertEqual(steel["resolution"], "15-min revenue meter SCADA")
        self.assertEqual(
            [k["label"] for k in steel["kpis"]],
            [
                "15-Min Meter Rows",
                "Max-Load Peak",
                "Lagging PF Penalty Windows",
                "Est. EPEX Arbitrage @ Current Price",
            ],
        )
        self.assertGreaterEqual(len(steel["featured_episodes"]), 3)
        for ep in steel["featured_episodes"]:
            self.assertEqual(ep["break_in_minutes"], 0)
            self.assertEqual(
                [s["tag"] for s in ep["top_drifting_sensors"]],
                [
                    "SUB_ACTIVE_KW (Usage_kWh×4)",
                    "SUB_REACTIVE_KVARH",
                    "SUB_LAGGING_PF_PCT",
                ],
            )
            self.assertGreaterEqual(ep["top_drifting_sensors"][0]["value"], 350.0)
            self.assertEqual(len(ep["trend_20_ticks"]), 20)
            self.assertEqual(ep["trend_20_ticks"][-1]["break_flag"], 1)

    def test_epex_price_scales_arbitrage_kpi(self) -> None:
        low = multi_vertical.get_multi_vertical_showcase(epex_price_eur_mwh=100.0)
        high = multi_vertical.get_multi_vertical_showcase(epex_price_eur_mwh=300.0)

        def _extract_arb(res: dict) -> float:
            steel = next(v for v in res["verticals"] if v["id"] == "steel_substation_15m")
            kpi = next(k for k in steel["kpis"] if "Arbitrage" in k["label"])
            return float(kpi["value"].split()[0].replace(",", ""))

        self.assertAlmostEqual(_extract_arb(high), 3.0 * _extract_arb(low), places=1)


if __name__ == "__main__":
    unittest.main()
