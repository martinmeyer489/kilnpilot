import React from "react";
import { Actuators, OtPacket, PlantState } from "./types";

interface Props {
  state: PlantState;
  proposed: Actuators;
  otPackets: OtPacket[];
  softSensorTempC: number;
}

export const SynopticFlow: React.FC<Props> = ({ state, proposed, otPackets, softSensorTempC }) => {
  const pyroPacket = otPackets.find((p) => p.semantic_id === "burning_zone_temp_c");
  const pyroFrozen = pyroPacket && pyroPacket.status !== "GOOD";

  const fmtDelta = (cur: number, next: number, unit: string) => {
    const d = next - cur;
    if (Math.abs(d) < 0.06) return `${cur.toFixed(1)} ${unit}`;
    const sign = d > 0 ? "+" : "";
    return `${cur.toFixed(1)} → ${next.toFixed(1)} (${sign}${d.toFixed(1)}) ${unit}`;
  };

  const clinkerFillH = Math.round((Math.min(100, Math.max(5, state.clinker_silo_pct)) / 100) * 66);
  const cementFillH = Math.round((Math.min(100, Math.max(5, state.cement_silo_pct)) / 100) * 66);

  return (
    <div style={{ width: "100%", overflowX: "auto" }}>
      <svg
        viewBox="0 0 760 250"
        style={{ width: "100%", minWidth: 640, height: "auto", display: "block", background: "#080d16", borderRadius: 8, border: "1px solid #1e2b3e" }}
        role="img"
        aria-label="ISA-95 Cement Line Process Synoptic"
      >
        <defs>
          <linearGradient id="kilnFlame" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#1e293b" />
            <stop offset="58%" stopColor="#7c2d12" />
            <stop offset="100%" stopColor="#f97316" />
          </linearGradient>
          <marker id="arrowCyan" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
          </marker>
        </defs>

        {/* Flow connectors */}
        <line x1="152" y1="95" x2="182" y2="112" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#arrowCyan)" />
        <line x1="364" y1="118" x2="398" y2="118" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#arrowCyan)" />
        <line x1="478" y1="118" x2="512" y2="118" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#arrowCyan)" />
        <line x1="636" y1="118" x2="666" y2="118" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#arrowCyan)" />

        {/* Unit 1: Preheater & Inline Calciner */}
        <g transform="translate(16, 22)">
          <rect width="136" height="142" rx="7" fill="#0f172a" stroke="#2d4059" />
          <text x="10" y="18" fill="#7dd3fc" fontSize="10" fontWeight="700" fontFamily="monospace">PREHEATER-01</text>
          <text x="10" y="31" fill="#94a3b8" fontSize="9.5">5-Stage Calciner</text>
          <text x="10" y="52" fill="#e2e8f0" fontSize="10.5" fontFamily="monospace">
            O₂: {state.backend_o2_pct.toFixed(2)} vol%
          </text>
          <text x="10" y="68" fill={state.nox_mg_nm3 > 450 ? "#fbbf24" : "#cbd5e1"} fontSize="10.5" fontFamily="monospace">
            NOx: {state.nox_mg_nm3.toFixed(0)} mg/Nm³
          </text>
          <rect x="8" y="80" width="120" height="24" rx="4" fill="#09101d" stroke={Math.abs(proposed.alt_fuel_share_pct - state.actuators.alt_fuel_share_pct) > 0.1 ? "#38bdf8" : "#1e293b"} />
          <text x="13" y="95" fill="#7dd3fc" fontSize="9.3" fontFamily="monospace">
            RDF: {fmtDelta(state.actuators.alt_fuel_share_pct, proposed.alt_fuel_share_pct, "%")}
          </text>
          <rect x="8" y="110" width="120" height="24" rx="4" fill="#09101d" stroke={Math.abs(proposed.id_fan_rpm_pct - state.actuators.id_fan_rpm_pct) > 0.1 ? "#38bdf8" : "#1e293b"} />
          <text x="13" y="125" fill="#cbd5e1" fontSize="9.3" fontFamily="monospace">
            Fan: {fmtDelta(state.actuators.id_fan_rpm_pct, proposed.id_fan_rpm_pct, "%")}
          </text>
        </g>

        {/* Unit 2: Rotary Kiln & Cooler */}
        <g transform="translate(184, 34)">
          <rect width="180" height="162" rx="8" fill="#0f172a" stroke={pyroFrozen ? "#ef4444" : "#2d4059"} strokeWidth={pyroFrozen ? "2" : "1"} />
          <text x="10" y="18" fill="#fb923c" fontSize="10" fontWeight="700" fontFamily="monospace">KILN-01 · Ø4.4×68m</text>
          <text x="10" y="31" fill="#94a3b8" fontSize="9.5">Rotary Kiln + Grate Cooler</text>

          {/* Inclined Rotary Cylinder Graphic */}
          <polygon points="14,52 164,62 164,86 14,76" fill="url(#kilnFlame)" stroke="#fb923c" strokeWidth="1" />
          <text x="20" y="71" fill="#fff7ed" fontSize="10" fontWeight="700" fontFamily="monospace">
            TI402A: {state.burning_zone_temp_c.toFixed(1)} °C {pyroFrozen ? "[FROZEN]" : ""}
          </text>

          {pyroFrozen ? (
            <text x="10" y="102" fill="#f87171" fontSize="9.5" fontWeight="700" fontFamily="monospace">
              Soft-Sensor Est: {softSensorTempC.toFixed(1)} °C ({state.kiln_drive_amps.toFixed(0)} A)
            </text>
          ) : (
            <text x="10" y="102" fill="#cbd5e1" fontSize="9.8" fontFamily="monospace">
              Torque: {state.kiln_drive_amps.toFixed(0)} A · f-CaO: {state.free_lime_pct.toFixed(2)}%
            </text>
          )}

          <rect x="8" y="110" width="164" height="21" rx="4" fill="#09101d" stroke={Math.abs(proposed.kiln_feed_tph - state.actuators.kiln_feed_tph) > 0.1 ? "#38bdf8" : "#1e293b"} />
          <text x="13" y="124" fill="#cbd5e1" fontSize="9.2" fontFamily="monospace">
            Feed: {fmtDelta(state.actuators.kiln_feed_tph, proposed.kiln_feed_tph, "t/h")}
          </text>

          <rect x="8" y="135" width="164" height="21" rx="4" fill="#09101d" stroke={Math.abs(proposed.fuel_thermal_mw - state.actuators.fuel_thermal_mw) > 0.1 ? "#38bdf8" : "#1e293b"} />
          <text x="13" y="149" fill="#fdba74" fontSize="9.2" fontFamily="monospace">
            Fuel: {fmtDelta(state.actuators.fuel_thermal_mw, proposed.fuel_thermal_mw, "MW")}
          </text>
        </g>

        {/* Unit 3: Clinker Buffer Silo */}
        <g transform="translate(400, 48)">
          <rect width="78" height="128" rx="8" fill="#0f172a" stroke="#2d4059" />
          <text x="8" y="17" fill="#94a3b8" fontSize="9.5" fontWeight="700" fontFamily="monospace">CLINKER</text>
          <text x="8" y="29" fill="#64748b" fontSize="8.8">18,000 t</text>
          <rect x="18" y="38" width="42" height="68" rx="3" fill="#080d16" stroke="#334155" />
          <rect x="19" y={38 + (68 - clinkerFillH)} width="40" height={clinkerFillH} rx="2" fill="rgba(245, 158, 11, 0.45)" />
          <text x="20" y="77" fill="#fef3c7" fontSize="10.5" fontWeight="700" fontFamily="monospace">
            {state.clinker_silo_pct.toFixed(0)}%
          </text>
          <text x="8" y="120" fill="#94a3b8" fontSize="8.8" fontFamily="monospace">
            +{state.clinker_prod_tph.toFixed(0)} t/h
          </text>
        </g>

        {/* Unit 4: Vertical Roller Finish Mill VRM-02 */}
        <g transform="translate(514, 34)">
          <rect width="122" height="162" rx="8" fill="#0f172a" stroke={Math.abs(proposed.mill_throughput_tph - state.actuators.mill_throughput_tph) > 0.5 ? "#38bdf8" : "#2d4059"} strokeWidth="1.5" />
          <text x="9" y="18" fill="#34d399" fontSize="10" fontWeight="700" fontFamily="monospace">MILL-02 (VRM)</text>
          <text x="9" y="31" fill="#94a3b8" fontSize="9.3">11.5 MW Flexible</text>
          <text x="9" y="51" fill="#e2e8f0" fontSize="10.5" fontWeight="700" fontFamily="monospace">
            Draw: {state.mill_power_mw.toFixed(2)} MW
          </text>
          <text x="9" y="67" fill="#cbd5e1" fontSize="9.8" fontFamily="monospace">
            Blaine: {state.blaine_cm2_g.toFixed(0)}
          </text>

          <rect x="7" y="82" width="108" height="32" rx="4" fill="#09101d" stroke={Math.abs(proposed.mill_throughput_tph - state.actuators.mill_throughput_tph) > 0.5 ? "#38bdf8" : "#1e293b"} />
          <text x="11" y="95" fill="#94a3b8" fontSize="8.5" fontFamily="monospace">CM2_FEED_FIC801</text>
          <text x="11" y="108" fill="#7dd3fc" fontSize="9.3" fontWeight="700" fontFamily="monospace">
            {state.actuators.mill_throughput_tph.toFixed(0)} → {proposed.mill_throughput_tph.toFixed(0)} t/h
          </text>

          <rect x="7" y="120" width="108" height="32" rx="4" fill="#09101d" stroke={Math.abs(proposed.separator_rpm - state.actuators.separator_rpm) > 0.5 ? "#38bdf8" : "#1e293b"} />
          <text x="11" y="133" fill="#94a3b8" fontSize="8.5" fontFamily="monospace">CM2_SEP_SIC812</text>
          <text x="11" y="146" fill="#cbd5e1" fontSize="9.3" fontFamily="monospace">
            {state.actuators.separator_rpm.toFixed(0)} → {proposed.separator_rpm.toFixed(0)} rpm
          </text>
        </g>

        {/* Unit 5: Cement Dispatch Silos */}
        <g transform="translate(668, 48)">
          <rect width="78" height="128" rx="8" fill="#0f172a" stroke="#2d4059" />
          <text x="8" y="17" fill="#34d399" fontSize="9.5" fontWeight="700" fontFamily="monospace">CEM SILO</text>
          <text x="8" y="29" fill="#64748b" fontSize="8.8">22,000 t</text>
          <rect x="18" y="38" width="42" height="68" rx="3" fill="#080d16" stroke="#334155" />
          <rect x="19" y={38 + (68 - cementFillH)} width="40" height={cementFillH} rx="2" fill="rgba(16, 185, 129, 0.42)" />
          <text x="20" y="77" fill="#d1fae5" fontSize="10.5" fontWeight="700" fontFamily="monospace">
            {state.cement_silo_pct.toFixed(0)}%
          </text>
          <text x="7" y="120" fill="#94a3b8" fontSize="8.6" fontFamily="monospace">
            -{state.disturbances.cement_dispatch_tph.toFixed(0)} t/h SLA
          </text>
        </g>

        {/* Bottom Legend Bar */}
        <text x="16" y="232" fill="#94a3b8" fontSize="10" fontFamily="monospace">
          ISA-95 Decoupling: Continuous 24/7 Pyroprocessing (KILN-01) buffered by 18kt Clinker + 22kt Cement Silos enables EPEX Spot load shifting on VRM-02.
        </text>
      </svg>
    </div>
  );
};
