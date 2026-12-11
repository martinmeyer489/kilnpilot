import React, { useCallback, useEffect, useRef, useState } from "react";

export interface LiveTicker {
  uk_hz: number | null;
  dk_plants_mw: number | null;
  dk_co2_g_kwh: number | null;
  de_price_eur_mwh: number | null;
  live_count: number;
  fetched_at_utc: string;
}

export interface LiveFuelBar {
  code?: string;
  label: string;
  mw: number;
  pct: number;
}

export interface LiveUnitDispatch {
  bm_unit: string;
  plant_name: string;
  fuel_type: string;
  operator: string;
  from_mw: number;
  to_mw: number;
  delta_mw: number;
  direction: "RAMP_UP" | "RAMP_DOWN" | "HOLD" | string;
  time_from: string;
  time_to: string;
}

export interface LiveTelemetryPayload {
  fetched_at_utc: string;
  live_source_count: number;
  total_source_count: number;
  uk_elexon: {
    live: boolean;
    source_name: string;
    source_url: string;
    cadence: string;
    frequency: {
      latest_hz: number;
      latest_time: string;
      status: string;
      series: Array<{ t: string; hz: number }>;
    };
    generation_mix: {
      latest_time: string;
      total_mw: number;
      items: LiveFuelBar[];
    };
    plant_dispatch: LiveUnitDispatch[];
  };
  dk_energinet: {
    live: boolean;
    source_name: string;
    source_url: string;
    cadence: string;
    latest_time: string;
    central_plants_mw: number;
    local_chp_mw: number;
    offshore_wind_mw: number;
    onshore_wind_mw: number;
    solar_mw: number;
    total_generation_mw: number;
    flow_to_germany_mw: number;
    co2_g_kwh: number;
    afrr_mw: number;
    series: Array<{
      t: string;
      central_mw: number;
      chp_mw: number;
      wind_solar_mw: number;
      co2: number;
    }>;
  };
  de_energy_charts: {
    live: boolean;
    source_name: string;
    source_url: string;
    cadence: string;
    latest_time: string;
    total_mw: number;
    renewable_pct: number;
    epex_price_eur_mwh: number;
    grid_carbon_g_kwh: number;
    items: LiveFuelBar[];
  };
}

const POLL_INTERVAL_SEC = 15;

function isFiniteNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function finiteOrNull(value: unknown): number | null {
  return isFiniteNum(value) ? value : null;
}

function formatMw(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("en-US");
}

function formatSignedMw(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const rounded = Math.round(value);
  const absFormatted = Math.abs(rounded).toLocaleString("en-US");
  if (rounded > 0) return `+${absFormatted}`;
  if (rounded < 0) return `−${absFormatted}`;
  return "0";
}

function formatShortUtc(raw: string, includeSeconds = false): string {
  if (!raw) return "—";
  const trimmed = raw.trim();
  if (/^\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
    return includeSeconds ? trimmed : trimmed.slice(0, 5);
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    const hh = String(d.getUTCHours()).padStart(2, "0");
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    if (!includeSeconds) return `${hh}:${mm}`;
    const ss = String(d.getUTCSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }
  return trimmed.slice(0, 16);
}

function toTicker(payload: LiveTelemetryPayload): LiveTicker {
  return {
    uk_hz: payload.uk_elexon?.live
      ? finiteOrNull(payload.uk_elexon.frequency?.latest_hz)
      : null,
    dk_plants_mw: payload.dk_energinet?.live
      ? finiteOrNull(payload.dk_energinet.central_plants_mw)
      : null,
    dk_co2_g_kwh: payload.dk_energinet?.live
      ? finiteOrNull(payload.dk_energinet.co2_g_kwh)
      : null,
    de_price_eur_mwh: payload.de_energy_charts?.live
      ? finiteOrNull(payload.de_energy_charts.epex_price_eur_mwh)
      : null,
    live_count: isFiniteNum(payload.live_source_count)
      ? payload.live_source_count
      : 0,
    fetched_at_utc: payload.fetched_at_utc || new Date().toISOString(),
  };
}

function fuelBarColor(label: string, code?: string): string {
  const key = `${code ?? ""} ${label}`.toLowerCase();
  if (key.includes("wind")) return "#38bdf8";
  if (key.includes("solar") || key.includes("pv")) return "#fbbf24";
  if (key.includes("nuclear")) return "#a78bfa";
  if (key.includes("biomass") || key.includes("hydro") || key.includes("geotherm")) {
    return "#34d399";
  }
  if (key.includes("gas") || key.includes("ccgt")) return "#fb923c";
  if (key.includes("coal") || key.includes("lignite") || key.includes("oil")) {
    return "#94a3b8";
  }
  if (key.includes("interconnect") || key.includes("import") || key.includes("storage") || key.includes("pump")) {
    return "#22d3ee";
  }
  return "#60a5fa";
}

function isFrequencyBalanced(hz: number, status: string): boolean {
  const norm = status.trim().toLowerCase();
  if (norm.includes("watch") || norm.includes("warn") || norm.includes("alert")) {
    return false;
  }
  if (norm.includes("balanc") || norm.includes("normal") || norm.includes("ok")) {
    return Math.abs(hz - 50.0) < 0.15;
  }
  return Math.abs(hz - 50.0) < 0.12;
}

function safeExternalUrl(url: string | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

const SourceBadgeLink: React.FC<{ name: string; url?: string }> = ({ name, url }) => {
  const safeUrl = safeExternalUrl(url);
  if (!safeUrl) return <span>{name}</span>;
  return (
    <a
      href={safeUrl}
      target="_blank"
      rel="noopener noreferrer"
      style={{ color: "var(--cyan)", textDecoration: "none" }}
    >
      {name}
    </a>
  );
};

const UkFrequencyChart: React.FC<{
  series: Array<{ t: string; hz: number }>;
  balanced: boolean;
}> = ({ series, balanced }) => {
  const valid = series.filter((pt) => isFiniteNum(pt.hz));
  if (valid.length === 0) {
    return (
      <div
        className="chart-box mono"
        style={{ color: "var(--muted)", fontSize: 11.5, textAlign: "center", padding: "22px 10px" }}
      >
        Waiting for live 15-second frequency samples...
      </div>
    );
  }

  const W = 360;
  const H = 110;
  const padL = 42;
  const padR = 10;
  const padT = 14;
  const padB = 20;

  const vals = valid.map((p) => p.hz);
  const minHz = Math.min(49.88, ...vals) - 0.015;
  const maxHz = Math.max(50.12, ...vals) + 0.015;
  const span = Math.max(0.08, maxHz - minHz);

  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xOf = (i: number): number =>
    valid.length === 1 ? padL + plotW / 2 : padL + (i / (valid.length - 1)) * plotW;
  const yOf = (hz: number): number => padT + (1 - (hz - minHz) / span) * plotH;

  const targetY = yOf(50.0);
  const linePts = valid.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.hz).toFixed(1)}`).join(" ");
  const lastPt = valid[valid.length - 1];
  const lastX = xOf(valid.length - 1);
  const lastY = yOf(lastPt.hz);
  const strokeColor = balanced ? "#38bdf8" : "#f59e0b";

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label="UK Grid 30-minute frequency trace around 50.00 Hz"
    >
      <line
        x1={padL}
        y1={targetY}
        x2={W - padR}
        y2={targetY}
        stroke="rgba(16, 185, 129, 0.55)"
        strokeWidth="1.1"
        strokeDasharray="3,3"
      />
      <text x={padL + 4} y={Math.max(padT + 8, targetY - 3)} fill="#34d399" fontSize="8" fontFamily="monospace">
        50.00 Hz target
      </text>

      <text x="2" y={padT + 6} fill="#64748b" fontSize="8" fontFamily="monospace">
        {maxHz.toFixed(2)}
      </text>
      <text x="2" y={H - padB} fill="#64748b" fontSize="8" fontFamily="monospace">
        {minHz.toFixed(2)}
      </text>

      {valid.length > 1 && (
        <polyline fill="none" stroke={strokeColor} strokeWidth="1.9" points={linePts} />
      )}
      <circle cx={lastX} cy={lastY} r="3.2" fill={strokeColor} />

      <text x={padL} y={H - 5} fill="#64748b" fontSize="8" fontFamily="monospace">
        {formatShortUtc(valid[0].t)}
      </text>
      <text x={W / 2 - 24} y={H - 5} fill="#94a3b8" fontSize="8" fontFamily="monospace">
        30m UTC trace
      </text>
      <text x={W - padR - 30} y={H - 5} fill="#e2e8f0" fontSize="8" fontFamily="monospace">
        {formatShortUtc(lastPt.t)}
      </text>
    </svg>
  );
};

const DenmarkTrendChart: React.FC<{
  series: Array<{
    t: string;
    central_mw: number;
    chp_mw: number;
    wind_solar_mw: number;
    co2: number;
  }>;
}> = ({ series }) => {
  const valid = series.filter((pt) => isFiniteNum(pt.wind_solar_mw) && isFiniteNum(pt.central_mw));
  if (valid.length === 0) {
    return (
      <div
        className="chart-box mono"
        style={{ color: "var(--muted)", fontSize: 11.5, textAlign: "center", padding: "22px 10px" }}
      >
        Waiting for Danish Energinet 1-minute SCADA points...
      </div>
    );
  }

  const W = 360;
  const H = 110;
  const padL = 42;
  const padR = 10;
  const padT = 16;
  const padB = 20;

  const allVals = valid.flatMap((p) => [p.wind_solar_mw, p.central_mw]);
  const rawMin = Math.min(0, ...allVals);
  const rawMax = Math.max(100, ...allVals);
  const padY = Math.max(40, (rawMax - rawMin) * 0.12);
  const minV = Math.max(0, rawMin);
  const maxV = rawMax + padY;
  const span = Math.max(50, maxV - minV);

  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xOf = (i: number): number =>
    valid.length === 1 ? padL + plotW / 2 : padL + (i / (valid.length - 1)) * plotW;
  const yOf = (mw: number): number => padT + (1 - (mw - minV) / span) * plotH;

  const wsPts = valid.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.wind_solar_mw).toFixed(1)}`).join(" ");
  const cenPts = valid.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.central_mw).toFixed(1)}`).join(" ");

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label="Denmark wind and solar versus large central plants trend"
    >
      <text x={padL + 2} y={10} fill="#34d399" fontSize="8" fontWeight="700" fontFamily="monospace">
        ─── Wind &amp; Solar
      </text>
      <text x={padL + 96} y={10} fill="#fbbf24" fontSize="8" fontWeight="700" fontFamily="monospace">
        ─── Large Plants (MW)
      </text>

      <text x="2" y={padT + 6} fill="#64748b" fontSize="8" fontFamily="monospace">
        {Math.round(maxV)}
      </text>
      <text x="2" y={H - padB} fill="#64748b" fontSize="8" fontFamily="monospace">
        {Math.round(minV)}
      </text>

      {valid.length > 1 ? (
        <>
          <polyline fill="none" stroke="#10b981" strokeWidth="2" points={wsPts} />
          <polyline fill="none" stroke="#f59e0b" strokeWidth="1.7" points={cenPts} />
        </>
      ) : (
        <>
          <circle cx={xOf(0)} cy={yOf(valid[0].wind_solar_mw)} r="3.2" fill="#10b981" />
          <circle cx={xOf(0)} cy={yOf(valid[0].central_mw)} r="3.2" fill="#f59e0b" />
        </>
      )}

      <text x={padL} y={H - 5} fill="#64748b" fontSize="8" fontFamily="monospace">
        {formatShortUtc(valid[0].t)}
      </text>
      <text x={W - padR - 30} y={H - 5} fill="#e2e8f0" fontSize="8" fontFamily="monospace">
        {formatShortUtc(valid[valid.length - 1].t)}
      </text>
    </svg>
  );
};

const FuelMixCard: React.FC<{
  title: string;
  cadenceLabel: string;
  totalMw: number;
  updatedTime: string;
  live: boolean;
  items: LiveFuelBar[];
  extraBadge?: string;
}> = ({ title, cadenceLabel, totalMw, updatedTime, live, items, extraBadge }) => {
  const sorted = [...items].sort((a, b) => b.mw - a.mw);

  return (
    <div className="card" style={{ minWidth: 0, marginTop: 0 }}>
      <div className="card-header">
        <div style={{ minWidth: 0 }}>
          <h3 className="card-title">{title}</h3>
          <div className="card-subtitle">
            {cadenceLabel} · Total {formatMw(totalMw)} MW · Slot {formatShortUtc(updatedTime)} UTC
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          {extraBadge && <span className="pill pill-emerald">{extraBadge}</span>}
          <span className={`pill ${live ? "pill-cyan" : "pill-amber"}`}>
            {live ? "LIVE" : "STALE"}
          </span>
        </div>
      </div>

      {sorted.length === 0 ? (
        <div style={{ color: "var(--muted)", fontSize: 12.5, padding: "12px 0" }}>
          No generation mix breakdown returned for this interval.
        </div>
      ) : (
        <div style={{ display: "grid", gap: 7 }}>
          {sorted.map((item, idx) => {
            const pctClamped = Math.min(100, Math.max(0, isFiniteNum(item.pct) ? item.pct : 0));
            return (
              <div className="live-bar-row" key={`${item.code ?? item.label}-${idx}`} style={{ minWidth: 0 }}>
                <span
                  title={item.label}
                  style={{
                    fontSize: 12,
                    color: "#cbd5e1",
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {item.label}
                </span>
                <div className="live-bar-track" style={{ minWidth: 0 }}>
                  <div
                    className="live-bar-fill"
                    style={{
                      width: `${pctClamped.toFixed(1)}%`,
                      background: fuelBarColor(item.label, item.code),
                    }}
                  />
                </div>
                <span
                  className="mono"
                  style={{
                    fontSize: 11.5,
                    color: "var(--muted)",
                    textAlign: "right",
                    whiteSpace: "nowrap",
                  }}
                >
                  {formatMw(item.mw)} MW · {pctClamped.toFixed(1)}%
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const LiveTelemetryPanel: React.FC<{
  onTickerUpdate?: (ticker: LiveTicker) => void;
}> = ({ onTickerUpdate }) => {
  const [data, setData] = useState<LiveTelemetryPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState<boolean>(false);
  const [lastFetchMs, setLastFetchMs] = useState<number | null>(null);
  const [nextPollAtMs, setNextPollAtMs] = useState<number>(() => Date.now() + POLL_INTERVAL_SEC * 1000);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const onTickerUpdateRef = useRef(onTickerUpdate);
  onTickerUpdateRef.current = onTickerUpdate;

  const mountedRef = useRef<boolean>(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const fetchTelemetry = useCallback(async (force: boolean) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRefreshing(true);

    try {
      const url = force ? "/api/live-telemetry?force=1" : "/api/live-telemetry";
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const payload = (await res.json()) as LiveTelemetryPayload;
      if (!mountedRef.current || controller.signal.aborted) return;

      const now = Date.now();
      setData(payload);
      setError(null);
      setLoading(false);
      setRefreshing(false);
      setLastFetchMs(now);
      setNowMs(now);
      setNextPollAtMs(now + POLL_INTERVAL_SEC * 1000);
      onTickerUpdateRef.current?.(toTicker(payload));
    } catch (err: unknown) {
      if (!mountedRef.current || controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === "AbortError") return;

      const message = err instanceof Error ? err.message : String(err);
      const now = Date.now();
      setError(`Unable to fetch live European grid telemetry: ${message}`);
      setLoading(false);
      setRefreshing(false);
      setNowMs(now);
      setNextPollAtMs(now + POLL_INTERVAL_SEC * 1000);
    }
  }, []);

  useEffect(() => {
    void fetchTelemetry(false);
  }, [fetchTelemetry]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (paused || refreshing) return;
    const delay = Math.max(250, nextPollAtMs - Date.now());
    const id = window.setTimeout(() => {
      void fetchTelemetry(false);
    }, delay);
    return () => window.clearTimeout(id);
  }, [paused, refreshing, nextPollAtMs, fetchTelemetry]);

  const handleRefreshNow = () => {
    void fetchTelemetry(true);
  };

  const handleTogglePause = () => {
    if (paused) {
      setPaused(false);
      void fetchTelemetry(false);
    } else {
      setPaused(true);
    }
  };

  const updatedAgoSec =
    lastFetchMs !== null ? Math.max(0, Math.floor((nowMs - lastFetchMs) / 1000)) : null;
  const nextInSec = Math.max(0, Math.ceil((nextPollAtMs - nowMs) / 1000));

  const liveCount = data?.live_source_count ?? 0;
  const totalCount = data?.total_source_count ?? 3;
  const statusPillClass =
    liveCount >= totalCount && totalCount > 0
      ? "pill-emerald"
      : liveCount > 0
        ? "pill-amber"
        : "pill-red";

  const uk = data?.uk_elexon;
  const dk = data?.dk_energinet;
  const de = data?.de_energy_charts;

  const ukLatestHz = uk && isFiniteNum(uk.frequency?.latest_hz) ? uk.frequency.latest_hz : null;
  const ukBalanced =
    uk && ukLatestHz !== null ? isFrequencyBalanced(ukLatestHz, uk.frequency.status ?? "") : true;

  const dkWindSolarMw = dk
    ? (isFiniteNum(dk.offshore_wind_mw) ? dk.offshore_wind_mw : 0) +
      (isFiniteNum(dk.onshore_wind_mw) ? dk.onshore_wind_mw : 0) +
      (isFiniteNum(dk.solar_mw) ? dk.solar_mw : 0)
    : 0;

  const deRenewPct = de && isFiniteNum(de.renewable_pct) ? Math.min(100, Math.max(0, de.renewable_pct)) : 0;

  return (
    <div style={{ display: "grid", gap: 12, minWidth: 0, marginTop: 12 }}>
      {/* Plain-English Intro Header Card */}
      <div className="card" style={{ minWidth: 0 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ minWidth: 0, flex: "1 1 360px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
              <span
                className="live-dot"
                aria-hidden="true"
                style={paused ? { animation: "none", opacity: 0.45 } : undefined}
              />
              <h2 className="card-title" style={{ fontSize: 16 }}>
                Real European power plants &amp; grids — live right now
              </h2>
              <span className={`pill ${statusPillClass}`}>
                {data ? `${liveCount}/${totalCount} live feeds active` : "Connecting..."}
              </span>
            </div>
            <p className="card-subtitle" style={{ margin: "5px 0 0" }}>
              Every number below is fetched live from public European grid operators every 15 seconds. No simulated data.
            </p>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="mono" style={{ fontSize: 11.5, color: "var(--muted)" }}>
              {updatedAgoSec === null
                ? "Waiting for first sample..."
                : paused
                  ? `Updated ${updatedAgoSec}s ago · paused`
                  : `Updated ${updatedAgoSec}s ago · next in ${nextInSec}s`}
            </span>
            <button
              type="button"
              className="btn"
              onClick={handleRefreshNow}
              disabled={refreshing}
            >
              {refreshing ? "Refreshing..." : "Refresh now"}
            </button>
            <button type="button" className="btn" onClick={handleTogglePause}>
              {paused ? "Resume" : "Pause"}
            </button>
          </div>
        </div>

        {error && (
          <div
            style={{
              marginTop: 10,
              padding: "9px 12px",
              borderRadius: 8,
              background: "rgba(239, 68, 68, 0.12)",
              border: "1px solid rgba(239, 68, 68, 0.45)",
              color: "#fca5a5",
              fontSize: 12.5,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            <span>{error}</span>
            <button type="button" className="btn" onClick={handleRefreshNow} disabled={refreshing}>
              Retry now
            </button>
          </div>
        )}
      </div>

      {loading && !data ? (
        <div className="card" style={{ minWidth: 0, textAlign: "center", padding: "28px 16px" }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>Connecting to European grid operators...</div>
          <div className="card-subtitle" style={{ marginTop: 4 }}>
            Polling UK Elexon BMRS, Denmark Energinet SCADA, and Germany Energy-Charts / EPEX Spot.
          </div>
        </div>
      ) : data && uk && dk && de ? (
        <>
          {/* 3-Column Live Grid Overview */}
          <div className="live-grid-3" style={{ minWidth: 0 }}>
            {/* Card 1: UK Grid Frequency */}
            <div className="card" style={{ minWidth: 0, marginTop: 0 }}>
              <div className="card-header">
                <div style={{ minWidth: 0 }}>
                  <h3 className="card-title">UK Grid Frequency (15 sec live)</h3>
                  <div className="card-subtitle">
                    <SourceBadgeLink name={uk.source_name || "Elexon BMRS"} url={uk.source_url} /> ·{" "}
                    {formatShortUtc(uk.frequency.latest_time, true)} UTC
                  </div>
                </div>
                <span className={`pill ${ukBalanced ? "pill-emerald" : "pill-amber"}`}>
                  {ukBalanced ? "Balanced" : "Watch"}
                </span>
              </div>

              <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                <span
                  className="mono"
                  style={{
                    fontSize: 28,
                    fontWeight: 700,
                    color: ukBalanced ? "#34d399" : "#fbbf24",
                  }}
                >
                  {ukLatestHz !== null ? `${ukLatestHz.toFixed(3)} Hz` : "—"}
                </span>
                <span className={`pill ${uk.live ? "pill-cyan" : "pill-red"}`}>
                  {uk.live ? "LIVE" : "OFFLINE"}
                </span>
              </div>

              <p style={{ margin: "6px 0 10px", fontSize: 12.2, color: "var(--muted)" }}>
                Grid operators steer turbines second-by-second to hold 50.00 Hz
              </p>

              <div className="chart-box" style={{ minWidth: 0 }}>
                <UkFrequencyChart series={uk.frequency.series ?? []} balanced={ukBalanced} />
              </div>
            </div>

            {/* Card 2: Denmark Live Plant SCADA */}
            <div className="card" style={{ minWidth: 0, marginTop: 0 }}>
              <div className="card-header">
                <div style={{ minWidth: 0 }}>
                  <h3 className="card-title">Denmark Live Plant SCADA (1 min live)</h3>
                  <div className="card-subtitle">
                    <SourceBadgeLink name={dk.source_name || "Energinet"} url={dk.source_url} /> ·{" "}
                    {formatShortUtc(dk.latest_time)} UTC
                  </div>
                </div>
                <span className={`pill ${dk.live ? "pill-emerald" : "pill-red"}`}>
                  {dk.live ? "LIVE" : "OFFLINE"}
                </span>
              </div>

              <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <span className="mono" style={{ fontSize: 26, fontWeight: 700, color: "#e6edf7" }}>
                  {formatMw(dk.total_generation_mw)} MW
                </span>
                <span className="pill pill-cyan">
                  CO₂: {isFiniteNum(dk.co2_g_kwh) ? Math.round(dk.co2_g_kwh) : "—"} gCO₂/kWh
                </span>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 8,
                  margin: "10px 0",
                }}
              >
                <div className="unit-sensor-chip" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>Large plants</div>
                  <div className="mono" style={{ fontSize: 14, fontWeight: 700, color: "#fbbf24" }}>
                    {formatMw(dk.central_plants_mw)} MW
                  </div>
                </div>
                <div className="unit-sensor-chip" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>Local CHP</div>
                  <div className="mono" style={{ fontSize: 14, fontWeight: 700, color: "#cbd5e1" }}>
                    {formatMw(dk.local_chp_mw)} MW
                  </div>
                </div>
                <div className="unit-sensor-chip" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>Wind &amp; Solar</div>
                  <div className="mono" style={{ fontSize: 14, fontWeight: 700, color: "#34d399" }}>
                    {formatMw(dkWindSolarMw)} MW
                  </div>
                </div>
                <div className="unit-sensor-chip" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>Flow to Germany</div>
                  <div className="mono" style={{ fontSize: 14, fontWeight: 700, color: "#7dd3fc" }}>
                    {formatSignedMw(dk.flow_to_germany_mw)} MW
                  </div>
                </div>
              </div>

              <div className="chart-box" style={{ minWidth: 0 }}>
                <DenmarkTrendChart series={dk.series ?? []} />
              </div>
            </div>

            {/* Card 3: Germany Live Power & Price */}
            <div className="card" style={{ minWidth: 0, marginTop: 0 }}>
              <div className="card-header">
                <div style={{ minWidth: 0 }}>
                  <h3 className="card-title">Germany Live Power &amp; Price (15 min live)</h3>
                  <div className="card-subtitle">
                    <SourceBadgeLink name={de.source_name || "Energy-Charts"} url={de.source_url} /> ·{" "}
                    {formatShortUtc(de.latest_time)} UTC
                  </div>
                </div>
                <span className={`pill ${de.live ? "pill-emerald" : "pill-red"}`}>
                  {de.live ? "LIVE" : "OFFLINE"}
                </span>
              </div>

              <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                <span
                  className="mono"
                  style={{
                    fontSize: 28,
                    fontWeight: 700,
                    color: de.epex_price_eur_mwh > 120 ? "#fbbf24" : "#7dd3fc",
                  }}
                >
                  {isFiniteNum(de.epex_price_eur_mwh)
                    ? `€${de.epex_price_eur_mwh.toFixed(2)}/MWh`
                    : "—"}
                </span>
                <span style={{ fontSize: 12, color: "var(--muted)" }}>EPEX DE-LU spot</span>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 8,
                  margin: "10px 0",
                }}
              >
                <div className="unit-sensor-chip" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>Total generation</div>
                  <div className="mono" style={{ fontSize: 14, fontWeight: 700, color: "#e6edf7" }}>
                    {isFiniteNum(de.total_mw) ? `${(de.total_mw / 1000).toFixed(1)} GW` : "—"}
                  </div>
                  <div className="mono" style={{ fontSize: 10.5, color: "var(--muted)" }}>
                    {formatMw(de.total_mw)} MW
                  </div>
                </div>

                <div className="unit-sensor-chip" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>Renewable share</div>
                  <div className="mono" style={{ fontSize: 14, fontWeight: 700, color: "#34d399" }}>
                    {deRenewPct.toFixed(1)}%
                  </div>
                  <div className="mono" style={{ fontSize: 10.5, color: "var(--muted)" }}>
                    {(100 - deRenewPct).toFixed(1)}% conventional
                  </div>
                </div>

                <div className="unit-sensor-chip" style={{ minWidth: 0, gridColumn: "1 / -1" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span style={{ fontSize: 11, color: "var(--muted)" }}>Grid carbon intensity</span>
                    <span className="mono" style={{ fontSize: 14, fontWeight: 700, color: "#cbd5e1" }}>
                      {isFiniteNum(de.grid_carbon_g_kwh)
                        ? `${Math.round(de.grid_carbon_g_kwh)} gCO₂/kWh`
                        : "—"}
                    </span>
                  </div>
                </div>
              </div>

              <div className="chart-box" style={{ minWidth: 0 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--muted)", marginBottom: 6 }}>
                  <span>Clean vs conventional share</span>
                  <span className="mono" style={{ color: "#34d399" }}>{deRenewPct.toFixed(1)}% renewable</span>
                </div>
                <div className="live-bar-track" style={{ height: 10 }}>
                  <div
                    className="live-bar-fill"
                    style={{ width: `${deRenewPct.toFixed(1)}%`, background: "#10b981" }}
                  />
                </div>
                <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 8 }}>
                  Real-time DE-LU power price &amp; grid carbon used for kiln load-shifting decisions.
                </div>
              </div>
            </div>
          </div>

          {/* Individual Plants Moving Right Now (UK Elexon Live Dispatch) */}
          <div className="card" style={{ minWidth: 0 }}>
            <div className="card-header">
              <div style={{ minWidth: 0 }}>
                <h3 className="card-title">Individual Plants Moving Right Now</h3>
                <div className="card-subtitle">
                  Live instructions sent to individual UK power stations, gas turbines, and grid batteries.
                </div>
              </div>
              <span className="pill pill-cyan">
                {uk.plant_dispatch?.length ?? 0} active instructions
              </span>
            </div>

            {!uk.plant_dispatch || uk.plant_dispatch.length === 0 ? (
              <div style={{ color: "var(--muted)", fontSize: 12.5, padding: "8px 0" }}>
                No individual plant balancing instructions active in the latest Elexon window.
              </div>
            ) : (
              <div style={{ width: "100%", overflowX: "auto", minWidth: 0 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Plant</th>
                      <th>Type</th>
                      <th>Output Change</th>
                      <th>Direction</th>
                      <th>Window (UTC)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {uk.plant_dispatch.map((unit, idx) => {
                      const dir = (unit.direction || "").toUpperCase();
                      const deltaSign = unit.delta_mw > 0 ? "+" : "";
                      return (
                        <tr key={`${unit.bm_unit}-${unit.time_from}-${idx}`}>
                          <td>
                            <div style={{ fontWeight: 600, color: "#e6edf7" }}>
                              {unit.plant_name || unit.bm_unit}
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
                              {unit.bm_unit}
                              {unit.operator ? ` · ${unit.operator}` : ""}
                            </div>
                          </td>
                          <td style={{ color: "#cbd5e1" }}>{unit.fuel_type || "—"}</td>
                          <td className="mono" style={{ whiteSpace: "nowrap" }}>
                            {formatMw(unit.from_mw)} → {formatMw(unit.to_mw)} MW{" "}
                            <span style={{ color: "var(--muted)" }}>
                              ({deltaSign}{Math.round(unit.delta_mw)} MW)
                            </span>
                          </td>
                          <td style={{ whiteSpace: "nowrap" }}>
                            {dir === "RAMP_UP" ? (
                              <span className="mono dir-up">▲ RAMP UP</span>
                            ) : dir === "RAMP_DOWN" ? (
                              <span className="mono dir-down">▼ RAMP DOWN</span>
                            ) : (
                              <span className="mono" style={{ color: "var(--muted)" }}>
                                {dir || "HOLD"}
                              </span>
                            )}
                          </td>
                          <td className="mono" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>
                            {formatShortUtc(unit.time_from)} – {formatShortUtc(unit.time_to)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Live Generation Mix side-by-side */}
          <div className="charts-row" style={{ minWidth: 0 }}>
            <FuelMixCard
              title="UK Live Generation Mix"
              cadenceLabel={`UK ${uk.cadence || "5-min"}`}
              totalMw={uk.generation_mix?.total_mw ?? 0}
              updatedTime={uk.generation_mix?.latest_time ?? ""}
              live={uk.live}
              items={uk.generation_mix?.items ?? []}
            />
            <FuelMixCard
              title="Germany Live Generation Mix"
              cadenceLabel={`Germany ${de.cadence || "15-min"}`}
              totalMw={de.total_mw ?? 0}
              updatedTime={de.latest_time ?? ""}
              live={de.live}
              items={de.items ?? []}
              extraBadge={`${deRenewPct.toFixed(1)}% renewable`}
            />
          </div>
        </>
      ) : null}
    </div>
  );
};

export default LiveTelemetryPanel;
