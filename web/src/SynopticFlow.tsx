import React from "react";
import { Actuators, OtPacket, PlantState } from "./types";

interface Props {
  state: PlantState;
  proposed: Actuators;
  otPackets: OtPacket[];
}

export const SynopticFlow: React.FC<Props> = ({ state, proposed, otPackets }) => {
  const secPacket = otPackets.find((p) => p.semantic_id === "secondary_air_temp_c");
  const powPacket = otPackets.find((p) => p.semantic_id === "kiln_unit_power_kwh_t");
  const secFrozen = secPacket && secPacket.status !== "GOOD";
  const powDropout = powPacket && powPacket.status !== "GOOD";

  const fmtDelta = (cur: number, next: number, unit: string) => {
    const d = next - cur;
    if (Math.abs(d) < 0.05) return `${cur.toFixed(1)} ${unit}`;
    return `${cur.toFixed(1)} → ${next.toFixed(1)} ${unit}`;
  };

  return (
    <div style={{ width: "100%", overflowX: "auto" }}>
      <svg
        viewBox="0 0 760 248"
        style={{ width: "100%", minWidth: 640, height: "auto", display: "block", background: "#080d16", borderRadius: 8, border: "1px solid #1e2b3e" }}
        role="img"
        aria-label="Real 20-Tag Rotary Kiln Process Synoptic"
      >
        <defs>
          <linearGradient id="kilnFlame" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#1e293b" />
            <stop offset="55%" stopColor="#7c2d12" />
            <stop offset="100%" stopColor="#f97316" />
          </linearGradient>
          <marker id="arrowCyan" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
          </marker>
        </defs>

        <line x1="176" y1="110" x2="202" y2="110" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#arrowCyan)" />
        <line x1="376" y1="110" x2="402" y2="110" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#arrowCyan)" />
        <line x1="578" y1="110" x2="604" y2="110" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#arrowCyan)" />

        {/* Unit 1: Twin-String 5-Stage Cyclone Preheater */}
        <g transform="translate(14, 22)">
          <rect width="162" height="174" rx="7" fill="#0f172a" stroke="#2d4059" />
          <text x="10" y="18" fill="#7dd3fc" fontSize="10" fontWeight="700" fontFamily="monospace">PREHEATER C2A/C4A/C4B</text>
          <text x="10" y="32" fill="#94a3b8" fontSize="9.3" fontFamily="monospace">C2A: {state.c2a_outlet_temp_c.toFixed(0)} °C ({state.c2a_outlet_press_pa.toFixed(0)} Pa)</text>
          <text x="10" y="47" fill="#cbd5e1" fontSize="9.5" fontFamily="monospace">C4A: {state.c4a_outlet_temp_c.toFixed(1)} °C</text>
          <text x="10" y="62" fill="#cbd5e1" fontSize="9.5" fontFamily="monospace">C4B: {state.c4b_outlet_temp_c.toFixed(1)} °C</text>
          <text x="10" y="77" fill="#94a3b8" fontSize="9.3" fontFamily="monospace">Hoist: {state.feed_hoist_amps.toFixed(1)} A · IM: {state.alumina_iron_ratio.toFixed(2)}</text>

          <rect x="8" y="92" width="146" height="34" rx="4" fill="#09101d" stroke={Math.abs(proposed.kiln_feed_tph - state.actuators.kiln_feed_tph) > 0.1 ? "#38bdf8" : "#1e293b"} />
          <text x="12" y="105" fill="#94a3b8" fontSize="8.2" fontFamily="monospace">KLN_FEED_FIC101 · Raw Feed</text>
          <text x="12" y="119" fill="#7dd3fc" fontSize="9.5" fontWeight="700" fontFamily="monospace">
            {fmtDelta(state.actuators.kiln_feed_tph, proposed.kiln_feed_tph, "t/h")}
          </text>

          <text x="10" y="148" fill="#34d399" fontSize="9.3" fontFamily="monospace">
            Clinker Eq: {state.clinker_prod_tph.toFixed(1)} t/h
          </text>
          <text x="10" y="162" fill="#64748b" fontSize="8.8" fontFamily="monospace">
            (~{Math.round(state.clinker_prod_tph * 24)} t/d rate)
          </text>
        </g>

        {/* Unit 2: Inline Calciner & High-Temp ID Fan */}
        <g transform="translate(204, 22)">
          <rect width="172" height="174" rx="7" fill="#0f172a" stroke="#2d4059" />
          <text x="10" y="18" fill="#fbbf24" fontSize="10" fontWeight="700" fontFamily="monospace">CALCINER &amp; TAIL ID FAN</text>
          <text x="10" y="33" fill="#cbd5e1" fontSize="9.5" fontFamily="monospace">ID Fan Gas: {state.id_fan_inlet_temp_c.toFixed(1)} °C</text>
          <text x="10" y="48" fill="#cbd5e1" fontSize="9.5" fontFamily="monospace">ID Suction: {state.id_fan_inlet_press_pa.toFixed(0)} Pa</text>
          <text x="10" y="63" fill={powDropout ? "#f87171" : "#94a3b8"} fontSize="9.3" fontFamily="monospace">
            Coal: {state.std_coal_kgce_t === 0 ? `0.0 [Est ${state.effective_std_coal_kgce_t}]` : state.std_coal_kgce_t.toFixed(1)} kgce/t
          </text>

          <rect x="8" y="80" width="156" height="34" rx="4" fill="#09101d" stroke={Math.abs(proposed.calciner_coal_tph - state.actuators.calciner_coal_tph) > 0.05 ? "#38bdf8" : "#1e293b"} />
          <text x="12" y="93" fill="#94a3b8" fontSize="8.2" fontFamily="monospace">CALC_COAL_FIC102 · Coal Feed</text>
          <text x="12" y="107" fill="#fdba74" fontSize="9.5" fontWeight="700" fontFamily="monospace">
            {fmtDelta(state.actuators.calciner_coal_tph, proposed.calciner_coal_tph, "t/h")}
          </text>

          <rect x="8" y="122" width="156" height="34" rx="4" fill="#09101d" stroke={Math.abs(proposed.tail_fan_amps - state.actuators.tail_fan_amps) > 0.05 ? "#38bdf8" : "#1e293b"} />
          <text x="12" y="135" fill="#94a3b8" fontSize="7.9" fontFamily="monospace">TAIL_IDFAN_IIC103 · Exhaust Fan</text>
          <text x="12" y="149" fill="#7dd3fc" fontSize="9.5" fontWeight="700" fontFamily="monospace">
            {fmtDelta(state.actuators.tail_fan_amps, proposed.tail_fan_amps, "A")}
          </text>
        </g>

        {/* Unit 3: Rotary Kiln */}
        <g transform="translate(404, 22)">
          <rect width="174" height="174" rx="7" fill="#0f172a" stroke={state.kiln_hood_draft_pa > -130 ? "#ef4444" : "#2d4059"} strokeWidth={state.kiln_hood_draft_pa > -130 ? "2" : "1"} />
          <text x="10" y="18" fill="#fb923c" fontSize="10" fontWeight="700" fontFamily="monospace">ROTARY KILN (KILN-01)</text>
          <polygon points="12,34 162,44 162,68 12,58" fill="url(#kilnFlame)" stroke="#fb923c" />
          <text x="18" y="55" fill="#fff7ed" fontSize="9.8" fontWeight="700" fontFamily="monospace">
            Inlet TI403: {state.kiln_inlet_temp_c.toFixed(1)} °C
          </text>

          <text x="10" y="88" fill="#e2e8f0" fontSize="9.8" fontFamily="monospace">
            Drive II501: {state.kiln_drive_amps.toFixed(1)} A
          </text>
          <text x="10" y="106" fill={state.kiln_hood_draft_pa > -150 ? "#f87171" : "#34d399"} fontSize="9.8" fontWeight="700" fontFamily="monospace">
            Draft PI601: {state.kiln_hood_draft_pa.toFixed(1)} Pa
          </text>
          <text x="10" y="124" fill={powDropout ? "#f87171" : "#cbd5e1"} fontSize="9.3" fontFamily="monospace">
            Unit Power: {state.kiln_unit_power_kwh_t === 0 ? `0.0 [Est ${state.effective_unit_power_kwh_t}]` : state.kiln_unit_power_kwh_t.toFixed(2)} kWh/t
          </text>
          <text x="10" y="144" fill="#7dd3fc" fontSize="9.3" fontFamily="monospace">
            Gross: {state.gross_kiln_Make_mw.toFixed(2)} MW − ORC {state.orc_waste_heat_mw.toFixed(2)} MW
          </text>
          <text x="10" y="160" fill="#e2e8f0" fontSize="9.8" fontWeight="700" fontFamily="monospace">
            Net Grid: {state.net_grid_power_mw.toFixed(2)} MW
          </text>
        </g>

        {/* Unit 4: Grate Cooler, MaStR ORC & AutoLab */}
        <g transform="translate(606, 22)">
          <rect width="140" height="174" rx="7" fill="#0f172a" stroke={secFrozen || state.free_lime_pct > 1.85 ? "#ef4444" : "#2d4059"} strokeWidth={secFrozen || state.free_lime_pct > 1.85 ? "2" : "1"} />
          <text x="9" y="18" fill="#34d399" fontSize="10" fontWeight="700" fontFamily="monospace">COOLER + AUTOLAB</text>
          <text x="9" y="35" fill={secFrozen ? "#f87171" : "#cbd5e1"} fontSize="9.3" fontWeight="700" fontFamily="monospace">
            Sec: {state.secondary_air_temp_c.toFixed(1)} °C {secFrozen ? "[FROZEN]" : ""}
          </text>
          {secFrozen && (
            <text x="9" y="49" fill="#fbbf24" fontSize="8.8" fontFamily="monospace">
              Ridge Est: {state.effective_secondary_air_c.toFixed(1)} °C
            </text>
          )}
          <text x="9" y={secFrozen ? 64 : 52} fill="#cbd5e1" fontSize="9.3" fontFamily="monospace">
            Tert: {state.tertiary_air_temp_c.toFixed(1)} °C
          </text>

          <rect x="7" y="76" width="126" height="34" rx="4" fill="#09101d" stroke={Math.abs(proposed.head_fan_amps - state.actuators.head_fan_amps) > 0.05 ? "#38bdf8" : "#1e293b"} />
          <text x="11" y="89" fill="#94a3b8" fontSize="7.5" fontFamily="monospace">HEAD_FAN_IIC104 · Head Fan</text>
          <text x="11" y="103" fill="#cbd5e1" fontSize="9.3" fontFamily="monospace">
            {fmtDelta(state.actuators.head_fan_amps, proposed.head_fan_amps, "A")}
          </text>

          <rect x="7" y="120" width="126" height="44" rx="4" fill="#09101d" stroke={state.free_lime_pct > 1.85 ? "#ef4444" : "#10b981"} />
          <text x="11" y="135" fill="#94a3b8" fontSize="8.5" fontFamily="monospace">AUTOLAB f-CaO (EN 197-1)</text>
          <text x="11" y="153" fill={state.free_lime_pct > 1.85 ? "#f87171" : "#34d399"} fontSize="12" fontWeight="700" fontFamily="monospace">
            {state.free_lime_pct === 0 ? "0.00 [DROPOUT]" : `${state.free_lime_pct.toFixed(2)} wt%`}
          </text>
        </g>

        <text x="16" y="226" fill="#94a3b8" fontSize="9.8" fontFamily="monospace">
          100% Real SCADA Stream: Row #{state.scada_row_idx} ({state.scada_timestamp}) · 20 Physical PLC/AutoLab Tags + 1.20 MW MaStR Waste-Heat ORC.
        </text>
      </svg>
    </div>
  );
};
