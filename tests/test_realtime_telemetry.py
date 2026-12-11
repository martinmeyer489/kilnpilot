"""Unit & integration tests for live multi-grid telemetry, HTTP endpoints, cache busting, and CJK-free diagnostics."""
from __future__ import annotations

from http.server import ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request

from kilnpilot import realtime_telemetry as rt
from kilnpilot.physics import REAL_SCENARIO_EPISODES
from kilnpilot.server import PlantController, create_http_handler


CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_REAL_URLOPEN = urllib.request.urlopen


class _FakeHTTPResponse:
    def __init__(self, payload: object) -> None:
        self._buf = io.BytesIO(json.dumps(payload).encode("utf-8"))

    def read(self) -> bytes:
        return self._buf.read()

    def __enter__(self) -> _FakeHTTPResponse:
        return self

    def __exit__(self, *args: object) -> None:
        self._buf.close()


def _mock_live_urlopen(req: urllib.request.Request, timeout: float = 6.0) -> _FakeHTTPResponse:
    url = req.full_url if isinstance(req, urllib.request.Request) else str(req)
    if "/reference/bmunits/all" in url:
        return _FakeHTTPResponse(
            [
                {
                    "elexonBmUnit": "T_STAY-1",
                    "nationalGridBmUnit": "STAY-1",
                    "bmUnitName": "Staythorpe Unit 1",
                    "fuelType": "CCGT",
                    "leadPartyName": "RWE Generation UK",
                },
                {
                    "elexonBmUnit": "T_WBURB-43",
                    "nationalGridBmUnit": "WBURB-43",
                    "bmUnitName": "West Burton B Battery",
                    "fuelType": "OTHER",
                    "leadPartyName": "West Burton B Limited",
                },
                {
                    "elexonBmUnit": "V__RAW001",
                    "nationalGridBmUnit": "AG-RAW01",
                    "bmUnitName": "V__RAW001",
                    "fuelType": None,
                    "leadPartyName": "Virtual Unit",
                },
            ]
        )
    if "/system/frequency" in url:
        # 75 points (15s intervals) -> verifies <=60 sampling and chronological ordering
        pts = [
            {
                "measurementTime": f"2026-12-11T13:{30 + (i // 4):02d}:{(i % 4) * 15:02d}Z",
                "frequency": 50.017 if i < 74 else 49.968,
            }
            for i in range(75)
        ]
        # Reverse order to verify sorting
        return _FakeHTTPResponse({"data": list(reversed(pts))})
    if "/datasets/FUELINST/stream" in url:
        return _FakeHTTPResponse(
            [
                {"startTime": "2026-12-11T13:45:00Z", "fuelType": "CCGT", "generation": 14000},
                {"startTime": "2026-12-11T13:50:00Z", "fuelType": "CCGT", "generation": 15097},
                {"startTime": "2026-12-11T13:50:00Z", "fuelType": "WIND", "generation": 10200},
                {"startTime": "2026-12-11T13:50:00Z", "fuelType": "NUCLEAR", "generation": 4100},
                {"startTime": "2026-12-11T13:50:00Z", "fuelType": "BIOMASS", "generation": 2800},
                {"startTime": "2026-12-11T13:50:00Z", "fuelType": "INTFR", "generation": 1200},
                {"startTime": "2026-12-11T13:50:00Z", "fuelType": "INTEW", "generation": -300},
                {"startTime": "2026-12-11T13:50:00Z", "fuelType": "PS", "generation": -15},
            ]
        )
    if "/datasets/BOALF/stream" in url:
        return _FakeHTTPResponse(
            [
                {
                    "bmUnit": "T_STAY-1",
                    "nationalGridBmUnit": "STAY-1",
                    "levelFrom": 250.0,
                    "levelTo": 400.0,
                    "timeFrom": "2026-12-11T13:58:00Z",
                    "timeTo": "2026-12-11T14:09:00Z",
                    "acceptanceTime": "2026-12-11T13:55:00Z",
                },
                {
                    # Duplicate (bm_unit, time_from) with newer acceptanceTime -> should replace above
                    "bmUnit": "T_STAY-1",
                    "nationalGridBmUnit": "STAY-1",
                    "levelFrom": 250.0,
                    "levelTo": 432.0,
                    "timeFrom": "2026-12-11T13:58:00Z",
                    "timeTo": "2026-12-11T14:09:00Z",
                    "acceptanceTime": "2026-12-11T13:56:00Z",
                },
                {
                    "bmUnit": "T_WBURB-43",
                    "nationalGridBmUnit": "WBURB-43",
                    "levelFrom": 20.0,
                    "levelTo": 0.0,
                    "timeFrom": "2026-12-11T13:57:00Z",
                    "timeTo": "2026-12-11T14:02:00Z",
                    "acceptanceTime": "2026-12-11T13:55:00Z",
                },
                {
                    "bmUnit": "V__RAW001",
                    "nationalGridBmUnit": "AG-RAW01",
                    "levelFrom": 10.0,
                    "levelTo": 0.0,
                    "timeFrom": "2026-12-11T13:56:00Z",
                    "timeTo": "2026-12-11T14:00:00Z",
                    "acceptanceTime": "2026-12-11T13:54:00Z",
                },
            ]
        )
    if "energidataservice.dk" in url:
        return _FakeHTTPResponse(
            {
                "records": [
                    {
                        "Minutes1UTC": "2026-12-11T13:57:00",
                        "ProductionGe100MW": 1091.3,
                        "ProductionLt100MW": 644.8,
                        "OffshoreWindPower": 2420.8,
                        "OnshoreWindPower": 1515.6,
                        "SolarPower": 250.4,
                        "Exchange_DK1_DE": 1350.0,
                        "Exchange_DK2_DE": 730.5,
                        "CO2Emission": 61.1,
                        "aFRR_ActivatedDK1": 35.0,
                        "aFRR_ActivatedDK2": 45.0,
                    },
                    {
                        "Minutes1UTC": "2026-12-11T13:43:00",
                        "ProductionGe100MW": 1090.1,
                        "ProductionLt100MW": 645.2,
                        "OffshoreWindPower": 2410.0,
                        "OnshoreWindPower": 1520.0,
                        "SolarPower": 250.0,
                        "Exchange_DK1_DE": 1300.0,
                        "Exchange_DK2_DE": 700.0,
                        "CO2Emission": 60.5,
                        "aFRR_ActivatedDK1": 30.0,
                        "aFRR_ActivatedDK2": 40.0,
                    },
                ]
            }
        )
    if "energy-charts.info/public_power" in url:
        # Index 0 is complete; index 1 has Solar=None and should be skipped cleanly.
        return _FakeHTTPResponse(
            {
                "unix_seconds": [1796996700, 1796997600],
                "production_types": [
                    {"name": "Hydro pumped storage consumption", "data": [-500.0, -400.0]},
                    {"name": "Cross border electricity trading", "data": [-8000.0, -7500.0]},
                    {"name": "Wind offshore", "data": [4400.0, 4400.0]},
                    {"name": "Wind onshore", "data": [14000.0, 14100.0]},
                    {"name": "Solar", "data": [6500.0, None]},
                    {"name": "Fossil gas", "data": [11000.0, 11000.0]},
                    {"name": "Fossil brown coal / lignite", "data": [9500.0, 9500.0]},
                    {"name": "Fossil hard coal", "data": [4300.0, 4300.0]},
                    {"name": "Biomass", "data": [3200.0, 3200.0]},
                    {"name": "Hydro Run-of-River", "data": [1200.0, 1200.0]},
                    {"name": "Hydro water reservoir", "data": [100.0, 100.0]},
                    {"name": "Waste", "data": [500.0, 500.0]},
                    {"name": "Geothermal", "data": [20.0, 20.0]},
                ],
            }
        )
    raise AssertionError(f"Unexpected URL in mock: {url}")


def _collect_strings(obj: object) -> list[str]:
    out: list[str] = []
    if isinstance(obj, str):
        out.append(obj)
    elif isinstance(obj, dict):
        for v in obj.values():
            out.extend(_collect_strings(v))
    elif isinstance(obj, list):
        for v in obj:
            out.extend(_collect_strings(v))
    return out


class RealtimeTelemetryTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        rt._reset_caches_for_tests()
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_realtime.db"
        self.ctrl = PlantController(db_path=self.db_path)

    def tearDown(self) -> None:
        rt._reset_caches_for_tests()
        self.tmpdir.cleanup()

    def test_live_telemetry_snapshot_mocked_success(self) -> None:
        with patch.dict(os.environ, {"KILNPILOT_OFFLINE": "0"}):
            with patch("urllib.request.urlopen", side_effect=_mock_live_urlopen):
                snap = rt.get_live_telemetry_snapshot(
                    epex_price_eur_mwh=236.6,
                    grid_carbon_g_kwh=420.0,
                    force=True,
                )

        self.assertEqual(snap["live_source_count"], 3)
        self.assertEqual(snap["total_source_count"], 3)
        self.assertTrue(snap["fetched_at_utc"].endswith("Z"))

        uk = snap["uk_elexon"]
        self.assertTrue(uk["live"])
        self.assertAlmostEqual(uk["frequency"]["latest_hz"], 49.968, places=3)
        self.assertEqual(uk["frequency"]["status"], "normal")
        self.assertLessEqual(len(uk["frequency"]["series"]), 60)
        self.assertEqual(uk["frequency"]["series"][-1]["hz"], 49.968)

        mix = uk["generation_mix"]
        self.assertEqual(mix["latest_time"], "2026-12-11T13:50:00Z")
        self.assertEqual(mix["total_mw"], 15097 + 10200 + 4100 + 2800 + 900)
        codes = [item["code"] for item in mix["items"]]
        self.assertEqual(codes[0], "CCGT")
        self.assertIn("INTERCONNECTOR", codes)
        self.assertNotIn("PS", codes)

        dispatch = uk["plant_dispatch"]
        self.assertEqual(len(dispatch), 2)
        self.assertTrue(all(not r["bm_unit"].startswith("V__") for r in dispatch))
        stay = next(r for r in dispatch if r["bm_unit"] == "T_STAY-1")
        self.assertEqual(stay["plant_name"], "Staythorpe Unit 1")
        self.assertEqual(stay["fuel_type"], "Gas (CCGT)")
        self.assertEqual(stay["operator"], "RWE Generation UK")
        self.assertEqual(stay["from_mw"], 250.0)
        self.assertEqual(stay["to_mw"], 432.0)
        self.assertEqual(stay["delta_mw"], 182.0)
        self.assertEqual(stay["direction"], "RAMP_UP")
        self.assertEqual(stay["time_from"], "13:58")
        self.assertEqual(stay["time_to"], "14:09")

        wburb = next(r for r in dispatch if r["bm_unit"] == "T_WBURB-43")
        self.assertEqual(wburb["fuel_type"], "Power / Battery Unit")
        self.assertEqual(wburb["direction"], "RAMP_DOWN")

        dk = snap["dk_energinet"]
        self.assertTrue(dk["live"])
        self.assertEqual(dk["latest_time"], "2026-12-11T13:57:00Z")
        self.assertAlmostEqual(dk["total_generation_mw"], 5922.9, places=1)
        self.assertAlmostEqual(dk["flow_to_germany_mw"], 2080.5, places=1)
        self.assertAlmostEqual(dk["afrr_mw"], 80.0, places=1)
        self.assertAlmostEqual(dk["co2_g_kwh"], 61.1, places=1)
        self.assertEqual([pt["t"] for pt in dk["series"]], ["13:43", "13:57"])

        de = snap["de_energy_charts"]
        self.assertTrue(de["live"])
        self.assertEqual(de["total_mw"], 54720)
        self.assertAlmostEqual(de["epex_price_eur_mwh"], 236.6, places=2)
        self.assertAlmostEqual(de["grid_carbon_g_kwh"], 420.0, places=1)
        self.assertGreater(de["renewable_pct"], 50.0)
        labels = [item["label"] for item in de["items"]]
        self.assertEqual(labels[0], "Wind")
        self.assertIn("Solar", labels)

        summary = rt.get_cached_live_summary()
        self.assertIsNotNone(summary)
        assert summary is not None
        self.assertEqual(set(summary.keys()), {"uk_hz", "dk_plants_mw", "dk_co2_g_kwh", "de_price_eur_mwh", "live_count", "fetched_at_utc"})
        self.assertEqual(summary["live_count"], 3)
        self.assertAlmostEqual(summary["uk_hz"], 49.968, places=3)

    def test_graceful_fallback_on_network_error_and_offline_env(self) -> None:
        with patch.dict(os.environ, {"KILNPILOT_OFFLINE": "0"}):
            with patch("urllib.request.urlopen", side_effect=urllib.error.URLError("network down")):
                snap = rt.get_live_telemetry_snapshot(180.0, 350.0, force=True)

        self.assertEqual(snap["live_source_count"], 0)
        self.assertEqual(snap["total_source_count"], 3)
        self.assertFalse(snap["uk_elexon"]["live"])
        self.assertFalse(snap["dk_energinet"]["live"])
        self.assertFalse(snap["de_energy_charts"]["live"])
        self.assertEqual(snap["uk_elexon"]["plant_dispatch"], [])
        self.assertEqual(snap["dk_energinet"]["series"], [])
        self.assertEqual(snap["de_energy_charts"]["items"], [])

        def _partial_fail(req: urllib.request.Request, timeout: float = 6.0) -> _FakeHTTPResponse:
            url = req.full_url if isinstance(req, urllib.request.Request) else str(req)
            if "energidataservice.dk" in url:
                raise urllib.error.URLError("dk down")
            return _mock_live_urlopen(req, timeout=timeout)

        with patch.dict(os.environ, {"KILNPILOT_OFFLINE": "0"}):
            with patch("urllib.request.urlopen", side_effect=_partial_fail):
                partial = rt.get_live_telemetry_snapshot(180.0, 350.0, force=True)
        self.assertEqual(partial["live_source_count"], 2)
        self.assertTrue(partial["uk_elexon"]["live"])
        self.assertFalse(partial["dk_energinet"]["live"])
        self.assertTrue(partial["de_energy_charts"]["live"])

        with patch.dict(os.environ, {"KILNPILOT_OFFLINE": "1"}):
            with patch("urllib.request.urlopen", side_effect=AssertionError("Must not call urlopen offline")):
                offline_snap = rt.get_live_telemetry_snapshot(180.0, 350.0, force=True)
        self.assertEqual(offline_snap["live_source_count"], 0)
        self.assertFalse(offline_snap["uk_elexon"]["live"])

    def test_http_server_live_telemetry_and_static_cache_busting(self) -> None:
        static_dir = Path(self.tmpdir.name) / "static"
        static_dir.mkdir()
        (static_dir / "styles.css").write_text("body { color: #fff; }\n", encoding="utf-8")
        (static_dir / "app.js").write_text("console.log('kilnpilot');\n", encoding="utf-8")
        (static_dir / "index.html").write_text(
            '<!doctype html><html><head><link rel="stylesheet" href="/styles.css" /></head>'
            '<body><script src="/app.js" defer></script></body></html>',
            encoding="utf-8",
        )

        srv = ThreadingHTTPServer(("127.0.0.1", 0), create_http_handler(self.ctrl, static_dir=static_dir))
        port = srv.server_address[1]
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        try:
            with patch.dict(os.environ, {"KILNPILOT_OFFLINE": "0", "KILNPILOT_QUIET": "1"}):
                with patch("urllib.request.urlopen", side_effect=_mock_live_urlopen):
                    with _REAL_URLOPEN(f"http://127.0.0.1:{port}/api/live-telemetry?force=1", timeout=5) as resp:
                        self.assertEqual(resp.status, 200)
                        self.assertIn("no-store", resp.headers.get("Cache-Control", ""))
                        payload = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(payload["live_source_count"], 3)

                with _REAL_URLOPEN(f"http://127.0.0.1:{port}/api/bootstrap", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    bootstrap = json.loads(resp.read().decode("utf-8"))
                    self.assertIsNotNone(bootstrap["live_ticker"])
                    self.assertEqual(bootstrap["live_ticker"]["live_count"], 3)
                    sources = {s["id"]: s for s in bootstrap["data_lineage"]["sources"]}
                    self.assertEqual(len(sources), 10)
                    self.assertIn("uk_elexon_bmrs", sources)
                    self.assertIn("dk_energinet_scada", sources)
                    self.assertIn("LIVE", sources["uk_elexon_bmrs"]["status_text"])
                    self.assertIn("LIVE", sources["dk_energinet_scada"]["status_text"])
                    self.assertIn("Chinese", sources["cement_kiln_scada"]["how_it_is_used"])
                    self.assertIn("English", sources["cement_kiln_scada"]["how_it_is_used"])

                with _REAL_URLOPEN(f"http://127.0.0.1:{port}/", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    cc = resp.headers.get("Cache-Control", "")
                    self.assertIn("no-store", cc)
                    self.assertIn("no-cache", cc)
                    self.assertEqual(resp.headers.get("Pragma"), "no-cache")
                    self.assertEqual(resp.headers.get("Expires"), "0")
                    raw_html = resp.read()
                    self.assertEqual(int(resp.headers.get("Content-Length", "0")), len(raw_html))
                    html = raw_html.decode("utf-8")
                    self.assertRegex(html, r"/styles\.css\?v=\d+")
                    self.assertRegex(html, r"/app\.js\?v=\d+")

                with _REAL_URLOPEN(f"http://127.0.0.1:{port}/app.js", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("no-store", resp.headers.get("Cache-Control", ""))

                with _REAL_URLOPEN(f"http://127.0.0.1:{port}/styles.css", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("no-store", resp.headers.get("Cache-Control", ""))
        finally:
            srv.shutdown()
            srv.server_close()

    def test_zero_cjk_in_diagnostics_recommendations_and_story(self) -> None:
        for ep_id in REAL_SCENARIO_EPISODES:
            bundle = self.ctrl.switch_scenario(ep_id)
            self.assertIn("live_ticker", bundle)

            for pkt in bundle["ot"]["packets"]:
                self.assertTrue(pkt["raw_column"])
                self.assertIsNone(
                    CJK_RE.search(pkt["diagnostic"]),
                    f"CJK leaked into diagnostic for {pkt['semantic_id']}: {pkt['diagnostic']}",
                )

            for s in _collect_strings(bundle["story"]):
                self.assertIsNone(CJK_RE.search(s), f"CJK leaked into story in {ep_id}: {s}")

            rec = bundle["recommendation"]
            for field in (rec["headline"], rec["diagnosis"], rec["deterministic_rationale"]):
                self.assertIsNone(CJK_RE.search(field), f"CJK leaked into recommendation in {ep_id}: {field}")
            for step in rec["tool_trace"]:
                self.assertIsNone(CJK_RE.search(step["output"]), f"CJK leaked into tool_trace: {step['output']}")

            ans = self.ctrl.ask_copilot("Why is the sensor frozen?")["answer"]
            self.assertIsNone(CJK_RE.search(ans), f"CJK leaked into ask_copilot answer: {ans}")


if __name__ == "__main__":
    unittest.main()
