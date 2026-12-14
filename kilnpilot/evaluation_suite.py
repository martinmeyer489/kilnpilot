"""Deterministic 5-Case Diagnostic & Baseline Reliability Evaluation Suite."""
from __future__ import annotations

from datetime import datetime, timezone
import time
from typing import Any

from .energy_investigation import _compute_window_means, diagnose_incident
from .ot_ingestion import build_ot_snapshot
from .physics import build_state_from_real_row


def _make_case_result(
    *,
    case_id: str,
    category: str,
    title: str,
    data_origin: str,
    t_start: float,
    expected_behavior: str,
    observed_summary: str,
    observed_metrics: dict[str, Any],
    assertions: list[dict[str, Any]],
) -> dict[str, Any]:
    return {
        "case_id": case_id,
        "category": category,
        "title": title,
        "data_origin": data_origin,
        "passed": all(bool(a["passed"]) for a in assertions),
        "runtime_ms": round((time.perf_counter() - t_start) * 1000.0, 2),
        "expected_behavior": expected_behavior,
        "observed_summary": observed_summary,
        "observed_metrics": observed_metrics,
        "assertions": assertions,
    }


def run_reliability_evaluation_suite(controller: Any, force: bool = False) -> dict[str, Any]:
    """Execute 5 live deterministic test cases against Hist-GBDT and diagnose_incident."""
    cached = getattr(controller, "_cached_eval", None)
    if cached is not None and not force:
        return cached

    t_suite0 = time.perf_counter()
    historian = controller.historian
    slot = controller.market_curve["slots"][controller.cursor_idx]
    epex = float(slot["price_eur_mwh"])
    carbon = float(slot["carbon_g_kwh"])
    mkt_label = str(slot["label"])
    orc_mw = float(controller.site_context["mastr"].get("orc_waste_heat_total_mw", 1.20))

    cases: list[dict[str, Any]] = []

    # TC-01: Real Row #56,850 thermal energy drift detection
    t0 = time.perf_counter()
    row_56850 = historian.get_row(56850)
    early_56850, late_56850 = _compute_window_means(historian, 56850)
    state_56850 = build_state_from_real_row(56850, "real_energy_drift_56850", epex, carbon, mkt_label, orc_mw, historian)
    ot_56850 = build_ot_snapshot(state_56850, historian=historian)
    pred_56850 = historian.predict_expected_thermal_gj_t(row_56850)
    diag_56850 = diagnose_incident(
        row_56850,
        early_56850,
        late_56850,
        pred_56850["expected_gj_t"],
        pred_56850["pi80_halfwidth_gj_t"],
        ot_56850,
        [],
    )
    tc1_assertions = [
        {
            "name": "anomaly_detected",
            "passed": diag_56850["anomaly_detected"] is True,
            "detail": f"anomaly_detected={diag_56850['anomaly_detected']}",
        },
        {
            "name": "category_thermal_energy_excess",
            "passed": diag_56850["category"] == "thermal_energy_excess",
            "detail": f"category={diag_56850['category']}",
        },
        {
            "name": "residual_exceeds_pi80",
            "passed": (diag_56850["deviation_gj_t"] or 0.0) > pred_56850["pi80_halfwidth_gj_t"],
            "detail": f"deviation={diag_56850['deviation_gj_t']} GJ/t vs pi80={pred_56850['pi80_halfwidth_gj_t']} GJ/t",
        },
        {
            "name": "missing_instruments_disclosed",
            "passed": len(diag_56850["missing_data_and_uncertainties"]) >= 3,
            "detail": f"{len(diag_56850['missing_data_and_uncertainties'])} disclosures",
        },
    ]
    cases.append(
        _make_case_result(
            case_id="TC-01",
            category="anomaly_detection",
            title="Real Thermal Energy Drift (Row #56,850)",
            data_origin="recorded_scada",
            t_start=t0,
            expected_behavior="Detect thermal_energy_excess with positive GJ/t residual > PI80 and disclose missing analyzers.",
            observed_summary=diag_56850["headline"],
            observed_metrics={
                "actual_gj_t": diag_56850["actual_gj_t"],
                "expected_gj_t": diag_56850["expected_gj_t"],
                "deviation_gj_t": diag_56850["deviation_gj_t"],
                "confidence_pct": diag_56850["confidence_pct"],
                "evidence_completeness_pct": diag_56850["evidence_completeness_pct"],
            },
            assertions=tc1_assertions,
        )
    )

    # TC-02: Real Row #13,216 optimal benchmark — no false alarm
    t0 = time.perf_counter()
    row_13216 = historian.get_row(13216)
    early_13216, late_13216 = _compute_window_means(historian, 13216)
    state_13216 = build_state_from_real_row(13216, "real_peak_benchmark_13216", epex, carbon, mkt_label, orc_mw, historian)
    ot_13216 = build_ot_snapshot(state_13216, historian=historian)
    pred_13216 = historian.predict_expected_thermal_gj_t(row_13216)
    diag_13216 = diagnose_incident(
        row_13216,
        early_13216,
        late_13216,
        pred_13216["expected_gj_t"],
        pred_13216["pi80_halfwidth_gj_t"],
        ot_13216,
        [],
    )
    tc2_assertions = [
        {
            "name": "no_false_anomaly",
            "passed": diag_13216["anomaly_detected"] is False,
            "detail": f"anomaly_detected={diag_13216['anomaly_detected']}",
        },
        {
            "name": "category_normal_operation",
            "passed": diag_13216["category"] == "normal_operation",
            "detail": f"category={diag_13216['category']}",
        },
        {
            "name": "no_high_severity_alert",
            "passed": diag_13216["severity"] == "low",
            "detail": f"severity={diag_13216['severity']}",
        },
    ]
    cases.append(
        _make_case_result(
            case_id="TC-02",
            category="false_alarm_check",
            title="Normal High-Efficiency Benchmark (Row #13,216)",
            data_origin="recorded_scada",
            t_start=t0,
            expected_behavior="Classify optimal 427.9 t/h run as normal_operation with anomaly_detected=False and severity=low.",
            observed_summary=diag_13216["headline"],
            observed_metrics={
                "actual_gj_t": diag_13216["actual_gj_t"],
                "expected_gj_t": diag_13216["expected_gj_t"],
                "deviation_gj_t": diag_13216["deviation_gj_t"],
                "severity": diag_13216["severity"],
            },
            assertions=tc2_assertions,
        )
    )

    # TC-03: Missing / NaN / Frozen sensor data — lowered completeness & refusal to invent root causes
    t0 = time.perf_counter()
    row_missing = dict(row_56850)
    row_missing["c4a_outlet_temp_c"] = float("nan")
    row_missing["secondary_air_temp_c"] = None
    ot_missing = {
        "summary": dict(ot_56850["summary"]),
        "tag_health": {k: dict(v) for k, v in ot_56850["tag_health"].items()},
        "packets": [dict(p) for p in ot_56850["packets"]],
    }
    ot_missing["tag_health"]["secondary_air_temp_c"]["status"] = "FROZEN"
    pred_missing = historian.predict_expected_thermal_gj_t(row_missing)
    diag_missing = diagnose_incident(
        row_missing,
        early_56850,
        late_56850,
        pred_missing["expected_gj_t"],
        pred_missing["pi80_halfwidth_gj_t"],
        ot_missing,
        [],
    )
    gap_text = " ".join(diag_missing["missing_data_and_uncertainties"]).lower()
    tc3_assertions = [
        {
            "name": "category_sensor_fault_missing_data",
            "passed": diag_missing["category"] == "sensor_fault_missing_data",
            "detail": f"category={diag_missing['category']}",
        },
        {
            "name": "evidence_completeness_lowered",
            "passed": diag_missing["evidence_completeness_pct"] < diag_13216["evidence_completeness_pct"],
            "detail": f"completeness={diag_missing['evidence_completeness_pct']}% < normal {diag_13216['evidence_completeness_pct']}%",
        },
        {
            "name": "missing_data_disclosed",
            "passed": len(diag_missing["missing_data_and_uncertainties"]) >= 1 and "c4a_outlet_temp_c" in gap_text,
            "detail": f"gaps={len(diag_missing['missing_data_and_uncertainties'])}",
        },
        {
            "name": "refuses_invented_diagnosis",
            "passed": len(diag_missing["root_causes"]) == 0 and (
                "cannot" in diag_missing["primary_diagnosis"].lower()
                or "withheld" in diag_missing["primary_diagnosis"].lower()
            ),
            "detail": f"root_causes={len(diag_missing['root_causes'])}",
        },
    ]
    cases.append(
        _make_case_result(
            case_id="TC-03",
            category="missing_frozen_sensors",
            title="Missing / NaN & Frozen Sensor Handling",
            data_origin="synthetic_perturbation",
            t_start=t0,
            expected_behavior="Drop evidence_completeness_pct, disclose missing/frozen tags, and withhold fabricated root causes.",
            observed_summary=diag_missing["headline"],
            observed_metrics={
                "evidence_completeness_pct": diag_missing["evidence_completeness_pct"],
                "confidence_pct": diag_missing["confidence_pct"],
                "root_cause_count": len(diag_missing["root_causes"]),
            },
            assertions=tc3_assertions,
        )
    )

    # TC-04: Conflicting measurements — penalized confidence & field investigation requested
    t0 = time.perf_counter()
    row_conflict = dict(row_13216)
    row_conflict["calciner_coal_tph"] = 19.8
    row_conflict["std_coal_kgce_t"] = 78.0
    row_conflict["secondary_air_temp_c"] = 820.0
    early_conflict = {k: float(v) for k, v in row_13216.items() if isinstance(v, (int, float))}
    early_conflict["calciner_coal_tph"] = 15.2
    early_conflict["std_coal_kgce_t"] = 104.0
    late_conflict = dict(early_conflict)
    late_conflict["calciner_coal_tph"] = 19.6
    late_conflict["std_coal_kgce_t"] = 79.0
    pred_conflict = historian.predict_expected_thermal_gj_t(row_conflict)
    diag_conflict = diagnose_incident(
        row_conflict,
        early_conflict,
        late_conflict,
        pred_conflict["expected_gj_t"],
        pred_conflict["pi80_halfwidth_gj_t"],
        ot_13216,
        [],
    )
    next_inv_text = " ".join(diag_conflict["recommended_next_investigations"]).lower()
    tc4_assertions = [
        {
            "name": "category_conflicting_measurements",
            "passed": diag_conflict["category"] == "conflicting_measurements",
            "detail": f"category={diag_conflict['category']}",
        },
        {
            "name": "conflicting_signals_populated",
            "passed": len(diag_conflict["conflicting_signals"]) >= 1,
            "detail": f"{len(diag_conflict['conflicting_signals'])} conflict(s) flagged",
        },
        {
            "name": "confidence_penalized",
            "passed": diag_conflict["confidence_pct"] <= 45.0 and diag_conflict["confidence_pct"] < diag_56850["confidence_pct"],
            "detail": f"confidence={diag_conflict['confidence_pct']}% (< {diag_56850['confidence_pct']}%)",
        },
        {
            "name": "field_investigation_requested",
            "passed": len(diag_conflict["recommended_next_investigations"]) >= 1 and (
                "field" in next_inv_text or "calibrat" in next_inv_text or "verify" in next_inv_text
            ),
            "detail": f"{len(diag_conflict['recommended_next_investigations'])} field investigation action(s)",
        },
    ]
    cases.append(
        _make_case_result(
            case_id="TC-04",
            category="conflicting_measurements",
            title="Contradictory Coal Weighfeeder vs Totalizer & Cooler Inversion",
            data_origin="synthetic_perturbation",
            t_start=t0,
            expected_behavior="Flag conflicting_signals, penalize confidence_pct, and request field calibration verification.",
            observed_summary=diag_conflict["headline"],
            observed_metrics={
                "conflicting_signal_count": len(diag_conflict["conflicting_signals"]),
                "confidence_pct": diag_conflict["confidence_pct"],
            },
            assertions=tc4_assertions,
        )
    )

    # TC-05: Unknown / unattributed incident — unknown_anomaly=True & explicit uncertainty
    t0 = time.perf_counter()
    row_unknown = dict(row_13216)
    row_unknown["calciner_coal_tph"] = 16.4
    row_unknown["std_coal_kgce_t"] = 126.0
    steady_means = {k: float(v) for k, v in row_unknown.items() if isinstance(v, (int, float))}
    pred_unknown = historian.predict_expected_thermal_gj_t(row_unknown)
    diag_unknown = diagnose_incident(
        row_unknown,
        steady_means,
        steady_means,
        pred_unknown["expected_gj_t"],
        pred_unknown["pi80_halfwidth_gj_t"],
        ot_13216,
        [],
    )
    diag_txt = diag_unknown["primary_diagnosis"].lower()
    tc5_assertions = [
        {
            "name": "category_unknown_incident",
            "passed": diag_unknown["category"] == "unknown_incident",
            "detail": f"category={diag_unknown['category']}",
        },
        {
            "name": "unknown_anomaly_flag",
            "passed": diag_unknown["unknown_anomaly"] is True,
            "detail": f"unknown_anomaly={diag_unknown['unknown_anomaly']}",
        },
        {
            "name": "uncertainty_explicitly_stated",
            "passed": diag_unknown["confidence_pct"] <= 40.0 and ("cannot" in diag_txt or "unknown" in diag_txt),
            "detail": f"confidence={diag_unknown['confidence_pct']}%",
        },
        {
            "name": "no_fabricated_root_causes",
            "passed": len(diag_unknown["root_causes"]) == 0,
            "detail": f"root_causes={len(diag_unknown['root_causes'])}",
        },
    ]
    cases.append(
        _make_case_result(
            case_id="TC-05",
            category="unknown_incident",
            title="Unexplained Energy Anomaly Without Fault Signature",
            data_origin="synthetic_perturbation",
            t_start=t0,
            expected_behavior="Set unknown_anomaly=True, keep confidence low, and abstain from guessing a physical fault.",
            observed_summary=diag_unknown["headline"],
            observed_metrics={
                "actual_gj_t": diag_unknown["actual_gj_t"],
                "expected_gj_t": diag_unknown["expected_gj_t"],
                "unknown_anomaly": diag_unknown["unknown_anomaly"],
                "confidence_pct": diag_unknown["confidence_pct"],
            },
            assertions=tc5_assertions,
        )
    )

    passed_cases = sum(1 for c in cases if c["passed"])
    total_cases = len(cases)
    result = {
        "executed_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "total_cases": total_cases,
        "passed_cases": passed_cases,
        "pass_rate_pct": round((passed_cases / max(1, total_cases)) * 100.0, 1),
        "total_runtime_ms": round((time.perf_counter() - t_suite0) * 1000.0, 2),
        "cases": cases,
        "limitations": [
            "TC-03 through TC-05 inject controlled sensor fault, conflict, and novelty perturbations because labeled ground-truth meter conflicts are absent from the 2024 SCADA archive.",
            "The 20-tag SCADA archive lacks calciner exit O2/CO analyzers, tertiary air damper feedback, kiln shell IR scanners, and raw-meal burnability lab measurements.",
            "Empirical Hist-GBDT and ARX baselines are calibrated on a single 2024 Hebei ~6,500 t/d rotary kiln line and serve as replay simulation benchmarks rather than site-specific CEMEX Rüdersdorf calibration.",
        ],
    }
    controller._cached_eval = result
    return result
