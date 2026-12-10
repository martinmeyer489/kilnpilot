"""Live German (DE-LU) EPEX Spot day-ahead electricity price & carbon intensity feed.

Resolution order:
  1. Sibling `de-energy-live` microservice (`http://127.0.0.1:8090/price/data/data.json`)
     for sub-10ms local access to live 15-min DE-LU prices + carbon intensity.
  2. Public Fraunhofer ISE Energy-Charts API (`https://api.energy-charts.info/price?bzn=DE-LU`, CC BY 4.0)
     so standalone deployments fetch live German market data out of the box.
  3. Built-in 96-slot (15-min) German DE-LU duck-curve snapshot for air-gapped OT / offline tests.
"""
from __future__ import annotations

from datetime import datetime, timezone
import json
import math
import os
import time
from typing import Any
import urllib.request


DE_ENERGY_LIVE_URL = os.environ.get(
    "DE_ENERGY_LIVE_URL", "http://127.0.0.1:8090/price/data/data.json"
)
ENERGY_CHARTS_URL = "https://api.energy-charts.info/price?bzn=DE-LU"

_CACHE: dict[str, Any] = {"ts": 0.0, "payload": None}


def _fallback_96_curve() -> dict[str, Any]:
    """Realistic 24h (96 × 15-min) DE-LU day-ahead curve with midday solar trough & evening peak."""
    slots: list[dict[str, Any]] = []
    for idx in range(96):
        hour = idx / 4.0
        hh = int(hour)
        mm = int((hour - hh) * 60)
        # Morning ramp around 07:30, solar dip 11:30-15:00, evening peak 18:00-20:30
        morning = 42.0 * math.exp(-((hour - 7.75) ** 2) / 3.2)
        solar_dip = -74.0 * math.exp(-((hour - 13.25) ** 2) / 4.8)
        evening = 112.0 * math.exp(-((hour - 18.75) ** 2) / 3.6)
        price = round(74.0 + morning + solar_dip + evening, 2)
        carbon = round(max(135.0, min(520.0, 295.0 - 145.0 * math.exp(-((hour - 13.25) ** 2) / 5.5) + 125.0 * math.exp(-((hour - 19.0) ** 2) / 4.2))), 0)
        slots.append(
            {
                "idx": idx,
                "label": f"{hh:02d}:{mm:02d}",
                "price_eur_mwh": price,
                "carbon_g_kwh": carbon,
            }
        )
    return {
        "source": "offline-vdz-benchmark-curve",
        "source_label": "DE-LU Reference Curve (Air-Gapped OT Fallback)",
        "live": False,
        "bidding_zone": "DE-LU",
        "fetched_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "slots": slots,
    }


def _try_de_energy_live() -> dict[str, Any] | None:
    req = urllib.request.Request(DE_ENERGY_LIVE_URL, headers={"User-Agent": "kilnpilot/0.1"})
    with urllib.request.urlopen(req, timeout=2.5) as resp:
        raw = json.loads(resp.read().decode("utf-8"))
    timeline = raw.get("timeline") or []
    de_zone = (raw.get("zones") or {}).get("DE") or {}
    prices = de_zone.get("price") or []
    de_country = (raw.get("countries") or {}).get("de") or {}
    carbons = de_country.get("co2") or de_country.get("carbon") or []

    valid = [(i, t, p) for i, (t, p) in enumerate(zip(timeline, prices)) if p is not None]
    if len(valid) < 24:
        return None
    # Take the most recent 96 slots (24h @ 15-min) or available window
    window = valid[-96:]
    slots: list[dict[str, Any]] = []
    for out_idx, (orig_i, ts_val, p_val) in enumerate(window):
        if isinstance(ts_val, (int, float)):
            ts_sec = ts_val / 1000.0 if ts_val > 1e11 else float(ts_val)
            label = datetime.fromtimestamp(ts_sec, tz=timezone.utc).strftime("%H:%M")
        else:
            s = str(ts_val)
            label = s[11:16] if len(s) >= 16 else f"{out_idx // 4:02d}:{(out_idx % 4) * 15:02d}"
        c_val = carbons[orig_i] if orig_i < len(carbons) and carbons[orig_i] is not None else None
        if c_val is None:
            # Estimate grid carbon intensity inversely with renewable price depression
            c_val = max(140.0, min(510.0, 220.0 + float(p_val) * 1.35))
        slots.append(
            {
                "idx": out_idx,
                "label": label,
                "price_eur_mwh": round(float(p_val), 2),
                "carbon_g_kwh": round(float(c_val), 0),
            }
        )
    return {
        "source": "de-energy-live",
        "source_label": "Live DE-LU EPEX Spot via de-energy-live (Fraunhofer/SMARD)",
        "live": True,
        "bidding_zone": "DE-LU",
        "fetched_at": raw.get("generated_at") or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "slots": slots,
    }


def _try_energy_charts() -> dict[str, Any] | None:
    req = urllib.request.Request(ENERGY_CHARTS_URL, headers={"User-Agent": "kilnpilot/0.1"})
    with urllib.request.urlopen(req, timeout=4.0) as resp:
        raw = json.loads(resp.read().decode("utf-8"))
    unix_seconds = raw.get("unix_seconds") or []
    prices = raw.get("price") or []
    valid = [(t, p) for t, p in zip(unix_seconds, prices) if p is not None]
    if len(valid) < 16:
        return None
    window = valid[-96:]
    slots: list[dict[str, Any]] = []
    for out_idx, (ts_sec, p_val) in enumerate(window):
        label = datetime.fromtimestamp(float(ts_sec), tz=timezone.utc).strftime("%H:%M")
        c_val = max(140.0, min(510.0, 220.0 + float(p_val) * 1.35))
        slots.append(
            {
                "idx": out_idx,
                "label": label,
                "price_eur_mwh": round(float(p_val), 2),
                "carbon_g_kwh": round(c_val, 0),
            }
        )
    return {
        "source": "energy-charts-api",
        "source_label": "Live DE-LU EPEX Spot (Fraunhofer ISE Energy-Charts)",
        "live": True,
        "bidding_zone": "DE-LU",
        "fetched_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "slots": slots,
    }


def get_market_curve(force_refresh: bool = False) -> dict[str, Any]:
    now = time.time()
    if not force_refresh and _CACHE["payload"] is not None and (now - _CACHE["ts"] < 300.0):
        return _CACHE["payload"]

    if os.environ.get("KILNPILOT_OFFLINE_MARKET") != "1":
        for loader in (_try_de_energy_live, _try_energy_charts):
            try:
                res = loader()
                if res is not None:
                    _CACHE["ts"] = now
                    _CACHE["payload"] = res
                    return res
            except Exception:
                continue

    fallback = _fallback_96_curve()
    _CACHE["ts"] = now
    _CACHE["payload"] = fallback
    return fallback


def pick_cursor_for_mode(slots: list[dict[str, Any]], mode: str | None) -> int:
    """Pick the slot index corresponding to peak, trough, or median price on the active curve."""
    if not slots:
        return 0
    if mode == "peak":
        return max(range(len(slots)), key=lambda i: slots[i]["price_eur_mwh"])
    if mode == "trough":
        return min(range(len(slots)), key=lambda i: slots[i]["price_eur_mwh"])
    if mode == "mid":
        prices = sorted(s["price_eur_mwh"] for s in slots)
        median_p = prices[len(prices) // 2]
        return min(range(len(slots)), key=lambda i: abs(slots[i]["price_eur_mwh"] - median_p))
    return len(slots) // 2
