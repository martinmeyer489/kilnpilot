"""Live Multi-Grid Telemetry Feeds (UK Elexon BMRS, Denmark Energinet SCADA, Germany Energy-Charts).

Pure Python stdlib implementation with thread-safe TTL caches, per-source fault isolation,
offline mode (`KILNPILOT_OFFLINE=1`), and non-blocking summary access for control-room tickers.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import os
import threading
import time
from typing import Any
import urllib.error
import urllib.request


USER_AGENT = "KilnPilot/1.0"
ELEXON_BASE_URL = "https://data.elexon.co.uk/bmrs/api/v1"
ENERGINET_BASE_URL = "https://api.energidataservice.dk/dataset/PowerSystemRightNow"
ENERGINET_QUERY_URL = f"{ENERGINET_BASE_URL}?limit=20&sort=Minutes1UTC%20DESC"
ENERGY_CHARTS_PUBLIC_POWER_URL = "https://api.energy-charts.info/public_power?country=de"

_BM_UNITS_TTL_S = 86400.0
_ELEXON_FREQ_TTL_S = 15.0
_ELEXON_FUEL_TTL_S = 120.0
_ELEXON_BOALF_TTL_S = 20.0
_ENERGINET_TTL_S = 45.0
_ENERGY_CHARTS_TTL_S = 300.0

_FUELINST_LABELS: dict[str, str] = {
    "CCGT": "Gas Power Plants (CCGT)",
    "WIND": "Wind",
    "NUCLEAR": "Nuclear",
    "BIOMASS": "Biomass Plants",
    "NPSHYD": "Hydro",
    "PS": "Pumped Hydro",
    "OCGT": "Peaking Gas",
    "COAL": "Coal",
    "OIL": "Oil",
    "OTHER": "Other",
}

_BOALF_FUEL_LABELS: dict[str, str] = {
    "CCGT": "Gas (CCGT)",
    "OCGT": "Peaking Gas (OCGT)",
    "BIOMASS": "Biomass",
    "WIND": "Wind",
    "NUCLEAR": "Nuclear",
    "NPSHYD": "Hydro",
    "PS": "Pumped Hydro",
    "COAL": "Coal",
    "OIL": "Oil",
}

_CACHE_LOCK = threading.Lock()
_STREAM_CACHES: dict[str, dict[str, Any]] = {}
_SNAPSHOT_CACHE: dict[str, Any] | None = None

_WARM_LOCK = threading.Lock()
_WARM_STARTED = False


def _is_offline() -> bool:
    return os.environ.get("KILNPILOT_OFFLINE") == "1"


def _normalize_utc_iso(ts_val: Any) -> str:
    if not ts_val:
        return ""
    s = str(ts_val).strip()
    if not s:
        return ""
    if s.endswith("+00:00"):
        return s[:-6] + "Z"
    if len(s) == 19 and "T" in s and not s.endswith("Z"):
        return s + "Z"
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        else:
            dt = dt.astimezone(timezone.utc)
        return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return s


def _hhmm_utc(ts_val: Any) -> str:
    iso = _normalize_utc_iso(ts_val)
    return iso[11:16] if len(iso) >= 16 else ""


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _fetch_json(url: str, timeout_s: float) -> Any:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        raw = resp.read().decode("utf-8")
    return json.loads(raw)


def _get_cached_entry(key: str, ttl_s: float, force: bool = False) -> Any | None:
    if force:
        return None
    now = time.time()
    with _CACHE_LOCK:
        entry = _STREAM_CACHES.get(key)
        if entry is not None and (now - entry["ts"]) < ttl_s:
            return entry["data"]
    return None


def _set_cached_entry(key: str, data: Any) -> None:
    with _CACHE_LOCK:
        _STREAM_CACHES[key] = {"ts": time.time(), "data": data}


def _load_bm_units_index() -> dict[str, dict[str, str]]:
    cached = _get_cached_entry("elexon_bmunits", _BM_UNITS_TTL_S, force=False)
    if cached is not None:
        return cached
    try:
        payload = _fetch_json(f"{ELEXON_BASE_URL}/reference/bmunits/all", timeout_s=10.0)
        rows = payload.get("data", payload) if isinstance(payload, dict) else payload
        if not isinstance(rows, list):
            return {}
        by_ng: dict[str, dict[str, str]] = {}
        by_elexon: dict[str, dict[str, str]] = {}
        for row in rows:
            if not isinstance(row, dict):
                continue
            info = {
                "bmUnitName": str(row.get("bmUnitName") or "").strip(),
                "fuelType": str(row.get("fuelType") or "").strip(),
                "leadPartyName": str(row.get("leadPartyName") or "").strip(),
            }
            ng_id = str(row.get("nationalGridBmUnit") or "").strip()
            ex_id = str(row.get("elexonBmUnit") or "").strip()
            if ng_id:
                by_ng[ng_id] = info
            if ex_id:
                by_elexon[ex_id] = info
        merged = {**by_ng, **by_elexon}
        if merged:
            _set_cached_entry("elexon_bmunits", merged)
        return merged
    except Exception:
        with _CACHE_LOCK:
            entry = _STREAM_CACHES.get("elexon_bmunits")
            if entry is not None:
                return entry["data"]
        return {}


def _parse_elexon_frequency(payload: Any) -> dict[str, Any] | None:
    rows = payload.get("data", payload) if isinstance(payload, dict) else payload
    if not isinstance(rows, list) or not rows:
        return None
    pts: list[tuple[str, float]] = []
    for item in rows:
        if not isinstance(item, dict):
            continue
        t_iso = _normalize_utc_iso(item.get("measurementTime"))
        freq = item.get("frequency")
        if not t_iso or freq is None:
            continue
        pts.append((t_iso, round(_safe_float(freq), 3)))
    if not pts:
        return None

    pts.sort(key=lambda p: p[0])
    latest_time, latest_hz = pts[-1]
    if 49.8 <= latest_hz <= 50.2:
        status = "normal"
    elif 49.5 <= latest_hz <= 50.5:
        status = "watch"
    else:
        status = "alert"

    if len(pts) > 60:
        # Evenly sample 60 chronological points while always preserving the latest point.
        indices = [round(i * (len(pts) - 1) / 59) for i in range(60)]
        sampled = [pts[i] for i in indices]
    else:
        sampled = pts

    return {
        "latest_hz": latest_hz,
        "latest_time": latest_time,
        "status": status,
        "series": [{"t": t[11:16], "hz": hz} for t, hz in sampled],
    }


def _fetch_elexon_frequency(force: bool) -> dict[str, Any] | None:
    cached = _get_cached_entry("elexon_freq", _ELEXON_FREQ_TTL_S, force=force)
    if cached is not None:
        return cached
    now = datetime.now(timezone.utc)
    from_iso = (now - timedelta(minutes=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    to_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    url = f"{ELEXON_BASE_URL}/system/frequency?from={from_iso}&to={to_iso}&format=json"
    parsed = _parse_elexon_frequency(_fetch_json(url, timeout_s=6.0))
    if parsed is not None:
        _set_cached_entry("elexon_freq", parsed)
    return parsed


def _parse_elexon_fuelinst(payload: Any) -> dict[str, Any] | None:
    rows = payload.get("data", payload) if isinstance(payload, dict) else payload
    if not isinstance(rows, list) or not rows:
        return None
    times = [_normalize_utc_iso(r.get("startTime")) for r in rows if isinstance(r, dict) and r.get("startTime")]
    if not times:
        return None
    latest_time = max(times)

    totals_by_code: dict[str, float] = {}
    interconnector_net = 0.0
    for row in rows:
        if not isinstance(row, dict):
            continue
        if _normalize_utc_iso(row.get("startTime")) != latest_time:
            continue
        code = str(row.get("fuelType") or "").strip().upper()
        gen = _safe_float(row.get("generation"))
        if not code:
            continue
        if code.startswith("INT"):
            interconnector_net += gen
        else:
            totals_by_code[code] = totals_by_code.get(code, 0.0) + gen

    raw_items: list[tuple[str, str, int]] = []
    for code, mw_val in totals_by_code.items():
        mw_int = int(round(mw_val))
        if mw_int > 0:
            raw_items.append((code, _FUELINST_LABELS.get(code, code.title()), mw_int))

    int_mw = int(round(interconnector_net))
    if int_mw > 0:
        raw_items.append(("INTERCONNECTOR", "Cross-Border Imports", int_mw))

    if not raw_items:
        return None

    raw_items.sort(key=lambda item: item[2], reverse=True)
    total_mw = sum(item[2] for item in raw_items)
    items = [
        {
            "code": code,
            "label": label,
            "mw": mw_int,
            "pct": round((mw_int / total_mw) * 100.0, 1) if total_mw > 0 else 0.0,
        }
        for code, label, mw_int in raw_items
    ]
    return {
        "latest_time": latest_time,
        "total_mw": total_mw,
        "items": items,
    }


def _fetch_elexon_fuelinst(force: bool) -> dict[str, Any] | None:
    cached = _get_cached_entry("elexon_fuelinst", _ELEXON_FUEL_TTL_S, force=force)
    if cached is not None:
        return cached
    now = datetime.now(timezone.utc)
    from_iso = (now - timedelta(minutes=35)).strftime("%Y-%m-%dT%H:%M:%SZ")
    to_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    url = f"{ELEXON_BASE_URL}/datasets/FUELINST/stream?from={from_iso}&to={to_iso}"
    parsed = _parse_elexon_fuelinst(_fetch_json(url, timeout_s=6.0))
    if parsed is not None:
        _set_cached_entry("elexon_fuelinst", parsed)
    return parsed


def _parse_elexon_boalf(payload: Any, bm_index: dict[str, dict[str, str]]) -> list[dict[str, Any]] | None:
    rows = payload.get("data", payload) if isinstance(payload, dict) else payload
    if not isinstance(rows, list):
        return None
    if not rows:
        return []

    parsed_rows: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        bm_unit = str(row.get("bmUnit") or row.get("nationalGridBmUnit") or "").strip()
        ng_unit = str(row.get("nationalGridBmUnit") or "").strip()
        if not bm_unit:
            continue
        ref = bm_index.get(bm_unit) or bm_index.get(ng_unit) or {}
        plant_name = str(ref.get("bmUnitName") or bm_unit).strip()
        raw_fuel = str(ref.get("fuelType") or "").strip().upper()
        fuel_type = _BOALF_FUEL_LABELS.get(raw_fuel, "Power / Battery Unit")
        operator = str(ref.get("leadPartyName") or "GB Balancing Unit").strip()

        from_mw = round(_safe_float(row.get("levelFrom")), 1)
        to_mw = round(_safe_float(row.get("levelTo")), 1)
        delta_mw = round(to_mw - from_mw, 1)
        if delta_mw > 0.05:
            direction = "RAMP_UP"
        elif delta_mw < -0.05:
            direction = "RAMP_DOWN"
        else:
            direction = "HOLD"

        time_from_iso = _normalize_utc_iso(row.get("timeFrom"))
        time_to_iso = _normalize_utc_iso(row.get("timeTo"))
        time_from = time_from_iso[11:16] if len(time_from_iso) >= 16 else ""
        time_to = time_to_iso[11:16] if len(time_to_iso) >= 16 else ""
        acceptance_iso = _normalize_utc_iso(row.get("acceptanceTime") or row.get("timeFrom"))

        parsed_rows.append(
            {
                "bm_unit": bm_unit,
                "plant_name": plant_name,
                "fuel_type": fuel_type,
                "operator": operator,
                "from_mw": from_mw,
                "to_mw": to_mw,
                "delta_mw": delta_mw,
                "direction": direction,
                "time_from": time_from,
                "time_to": time_to,
                "_time_from_iso": time_from_iso,
                "_acceptance_iso": acceptance_iso,
            }
        )

    interesting = [
        r for r in parsed_rows if abs(r["delta_mw"]) >= 1.0 or max(abs(r["from_mw"]), abs(r["to_mw"])) >= 5.0
    ]
    pool = interesting if interesting else parsed_rows

    dedup: dict[tuple[str, str], dict[str, Any]] = {}
    for row in pool:
        key = (row["bm_unit"], row["time_from"])
        prev = dedup.get(key)
        if prev is None or (row["_acceptance_iso"], abs(row["delta_mw"])) > (
            prev["_acceptance_iso"],
            abs(prev["delta_mw"]),
        ):
            dedup[key] = row

    unique_rows = list(dedup.values())

    def _is_v_unit(r: dict[str, Any]) -> bool:
        return r["bm_unit"].startswith("V__") or r["plant_name"].startswith("V__")

    def _is_human_named(r: dict[str, Any]) -> bool:
        pn = r["plant_name"]
        return bool(pn) and pn != r["bm_unit"] and not pn.startswith(("V__", "2__", "T_", "E_"))

    non_v = [r for r in unique_rows if not _is_v_unit(r)]
    candidates = non_v if non_v else unique_rows

    def _sort_key(r: dict[str, Any]) -> tuple[bool, str, bool, float]:
        return (
            _is_human_named(r),
            r["_time_from_iso"],
            abs(r["delta_mw"]) >= 1.0,
            abs(r["delta_mw"]),
        )

    named_rows = sorted([r for r in candidates if _is_human_named(r)], key=_sort_key, reverse=True)
    other_rows = sorted([r for r in candidates if not _is_human_named(r)], key=_sort_key, reverse=True)
    ordered = (named_rows + other_rows)[:12]

    return [
        {k: v for k, v in row.items() if not k.startswith("_")}
        for row in ordered
    ]


def _fetch_elexon_boalf(force: bool, bm_index: dict[str, dict[str, str]]) -> list[dict[str, Any]] | None:
    cached = _get_cached_entry("elexon_boalf", _ELEXON_BOALF_TTL_S, force=force)
    if cached is not None:
        return cached
    now = datetime.now(timezone.utc)
    from_iso = (now - timedelta(minutes=45)).strftime("%Y-%m-%dT%H:%M:%SZ")
    to_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    url = f"{ELEXON_BASE_URL}/datasets/BOALF/stream?from={from_iso}&to={to_iso}"
    parsed = _parse_elexon_boalf(_fetch_json(url, timeout_s=6.0), bm_index)
    if parsed is not None:
        _set_cached_entry("elexon_boalf", parsed)
    return parsed


def _empty_uk_elexon() -> dict[str, Any]:
    return {
        "live": False,
        "source_name": "UK Elexon Insights (BMRS)",
        "source_url": ELEXON_BASE_URL,
        "cadence": "15 sec frequency · 1 min plant dispatch · 5 min fuel mix",
        "frequency": {
            "latest_hz": 0.0,
            "latest_time": "",
            "status": "offline",
            "series": [],
        },
        "generation_mix": {
            "latest_time": "",
            "total_mw": 0,
            "items": [],
        },
        "plant_dispatch": [],
    }


def _fetch_uk_elexon(force: bool) -> dict[str, Any]:
    out = _empty_uk_elexon()
    freq_res: dict[str, Any] | None = None
    fuel_res: dict[str, Any] | None = None
    boalf_raw_or_cached: dict[str, Any] = {"cached": None, "payload": None}
    bm_index_holder: dict[str, dict[str, dict[str, str]]] = {"idx": {}}

    def _run_bmu() -> None:
        bm_index_holder["idx"] = _load_bm_units_index()

    def _run_freq() -> None:
        nonlocal freq_res
        try:
            freq_res = _fetch_elexon_frequency(force)
        except Exception:
            freq_res = None

    def _run_fuel() -> None:
        nonlocal fuel_res
        try:
            fuel_res = _fetch_elexon_fuelinst(force)
        except Exception:
            fuel_res = None

    def _run_boalf() -> None:
        cached = _get_cached_entry("elexon_boalf", _ELEXON_BOALF_TTL_S, force=force)
        if cached is not None:
            boalf_raw_or_cached["cached"] = cached
            return
        try:
            now = datetime.now(timezone.utc)
            from_iso = (now - timedelta(minutes=45)).strftime("%Y-%m-%dT%H:%M:%SZ")
            to_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
            url = f"{ELEXON_BASE_URL}/datasets/BOALF/stream?from={from_iso}&to={to_iso}"
            boalf_raw_or_cached["payload"] = _fetch_json(url, timeout_s=6.0)
        except Exception:
            boalf_raw_or_cached["payload"] = None

    threads = [
        threading.Thread(target=_run_bmu, daemon=True),
        threading.Thread(target=_run_freq, daemon=True),
        threading.Thread(target=_run_fuel, daemon=True),
        threading.Thread(target=_run_boalf, daemon=True),
    ]
    for th in threads:
        th.start()
    for th in threads:
        th.join(timeout=12.0)

    dispatch_res: list[dict[str, Any]] | None = boalf_raw_or_cached["cached"]
    if dispatch_res is None and boalf_raw_or_cached["payload"] is not None:
        dispatch_res = _parse_elexon_boalf(boalf_raw_or_cached["payload"], bm_index_holder["idx"])
        if dispatch_res is not None:
            _set_cached_entry("elexon_boalf", dispatch_res)

    if freq_res is not None:
        out["frequency"] = freq_res
    if fuel_res is not None:
        out["generation_mix"] = fuel_res
    if dispatch_res is not None:
        out["plant_dispatch"] = dispatch_res

    out["live"] = any(x is not None for x in (freq_res, fuel_res, dispatch_res))
    return out


def _empty_dk_energinet() -> dict[str, Any]:
    return {
        "live": False,
        "source_name": "Denmark Energinet SCADA (PowerSystemRightNow)",
        "source_url": ENERGINET_BASE_URL,
        "cadence": "1 min live SCADA",
        "latest_time": "",
        "central_plants_mw": 0.0,
        "local_chp_mw": 0.0,
        "offshore_wind_mw": 0.0,
        "onshore_wind_mw": 0.0,
        "solar_mw": 0.0,
        "total_generation_mw": 0.0,
        "flow_to_germany_mw": 0.0,
        "co2_g_kwh": 0.0,
        "afrr_mw": 0.0,
        "series": [],
    }


def _parse_dk_energinet(payload: Any) -> dict[str, Any] | None:
    records = payload.get("records") if isinstance(payload, dict) else None
    if not isinstance(records, list) or not records:
        return None
    valid = [r for r in records if isinstance(r, dict) and r.get("Minutes1UTC")]
    if not valid:
        return None
    valid.sort(key=lambda r: _normalize_utc_iso(r.get("Minutes1UTC")))
    window = valid[-20:]
    latest = window[-1]

    central = _safe_float(latest.get("ProductionGe100MW"))
    chp = _safe_float(latest.get("ProductionLt100MW"))
    offshore = _safe_float(latest.get("OffshoreWindPower"))
    onshore = _safe_float(latest.get("OnshoreWindPower"))
    solar = _safe_float(latest.get("SolarPower"))
    total_gen = round(central + chp + offshore + onshore + solar, 1)
    flow_de = round(_safe_float(latest.get("Exchange_DK1_DE")) + _safe_float(latest.get("Exchange_DK2_DE")), 1)
    co2 = round(_safe_float(latest.get("CO2Emission")), 1)
    afrr = round(_safe_float(latest.get("aFRR_ActivatedDK1")) + _safe_float(latest.get("aFRR_ActivatedDK2")), 1)

    series = []
    for rec in window:
        t_hhmm = _hhmm_utc(rec.get("Minutes1UTC"))
        if not t_hhmm:
            continue
        r_central = round(_safe_float(rec.get("ProductionGe100MW")), 1)
        r_chp = round(_safe_float(rec.get("ProductionLt100MW")), 1)
        r_wind_solar = round(
            _safe_float(rec.get("OffshoreWindPower"))
            + _safe_float(rec.get("OnshoreWindPower"))
            + _safe_float(rec.get("SolarPower")),
            1,
        )
        r_co2 = round(_safe_float(rec.get("CO2Emission")), 1)
        series.append(
            {
                "t": t_hhmm,
                "central_mw": r_central,
                "chp_mw": r_chp,
                "wind_solar_mw": r_wind_solar,
                "co2": r_co2,
            }
        )

    out = _empty_dk_energinet()
    out.update(
        {
            "live": True,
            "latest_time": _normalize_utc_iso(latest.get("Minutes1UTC")),
            "central_plants_mw": round(central, 1),
            "local_chp_mw": round(chp, 1),
            "offshore_wind_mw": round(offshore, 1),
            "onshore_wind_mw": round(onshore, 1),
            "solar_mw": round(solar, 1),
            "total_generation_mw": total_gen,
            "flow_to_germany_mw": flow_de,
            "co2_g_kwh": co2,
            "afrr_mw": afrr,
            "series": series,
        }
    )
    return out


def _fetch_dk_energinet(force: bool) -> dict[str, Any]:
    cached = _get_cached_entry("dk_energinet", _ENERGINET_TTL_S, force=force)
    if cached is not None:
        return cached
    try:
        parsed = _parse_dk_energinet(_fetch_json(ENERGINET_QUERY_URL, timeout_s=6.0))
        if parsed is not None:
            _set_cached_entry("dk_energinet", parsed)
            return parsed
    except Exception:
        pass
    return _empty_dk_energinet()


def _empty_de_energy_charts(epex_price_eur_mwh: float, grid_carbon_g_kwh: float) -> dict[str, Any]:
    return {
        "live": False,
        "source_name": "Germany Fraunhofer Energy-Charts & EPEX Spot",
        "source_url": ENERGY_CHARTS_PUBLIC_POWER_URL,
        "cadence": "15 min live generation & power price",
        "latest_time": "",
        "total_mw": 0,
        "renewable_pct": 0.0,
        "epex_price_eur_mwh": round(float(epex_price_eur_mwh), 2),
        "grid_carbon_g_kwh": round(float(grid_carbon_g_kwh), 1),
        "items": [],
    }


def _parse_de_energy_charts(
    payload: Any, epex_price_eur_mwh: float, grid_carbon_g_kwh: float
) -> dict[str, Any] | None:
    if not isinstance(payload, dict):
        return None
    unix_seconds = payload.get("unix_seconds") or []
    prod_types = payload.get("production_types") or []
    if not isinstance(unix_seconds, list) or not isinstance(prod_types, list) or not unix_seconds:
        return None

    series_by_name: dict[str, list[Any]] = {}
    for pt in prod_types:
        if isinstance(pt, dict) and pt.get("name") and isinstance(pt.get("data"), list):
            series_by_name[str(pt["name"])] = pt["data"]
    if not series_by_name:
        return None

    def _val_at(name: str, idx: int) -> float | None:
        arr = series_by_name.get(name)
        if arr is None or idx >= len(arr):
            return None
        v = arr[idx]
        if v is None:
            return None
        return _safe_float(v, default=0.0)

    def _pos(name: str, idx: int) -> float:
        v = _val_at(name, idx)
        return max(0.0, v) if v is not None else 0.0

    def _compute_at(idx: int) -> tuple[dict[str, float], float, float, bool]:
        wind_mw = _pos("Wind offshore", idx) + _pos("Wind onshore", idx) + _pos("Wind", idx)
        solar_mw = _pos("Solar", idx)
        gas_mw = _pos("Fossil gas", idx)
        lignite_mw = _pos("Fossil brown coal / lignite", idx)
        hard_coal_mw = _pos("Fossil hard coal", idx)
        biomass_mw = _pos("Biomass", idx)
        hydro_mw = _pos("Hydro Run-of-River", idx) + _pos("Hydro water reservoir", idx)
        geo_mw = _pos("Geothermal", idx)
        other_mw = (
            _pos("Waste", idx)
            + _pos("Fossil oil", idx)
            + _pos("Oil", idx)
            + _pos("Fossil coal-derived gas", idx)
            + _pos("Others", idx)
            + geo_mw
        )
        groups = {
            "Wind": wind_mw,
            "Solar": solar_mw,
            "Gas": gas_mw,
            "Lignite": lignite_mw,
            "Hard Coal": hard_coal_mw,
            "Biomass": biomass_mw,
            "Hydro": hydro_mw,
            "Other": other_mw,
        }
        core_present = [
            n
            for n in ("Wind onshore", "Solar", "Fossil gas", "Fossil brown coal / lignite", "Biomass")
            if n in series_by_name
        ]
        core_complete = all(_val_at(n, idx) is not None for n in core_present)
        total = sum(v for v in groups.values() if v > 0.0)
        renewable = wind_mw + solar_mw + biomass_mw + hydro_mw + geo_mw
        return groups, total, renewable, core_complete

    chosen_idx: int | None = None
    fallback_idx: int | None = None
    for idx in range(len(unix_seconds) - 1, -1, -1):
        groups, total, renewable, core_complete = _compute_at(idx)
        if total > 0.0:
            if fallback_idx is None:
                fallback_idx = idx
            if core_complete:
                chosen_idx = idx
                break

    use_idx = chosen_idx if chosen_idx is not None else fallback_idx
    if use_idx is None:
        return None

    groups, _, renewable_mw, _ = _compute_at(use_idx)
    positive_groups = [(label, int(round(mw))) for label, mw in groups.items() if int(round(mw)) > 0]
    if not positive_groups:
        return None

    positive_groups.sort(key=lambda item: item[1], reverse=True)
    total_mw = sum(mw for _, mw in positive_groups)
    renewable_pct = round((renewable_mw / total_mw) * 100.0, 1) if total_mw > 0 else 0.0
    latest_time = datetime.fromtimestamp(float(unix_seconds[use_idx]), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    return {
        "live": True,
        "source_name": "Germany Fraunhofer Energy-Charts & EPEX Spot",
        "source_url": ENERGY_CHARTS_PUBLIC_POWER_URL,
        "cadence": "15 min live generation & power price",
        "latest_time": latest_time,
        "total_mw": total_mw,
        "renewable_pct": renewable_pct,
        "epex_price_eur_mwh": round(float(epex_price_eur_mwh), 2),
        "grid_carbon_g_kwh": round(float(grid_carbon_g_kwh), 1),
        "items": [
            {
                "label": label,
                "mw": mw_int,
                "pct": round((mw_int / total_mw) * 100.0, 1) if total_mw > 0 else 0.0,
            }
            for label, mw_int in positive_groups
        ],
    }


def _fetch_de_energy_charts(
    epex_price_eur_mwh: float, grid_carbon_g_kwh: float, force: bool
) -> dict[str, Any]:
    cached = _get_cached_entry("de_energy_charts", _ENERGY_CHARTS_TTL_S, force=force)
    if cached is not None:
        res = dict(cached)
        res["epex_price_eur_mwh"] = round(float(epex_price_eur_mwh), 2)
        res["grid_carbon_g_kwh"] = round(float(grid_carbon_g_kwh), 1)
        return res
    try:
        parsed = _parse_de_energy_charts(
            _fetch_json(ENERGY_CHARTS_PUBLIC_POWER_URL, timeout_s=6.0),
            epex_price_eur_mwh=epex_price_eur_mwh,
            grid_carbon_g_kwh=grid_carbon_g_kwh,
        )
        if parsed is not None:
            _set_cached_entry("de_energy_charts", parsed)
            return parsed
    except Exception:
        pass
    return _empty_de_energy_charts(epex_price_eur_mwh, grid_carbon_g_kwh)


def get_live_telemetry_snapshot(
    epex_price_eur_mwh: float,
    grid_carbon_g_kwh: float,
    force: bool = False,
) -> dict[str, Any]:
    """Fetch or return cached live UK/DK/DE grid telemetry without raising unhandled exceptions."""
    fetched_at_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if _is_offline():
        return {
            "fetched_at_utc": fetched_at_utc,
            "live_source_count": 0,
            "total_source_count": 3,
            "uk_elexon": _empty_uk_elexon(),
            "dk_energinet": _empty_dk_energinet(),
            "de_energy_charts": _empty_de_energy_charts(epex_price_eur_mwh, grid_carbon_g_kwh),
        }

    results: dict[str, dict[str, Any]] = {}

    def _run_uk() -> None:
        try:
            results["uk"] = _fetch_uk_elexon(force=force)
        except Exception:
            results["uk"] = _empty_uk_elexon()

    def _run_dk() -> None:
        try:
            results["dk"] = _fetch_dk_energinet(force=force)
        except Exception:
            results["dk"] = _empty_dk_energinet()

    def _run_de() -> None:
        try:
            results["de"] = _fetch_de_energy_charts(
                epex_price_eur_mwh=epex_price_eur_mwh,
                grid_carbon_g_kwh=grid_carbon_g_kwh,
                force=force,
            )
        except Exception:
            results["de"] = _empty_de_energy_charts(epex_price_eur_mwh, grid_carbon_g_kwh)

    threads = [
        threading.Thread(target=_run_uk, daemon=True),
        threading.Thread(target=_run_dk, daemon=True),
        threading.Thread(target=_run_de, daemon=True),
    ]
    for th in threads:
        th.start()
    for th in threads:
        th.join(timeout=14.0)

    uk = results.get("uk") or _empty_uk_elexon()
    dk = results.get("dk") or _empty_dk_energinet()
    de = results.get("de") or _empty_de_energy_charts(epex_price_eur_mwh, grid_carbon_g_kwh)
    live_count = sum(1 for src in (uk, dk, de) if src.get("live"))

    snapshot = {
        "fetched_at_utc": fetched_at_utc,
        "live_source_count": live_count,
        "total_source_count": 3,
        "uk_elexon": uk,
        "dk_energinet": dk,
        "de_energy_charts": de,
    }
    if live_count > 0:
        global _SNAPSHOT_CACHE
        with _CACHE_LOCK:
            _SNAPSHOT_CACHE = snapshot
    return snapshot


def get_cached_live_snapshot() -> dict[str, Any] | None:
    """Strictly non-blocking access to the latest cached full telemetry snapshot, if available."""
    with _CACHE_LOCK:
        return _SNAPSHOT_CACHE


def get_cached_live_summary() -> dict[str, Any] | None:
    """Strictly non-blocking compact live grid summary for control-room ticker headers."""
    with _CACHE_LOCK:
        snap = _SNAPSHOT_CACHE
    if snap is None:
        return None
    uk = snap.get("uk_elexon") or {}
    dk = snap.get("dk_energinet") or {}
    de = snap.get("de_energy_charts") or {}
    freq = uk.get("frequency") or {}
    return {
        "uk_hz": freq.get("latest_hz") if uk.get("live") else None,
        "dk_plants_mw": dk.get("central_plants_mw") if dk.get("live") else None,
        "dk_co2_g_kwh": dk.get("co2_g_kwh") if dk.get("live") else None,
        "de_price_eur_mwh": de.get("epex_price_eur_mwh") if de.get("live") else None,
        "live_count": int(snap.get("live_source_count", 0)),
        "fetched_at_utc": snap.get("fetched_at_utc", ""),
    }


def warm_live_telemetry_async(epex_price: float, grid_carbon: float) -> None:
    """Trigger one non-blocking background telemetry warm-up on server startup."""
    global _WARM_STARTED
    if _is_offline():
        return
    with _WARM_LOCK:
        if _WARM_STARTED:
            return
        _WARM_STARTED = True

    def _worker() -> None:
        try:
            get_live_telemetry_snapshot(epex_price, grid_carbon, force=False)
        except Exception:
            pass

    threading.Thread(target=_worker, daemon=True, name="kilnpilot-telemetry-warm").start()


def _reset_caches_for_tests() -> None:
    """Clear in-memory telemetry caches for deterministic unit tests."""
    global _SNAPSHOT_CACHE, _WARM_STARTED
    with _CACHE_LOCK:
        _STREAM_CACHES.clear()
        _SNAPSHOT_CACHE = None
    with _WARM_LOCK:
        _WARM_STARTED = False
