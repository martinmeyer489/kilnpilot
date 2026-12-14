import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EvaluationCase,
  EvaluationPayload,
  ModelComparisonEntry,
  ModelEvaluationPayload,
  ModelValidationMetric,
} from "./types";

export interface ReliabilityPanelProps {
  modelEvaluation?: ModelEvaluationPayload | null;
  modelValidation?: Record<string, ModelValidationMetric> | null;
  kilnEligibleActiveRows?: number;
  kilnSampledModelRows?: number;
}

interface NormalizedBenchmarkRow {
  model: string;
  mae: number | null;
  rmse: number | null;
  r2: number | null;
  pi80: number | null;
  pi80Coverage: number | null;
  note: string;
  isWinner: boolean;
}

const ARX_LABELS: Record<string, string> = {
  thermal_energy_gbdt: "Specific Thermal Energy Baseline (Hist-GBDT, GJ/t)",
  thermal_energy_gj_t: "Specific Thermal Energy Baseline (GJ/t)",
  thermal_gj_t: "Specific Thermal Energy Baseline (GJ/t)",
  fcao_arx60: "Free Lime 60-min ARX (True Assay Horizon)",
  fcao_arx15: "Free Lime 15-min ARX",
  inlet_arx15: "Kiln Inlet Temp 15-min ARX",
  inlet_arx60: "Kiln Inlet Temp 60-min ARX",
  draft_arx15: "Kiln Hood Draft 15-min ARX",
  draft_arx60: "Kiln Hood Draft 60-min ARX",
  soft_secondary_air_c: "Secondary Air Soft Sensor",
  soft_unit_power_kwh_t: "Unit Power Soft Sensor",
  soft_std_coal_kgce_t: "Specific Coal Soft Sensor",
};

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function asNumOrNull(v: unknown): number | null {
  return isFiniteNum(v) ? v : null;
}

function fmtMetric(v: number | null | undefined, digits = 3): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 100) return v.toFixed(1);
  if (abs >= 10) return v.toFixed(2);
  return v.toFixed(digits);
}

function fmtCoverage(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const pct = v <= 1.0 ? v * 100 : v;
  return `${pct.toFixed(1)}%`;
}

function r2StatusClass(r2: number | null | undefined): string {
  if (r2 === null || r2 === undefined || !Number.isFinite(r2)) {
    return "status-pill status-slate";
  }
  if (r2 >= 0.55) return "status-pill status-teal";
  if (r2 >= 0.0) return "status-pill status-blue";
  return "status-pill status-crimson";
}

function originPillClass(origin: string): string {
  const s = (origin || "").toLowerCase();
  if (s.includes("synth") || s.includes("inject") || s.includes("sim")) {
    return "origin-pill origin-simulated";
  }
  if (s.includes("real") || s.includes("scada")) {
    return "origin-pill origin-measured";
  }
  return "origin-pill origin-calculated";
}

function toBenchmarkRow(
  raw: Record<string, unknown>,
  fallbackName = "Model",
): NormalizedBenchmarkRow {
  const model = String(raw.model ?? raw.name ?? raw.model_name ?? fallbackName);
  const mae = asNumOrNull(raw.mae ?? raw.test_mae ?? raw.cv_mae);
  const rmse = asNumOrNull(raw.rmse ?? raw.test_rmse ?? raw.cv_rmse);
  const r2 = asNumOrNull(raw.r2 ?? raw.test_r2 ?? raw.cv_r2 ?? raw.unfloored_r2);
  const pi80 = asNumOrNull(raw.pi80_halfwidth ?? raw.pi80 ?? raw.pi80_gj_t);
  const pi80Coverage = asNumOrNull(
    raw.pi80_empirical_coverage ?? raw.pi80_coverage ?? raw.coverage_80,
  );
  const note = String(raw.note ?? raw.modeling_note ?? raw.description ?? "");
  const isWinner =
    Boolean(raw.selected) ||
    Boolean(raw.is_primary) ||
    model.toLowerCase().includes("hist-gbdt") ||
    model.toLowerCase().includes("hist_gbdt");
  return {
    model,
    mae,
    rmse,
    r2,
    pi80,
    pi80Coverage,
    note,
    isWinner,
  };
}

function extractBenchmarkRows(
  modelEvaluation?: ModelEvaluationPayload | null,
  modelValidation?: Record<string, ModelValidationMetric> | null,
): NormalizedBenchmarkRow[] {
  const rows: NormalizedBenchmarkRow[] = [];

  if (modelEvaluation && typeof modelEvaluation === "object") {
    const evalObj = modelEvaluation as Record<string, unknown>;

    // Check common list containers for thermal baseline comparison
    const candidateArrays: unknown[] = [
      evalObj.thermal_energy_models,
      evalObj.thermal_models,
      evalObj.thermal_comparison,
      evalObj.energy_models,
      evalObj.baseline_comparison,
      evalObj.model_comparison,
      evalObj.benchmarks,
    ];

    // Also inspect nested thermal object if present
    for (const nestedKey of [
      "thermal_energy",
      "thermal_baseline",
      "energy_baseline",
      "thermal_energy_gj_t",
      "energy_model",
    ]) {
      const nested = evalObj[nestedKey];
      if (nested && typeof nested === "object") {
        if (Array.isArray(nested)) {
          candidateArrays.push(nested);
        } else {
          const nObj = nested as Record<string, unknown>;
          candidateArrays.push(
            nObj.model_comparison,
            nObj.models,
            nObj.comparison,
            nObj.benchmarks,
          );
          // Map of named models like { "Train-Mean": {...}, "Std-Ridge": {...}, "Hist-GBDT": {...} }
          for (const [k, v] of Object.entries(nObj)) {
            if (
              v &&
              typeof v === "object" &&
              !Array.isArray(v) &&
              ("mae" in v || "test_mae" in v || "r2" in v || "test_r2" in v)
            ) {
              rows.push(toBenchmarkRow(v as Record<string, unknown>, k));
            }
          }
        }
      }
    }

    for (const arr of candidateArrays) {
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item === "object") {
            rows.push(toBenchmarkRow(item as Record<string, unknown>));
          }
        }
      }
    }

    // Check top-level entries for Train-Mean / Std-Ridge / Hist-GBDT
    if (rows.length === 0) {
      for (const [k, v] of Object.entries(evalObj)) {
        if (
          v &&
          typeof v === "object" &&
          !Array.isArray(v) &&
          (k.toLowerCase().includes("mean") ||
            k.toLowerCase().includes("ridge") ||
            k.toLowerCase().includes("gbdt") ||
            k.toLowerCase().includes("thermal"))
        ) {
          const rec = v as Record<string, unknown>;
          if (Array.isArray(rec.model_comparison)) {
            for (const cmp of rec.model_comparison) {
              if (cmp && typeof cmp === "object") {
                rows.push(toBenchmarkRow(cmp as Record<string, unknown>));
              }
            }
          } else if ("mae" in rec || "test_mae" in rec || "r2" in rec || "test_r2" in rec) {
            rows.push(toBenchmarkRow(rec, k));
          }
        }
      }
    }
  }

  // Fallback check inside modelValidation if thermal energy metric has model_comparison
  if (rows.length === 0 && modelValidation) {
    for (const [key, metric] of Object.entries(modelValidation)) {
      if (
        (key.includes("thermal") || key.includes("energy") || key.includes("gj")) &&
        Array.isArray(metric?.model_comparison)
      ) {
        for (const cmp of metric.model_comparison) {
          rows.push(toBenchmarkRow(cmp as unknown as Record<string, unknown>));
        }
      }
    }
  }

  // Deduplicate by model name preserving order
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = r.model.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function extractValidationRecords(
  modelEvaluation?: ModelEvaluationPayload | null,
  modelValidation?: Record<string, ModelValidationMetric> | null,
): Array<[string, ModelValidationMetric]> {
  const merged: Record<string, ModelValidationMetric> = {
    ...(modelValidation ?? {}),
  };

  if (modelEvaluation && typeof modelEvaluation === "object") {
    const evalObj = modelEvaluation as Record<string, unknown>;
    const candidateMaps = [
      evalObj.arx_and_soft_sensors,
      evalObj.arx_models,
      evalObj.soft_sensors,
      evalObj.model_validation,
      evalObj.models,
    ];
    for (const m of candidateMaps) {
      if (m && typeof m === "object" && !Array.isArray(m)) {
        for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
          if (
            v &&
            typeof v === "object" &&
            ("test_mae" in v || "mae" in v || "test_r2" in v || "r2" in v)
          ) {
            const raw = v as Record<string, unknown>;
            merged[k] = {
              train_rows: safeInt(raw.train_rows),
              test_rows: safeInt(raw.test_rows),
              cv_folds: isFiniteNum(raw.cv_folds) ? raw.cv_folds : undefined,
              purge_gap_min: isFiniteNum(raw.purge_gap_min)
                ? raw.purge_gap_min
                : undefined,
              horizon_min: isFiniteNum(raw.horizon_min) ? raw.horizon_min : undefined,
              eligible_rows: isFiniteNum(raw.eligible_rows)
                ? raw.eligible_rows
                : undefined,
              sampled_rows: isFiniteNum(raw.sampled_rows)
                ? raw.sampled_rows
                : undefined,
              test_mae: Number(raw.test_mae ?? raw.mae ?? 0),
              test_rmse: Number(raw.test_rmse ?? raw.rmse ?? 0),
              test_r2: Number(raw.test_r2 ?? raw.r2 ?? 0),
              baseline_type:
                typeof raw.baseline_type === "string" ? raw.baseline_type : undefined,
              persistence_mae: asNumOrNull(raw.persistence_mae),
              persistence_r2: asNumOrNull(raw.persistence_r2),
              mean_baseline_mae: asNumOrNull(raw.mean_baseline_mae),
              mean_baseline_r2: asNumOrNull(raw.mean_baseline_r2),
              pi80_halfwidth: asNumOrNull(raw.pi80_halfwidth ?? raw.pi80) ?? undefined,
              pi80_empirical_coverage:
                asNumOrNull(raw.pi80_empirical_coverage ?? raw.pi80_coverage) ??
                undefined,
              model_comparison: Array.isArray(raw.model_comparison)
                ? (raw.model_comparison as ModelComparisonEntry[])
                : undefined,
              modeling_note:
                typeof raw.modeling_note === "string"
                  ? raw.modeling_note
                  : typeof raw.note === "string"
                    ? raw.note
                    : undefined,
            };
          }
        }
      }
    }
  }

  const entries = Object.entries(merged);
  entries.sort(([a], [b]) => {
    if (a.includes("thermal")) return -1;
    if (b.includes("thermal")) return 1;
    if (a === "fcao_arx60") return -1;
    if (b === "fcao_arx60") return 1;
    return a.localeCompare(b);
  });
  return entries;
}

function safeInt(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0;
}

function formatMetricScalar(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "—";
    if (Number.isInteger(v)) return v.toLocaleString();
    return Math.abs(v) >= 10 ? v.toFixed(2) : v.toFixed(3);
  }
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

export const ReliabilityPanel: React.FC<ReliabilityPanelProps> = ({
  modelEvaluation,
  modelValidation,
  kilnEligibleActiveRows,
  kilnSampledModelRows,
}) => {
  const [evaluation, setEvaluation] = useState<EvaluationPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [rerunning, setRerunning] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedCases, setExpandedCases] = useState<Record<string, boolean>>({});
  const [showRawJson, setShowRawJson] = useState<Record<string, boolean>>({});
  const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>({});

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchEvaluation = useCallback(async (rerun: boolean) => {
    if (rerun) {
      setRerunning(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const url = rerun ? "/api/evaluation?rerun=1" : "/api/evaluation";
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const payload = (await res.json()) as EvaluationPayload;
      if (!mountedRef.current) return;
      setEvaluation(payload);
      // Collapse passing cases by default so results scan visually in 1 screen; expand any failure
      const initialExpand: Record<string, boolean> = {};
      (payload.cases ?? []).forEach((c) => {
        if (!c.passed) {
          initialExpand[c.case_id] = true;
        }
      });
      setExpandedCases(initialExpand);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load evaluation benchmark suite",
      );
    } finally {
      if (mountedRef.current) {
        setLoading(false);
        setRerunning(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchEvaluation(false);
  }, [fetchEvaluation]);

  const benchmarkRows = useMemo(
    () => extractBenchmarkRows(modelEvaluation, modelValidation),
    [modelEvaluation, modelValidation],
  );

  const validationEntries = useMemo(
    () => extractValidationRecords(modelEvaluation, modelValidation),
    [modelEvaluation, modelValidation],
  );

  const cases = evaluation?.cases ?? [];
  const allPassed =
    evaluation !== null &&
    evaluation.total_cases > 0 &&
    evaluation.passed_cases === evaluation.total_cases;

  const toggleAllCases = (expand: boolean) => {
    const next: Record<string, boolean> = {};
    for (const c of cases) {
      next[c.case_id] = expand;
    }
    setExpandedCases(next);
  };

  return (
    <div className="workspace-stack">
      {/* Evaluation Suite Header */}
      <section className="panel" aria-label="Automated reliability and evaluation suite">
        <div className="panel-head">
          <div>
            <h1 className="exec-headline" style={{ fontSize: 19 }}>
              Reliability &amp; Evaluation
            </h1>
            <p className="panel-sub">
              Live 5-case verification across real SCADA anomalies, missing sensors, conflicts, and unknown incidents.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={loading || rerunning}
            onClick={() => void fetchEvaluation(true)}
          >
            {rerunning ? "Running Evaluation Suite..." : "Re-run evaluation suite"}
          </button>
        </div>

        {error && (
          <div className="alert-box alert-crimson" style={{ marginTop: 12 }}>
            <div className="alert-title">Evaluation Request Failed</div>
            <p className="alert-body">{error}</p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ marginTop: 8 }}
              onClick={() => void fetchEvaluation(false)}
            >
              Retry
            </button>
          </div>
        )}

        {loading && !evaluation ? (
          <div className="empty-box" style={{ marginTop: 12 }}>
            Executing deterministic evaluation test suite...
          </div>
        ) : evaluation ? (
          <div className="eval-summary-grid num" style={{ marginTop: 14 }}>
            <div className="eval-stat">
              <span className="mini-stat-label">Suite Result</span>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
                <strong className="eval-stat-val">
                  {evaluation.passed_cases} / {evaluation.total_cases} Passed
                </strong>
                <span
                  className={`status-pill ${
                    allPassed ? "status-teal" : "status-crimson"
                  }`}
                >
                  {allPassed ? "ALL PASSED" : "ATTENTION"}
                </span>
              </div>
            </div>

            <div className="eval-stat">
              <span className="mini-stat-label">Pass Rate</span>
              <strong className="eval-stat-val">
                {Number.isFinite(evaluation.pass_rate_pct)
                  ? `${evaluation.pass_rate_pct.toFixed(1)}%`
                  : "—"}
              </strong>
            </div>

            <div className="eval-stat">
              <span className="mini-stat-label">Total Runtime</span>
              <strong className="eval-stat-val mono">
                {Number.isFinite(evaluation.total_runtime_ms)
                  ? `${evaluation.total_runtime_ms.toFixed(1)} ms`
                  : "—"}
              </strong>
            </div>

            <div className="eval-stat">
              <span className="mini-stat-label">Last Executed (UTC)</span>
              <strong className="eval-stat-val mono" style={{ fontSize: 13 }}>
                {evaluation.executed_at_utc || "—"}
              </strong>
            </div>
          </div>
        ) : null}
      </section>

      {/* Executed Test Cases */}
      {evaluation && (
        <section className="panel" aria-label="Evaluation test cases">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Executed Evaluation Cases ({cases.length})</h2>
              <p className="panel-sub">
                Each case executes directly against the live Python diagnostic and safety engine.
              </p>
            </div>
            <div className="btn-group">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => toggleAllCases(true)}
              >
                Expand All
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => toggleAllCases(false)}
              >
                Collapse All
              </button>
            </div>
          </div>

          <div className="case-list">
            {cases.map((tc: EvaluationCase) => {
              const isExpanded = Boolean(expandedCases[tc.case_id]);
              const showJson = Boolean(showRawJson[tc.case_id]);
              const metricEntries = Object.entries(tc.observed_metrics ?? {});
              const assertions = Array.isArray(tc.assertions) ? tc.assertions : [];
              const passedAssertions = assertions.filter((a) => a.passed).length;

              return (
                <article
                  key={tc.case_id}
                  className={`case-card ${tc.passed ? "" : "case-card-fail"}`}
                >
                  <button
                    type="button"
                    className="case-card-header"
                    aria-expanded={isExpanded}
                    onClick={() =>
                      setExpandedCases((prev) => ({
                        ...prev,
                        [tc.case_id]: !prev[tc.case_id],
                      }))
                    }
                  >
                    <div className="case-title-group">
                      <span className="mono case-id">{tc.case_id}</span>
                      <strong className="case-title">{tc.title}</strong>
                      <span className="status-pill status-slate">{tc.category}</span>
                      <span className={originPillClass(tc.data_origin)}>
                        {tc.data_origin}
                      </span>
                    </div>

                    <div className="case-meta-group num">
                      <span className="mono case-runtime">
                        {passedAssertions}/{assertions.length} assertions ·{" "}
                        {Number.isFinite(tc.runtime_ms)
                          ? `${tc.runtime_ms.toFixed(1)} ms`
                          : "—"}
                      </span>
                      <span
                        className={`status-pill ${
                          tc.passed ? "status-teal" : "status-crimson"
                        }`}
                      >
                        {tc.passed ? "PASS" : "FAIL"}
                      </span>
                      <span className="mono case-chevron">
                        {isExpanded ? "▾" : "▸"}
                      </span>
                    </div>
                  </button>

                  <div className="case-summary-strip">
                    <div>
                      <span className="case-meta-label">Expected:</span>{" "}
                      <span>{tc.expected_behavior}</span>
                    </div>
                    <div>
                      <span className="case-meta-label">Observed:</span>{" "}
                      <span>{tc.observed_summary}</span>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="case-body">
                      {/* Observed Metrics */}
                      {metricEntries.length > 0 && (
                        <div className="case-subsection">
                          <div className="sub-section-head">
                            <span className="callout-label">Observed Metrics</span>
                            <button
                              type="button"
                              className="link-inline"
                              onClick={() =>
                                setShowRawJson((prev) => ({
                                  ...prev,
                                  [tc.case_id]: !prev[tc.case_id],
                                }))
                              }
                            >
                              {showJson ? "View Table" : "View Raw JSON"}
                            </button>
                          </div>

                          {showJson ? (
                            <pre className="json-pre mono">
                              {JSON.stringify(tc.observed_metrics, null, 2)}
                            </pre>
                          ) : (
                            <div className="metrics-chip-grid num">
                              {metricEntries.map(([k, v]) => (
                                <div key={k} className="metric-kv-chip">
                                  <span className="mono metric-kv-key">{k}</span>
                                  <strong className="mono metric-kv-val">
                                    {formatMetricScalar(v)}
                                  </strong>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Individual Assertions */}
                      {assertions.length > 0 && (
                        <div className="case-subsection">
                          <div className="callout-label" style={{ marginBottom: 6 }}>
                            Assertions ({passedAssertions}/{assertions.length})
                          </div>
                          <div className="table-scroll">
                            <table className="eng-table">
                              <thead>
                                <tr>
                                  <th>Assertion</th>
                                  <th>Status</th>
                                  <th>Detail</th>
                                </tr>
                              </thead>
                              <tbody>
                                {assertions.map((a, idx) => (
                                  <tr key={`${a.name}-${idx}`}>
                                    <td className="mono cell-strong">{a.name}</td>
                                    <td>
                                      <span
                                        className={`status-pill ${
                                          a.passed ? "status-teal" : "status-crimson"
                                        }`}
                                      >
                                        {a.passed ? "PASS" : "FAIL"}
                                      </span>
                                    </td>
                                    <td className="cell-wrap">{a.detail}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Model Validation & Cross-Validation Benchmarks */}
      <section className="panel" aria-label="Model validation and cross-validation metrics">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">
              Model Validation &amp; Purged Rolling-Origin Cross-Validation
            </h2>
            <p className="panel-sub">
              Honest unfloored R² and ±PI80 uncertainty metrics across expanding time-series CV folds
              {kilnEligibleActiveRows !== undefined
                ? ` · ${kilnEligibleActiveRows.toLocaleString()} eligible active rows`
                : ""}
              {kilnSampledModelRows !== undefined
                ? ` (${kilnSampledModelRows.toLocaleString()} sampled)`
                : ""}
              .
            </p>
          </div>
          <span className="origin-pill origin-simulated">Unfloored CV</span>
        </div>

        {/* Thermal Energy Baseline Benchmark: Train-Mean vs Std-Ridge vs Hist-GBDT */}
        {benchmarkRows.length > 0 && (
          <div className="sub-section" style={{ marginTop: 12 }}>
            <h3 className="sub-title">
              Thermal Energy Baseline Comparison (Train-Mean vs. Std-Ridge vs. Hist-GBDT)
            </h3>
            <div className="table-scroll">
              <table className="eng-table">
                <thead>
                  <tr>
                    <th>Model</th>
                    <th className="num">MAE</th>
                    <th className="num">RMSE</th>
                    <th className="num">Unfloored R²</th>
                    <th className="num">±PI80 Half-Width</th>
                    <th className="num">PI80 Coverage</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const maxMae = Math.max(
                      0.01,
                      ...benchmarkRows.map((b) => (b.mae !== null ? b.mae : 0)),
                    );
                    return benchmarkRows.map((row) => {
                      const maePct =
                        row.mae !== null ? Math.round((row.mae / maxMae) * 100) : 0;
                      return (
                        <tr
                          key={row.model}
                          className={row.isWinner ? "row-highlight" : undefined}
                        >
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <strong className="mono">{row.model}</strong>
                              {row.isWinner && (
                                <span className="status-pill status-teal">SELECTED</span>
                              )}
                            </div>
                          </td>
                          <td className="num mono">
                            <div className="mae-cell-bar">
                              <span>{fmtMetric(row.mae)}</span>
                              <span className="mae-bar-track" aria-hidden="true">
                                <span
                                  className={`mae-bar-fill ${row.isWinner ? "best" : ""}`}
                                  style={{ width: `${maePct}%` }}
                                />
                              </span>
                            </div>
                          </td>
                          <td className="num mono">{fmtMetric(row.rmse)}</td>
                          <td className="num mono">
                            <span className={r2StatusClass(row.r2)}>
                              {row.r2 !== null ? row.r2.toFixed(3) : "—"}
                            </span>
                          </td>
                          <td className="num mono">
                            {row.pi80 !== null ? `±${fmtMetric(row.pi80)}` : "—"}
                          </td>
                          <td className="num mono">{fmtCoverage(row.pi80Coverage)}</td>
                          <td className="cell-wrap">{row.note || "—"}</td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ARX & Soft-Sensor CV Validation Table */}
        {validationEntries.length > 0 ? (
          <div className="sub-section" style={{ marginTop: 14 }}>
            <h3 className="sub-title">
              ARX Process Forecast &amp; Soft-Sensor Cross-Validation Metrics
            </h3>
            <div className="table-scroll">
              <table className="eng-table">
                <thead>
                  <tr>
                    <th>Target / Model</th>
                    <th className="num">CV MAE</th>
                    <th className="num">CV RMSE</th>
                    <th className="num">Unfloored R²</th>
                    <th className="num">±PI80 (Cov.)</th>
                    <th className="num">Baseline (Persist / Mean)</th>
                    <th>Methodology Note</th>
                  </tr>
                </thead>
                <tbody>
                  {validationEntries.map(([key, m]) => {
                    const comparisons = Array.isArray(m.model_comparison)
                      ? m.model_comparison
                      : [];
                    const canExpand = comparisons.length > 0;
                    const isExpanded = Boolean(expandedModels[key]);

                    return (
                      <React.Fragment key={key}>
                        <tr
                          className={canExpand ? "row-clickable" : undefined}
                          onClick={
                            canExpand
                              ? () =>
                                  setExpandedModels((prev) => ({
                                    ...prev,
                                    [key]: !prev[key],
                                  }))
                              : undefined
                          }
                        >
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              {canExpand && (
                                <span className="mono">{isExpanded ? "▾" : "▸"}</span>
                              )}
                              <strong className="cell-strong">
                                {ARX_LABELS[key] || key}
                              </strong>
                            </div>
                            <div className="cell-sub mono num">
                              {key}
                              {m.cv_folds ? ` · ${m.cv_folds}f CV` : ""}
                              {m.purge_gap_min ? ` · ${m.purge_gap_min}m purge` : ""}
                              {m.train_rows ? ` · ${m.train_rows.toLocaleString()} train` : ""}
                            </div>
                          </td>
                          <td className="num mono strong">{fmtMetric(m.test_mae)}</td>
                          <td className="num mono">{fmtMetric(m.test_rmse)}</td>
                          <td className="num mono">
                            <span className={r2StatusClass(m.test_r2)}>
                              {Number.isFinite(m.test_r2) ? m.test_r2.toFixed(3) : "—"}
                            </span>
                          </td>
                          <td className="num mono">
                            {m.pi80_halfwidth !== undefined
                              ? `±${fmtMetric(m.pi80_halfwidth)} (${fmtCoverage(m.pi80_empirical_coverage)})`
                              : "—"}
                          </td>
                          <td className="num mono">
                            {isFiniteNum(m.persistence_mae)
                              ? `Persist ${fmtMetric(m.persistence_mae)}${
                                  isFiniteNum(m.persistence_r2)
                                    ? ` / R² ${m.persistence_r2.toFixed(3)}`
                                    : ""
                                }`
                              : isFiniteNum(m.mean_baseline_mae)
                                ? `Mean ${fmtMetric(m.mean_baseline_mae)}`
                                : m.baseline_type || "—"}
                          </td>
                          <td className="cell-wrap">{m.modeling_note || "—"}</td>
                        </tr>

                        {canExpand && isExpanded && (
                          <tr className="row-expanded">
                            <td colSpan={7}>
                              <div className="nested-table-wrap">
                                <div className="callout-label" style={{ marginBottom: 6 }}>
                                  Candidate Benchmark Comparison — {key}
                                </div>
                                <table className="eng-table">
                                  <thead>
                                    <tr>
                                      <th>Model</th>
                                      <th className="num">MAE</th>
                                      <th className="num">RMSE</th>
                                      <th className="num">Unfloored R²</th>
                                      <th className="num">±PI80</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {comparisons.map((cmp) => (
                                      <tr key={cmp.model}>
                                        <td className="mono cell-strong">{cmp.model}</td>
                                        <td className="num mono">{fmtMetric(cmp.mae)}</td>
                                        <td className="num mono">{fmtMetric(cmp.rmse)}</td>
                                        <td className="num mono">
                                          <span className={r2StatusClass(cmp.r2)}>
                                            {Number.isFinite(cmp.r2)
                                              ? cmp.r2.toFixed(3)
                                              : "—"}
                                          </span>
                                        </td>
                                        <td className="num mono">
                                          {cmp.pi80_halfwidth !== undefined
                                            ? `±${fmtMetric(cmp.pi80_halfwidth)}`
                                            : "—"}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="empty-box" style={{ marginTop: 12 }}>
            No model cross-validation records loaded yet.
          </div>
        )}
      </section>

      {/* Explicit System Limitations */}
      <section className="panel" aria-label="Known system limitations">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Known System Boundaries &amp; Limitations</h2>
            <p className="panel-sub">
              Explicit engineering disclosure of what is verified versus what remains out of scope.
            </p>
          </div>
          <span className="status-pill status-amber">Engineering Disclosure</span>
        </div>

        {evaluation?.limitations && evaluation.limitations.length > 0 ? (
          <ul className="limitations-list">
            {evaluation.limitations.map((lim, idx) => (
              <li key={idx}>{lim}</li>
            ))}
          </ul>
        ) : (
          <ul className="limitations-list">
            <li>
              Historical SCADA replay only: KilnPilot reads from the 80,882-row 2024 archive and
              never connects to or actuates a live physical kiln PLC.
            </li>
            <li>
              Guardrails are application-level deterministic software checks and are not a
              certified SIL / IEC 61508 safety instrumented system.
            </li>
          </ul>
        )}
      </section>
    </div>
  );
};

export default ReliabilityPanel;
