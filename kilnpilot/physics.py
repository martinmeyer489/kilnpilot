"""First-principles coupled discrete-time cement plant digital twin (15-min control ticks).

Couples:
  1. Pyroprocessing (PREHEATER-01 + KILN-01 + COOLER-01):
     - Raw meal -> Clinker conversion factor (1.56 t raw meal / t clinker after CaCO3 calcination)
     - Energy balance: effective flame heat = fuel_thermal_mw * combustion_efficiency(O2, rdf_moisture)
     - Burning-zone temperature inertia (first-order thermal lag + exothermic clinkering reaction)
     - Back-end O2 mass balance (ID fan draft air minus stoichiometric O2 demand & wet-RDF steam displacement)
     - Zeldovich-style exponential thermal NOx + fuel NOx (mg/Nm³ @ 10% O2)
     - Clinker Free-Lime (f-CaO wt%) exponential kinetics vs burning-zone temperature & residence time
     - Kiln main drive amps correlated with liquid-phase coating formation in the burning zone
  2. Intermediate & Product Silos (18,000 t Clinker Dome, 22,000 t Cement Silos):
     - Continuous clinker inflow from cooler minus CEM II clinker draw (clinker factor 0.84)
     - Finished cement inflow from VRM-02 minus scheduled truck/rail dispatch (t/h)
  3. Finish Grinding (MILL-02, 11.5 MW Vertical Roller Mill):
     - Bond-work-index specific grinding energy + classifier fineness power curve
     - Blaine specific surface (cm²/g) as a function of classifier rpm and mill feed rate
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, replace
import math
from typing import Any


CLINKER_RAW_MEAL_RATIO = 1.56  # t raw meal per t clinker
CEM_II_CLINKER_FACTOR = 0.84   # EN 197-1 CEM II/A-LL 42.5N (84% clinker, 12% limestone, 4% gypsum)
CLINKER_SILO_CAP_T = 18000.0
CEMENT_SILO_CAP_T = 22000.0


@dataclass
class Actuators:
    kiln_feed_tph: float = 204.0
    fuel_thermal_mw: float = 114.5
    alt_fuel_share_pct: float = 65.0
    id_fan_rpm_pct: float = 83.0
    mill_throughput_tph: float = 148.0
    separator_rpm: float = 166.0

    def to_dict(self) -> dict[str, float]:
        return asdict(self)

    @classmethod
    def from_mapping(cls, base: "Actuators", overrides: dict[str, Any]) -> "Actuators":
        vals = base.to_dict()
        for k in vals:
            if k in overrides and overrides[k] is not None:
                vals[k] = float(overrides[k])
        return cls(**vals)


@dataclass
class Disturbances:
    rdf_moisture_pct: float = 11.5       # Normal 11%, wet pocket 18.5%
    ambient_temp_c: float = 14.0
    cement_dispatch_tph: float = 112.0   # Bulk truck + rail dispatch SLA
    clinker_grindability_idx: float = 1.0
    frozen_pyrometer_value_c: float | None = None  # When set, SCADA TI402A freezes while true physics drifts
    dropout_tags: tuple[str, ...] = ()


@dataclass
class PlantState:
    step_idx: int
    timestamp_label: str
    scenario_id: str
    actuators: Actuators
    disturbances: Disturbances
    # True physical process states
    true_burning_zone_temp_c: float = 1444.0
    # Observed SCADA / Lab values
    burning_zone_temp_c: float = 1444.0
    backend_o2_pct: float = 2.85
    kiln_drive_amps: float = 568.0
    nox_mg_nm3: float = 388.0
    free_lime_pct: float = 1.18
    blaine_cm2_g: float = 3985.0
    clinker_silo_pct: float = 58.0
    cement_silo_pct: float = 61.0
    # Derived energy & economic metrics
    clinker_prod_tph: float = 130.8
    kiln_aux_power_mw: float = 4.35
    mill_power_mw: float = 5.95
    total_power_mw: float = 10.30
    specific_power_kwh_t_cem: float = 69.6
    specific_thermal_mj_t_clinker: float = 3152.0
    epex_price_eur_mwh: float = 82.0
    grid_carbon_g_kwh: float = 310.0
    elec_cost_eur_h: float = 844.6
    alt_fuel_savings_eur_h: float = 610.0
    net_operating_cost_eur_h: float = 1980.0
    grid_co2_kg_h: float = 3193.0

    def metrics_dict(self) -> dict[str, Any]:
        d = asdict(self)
        return d


def compute_steady_physics(
    act: Actuators,
    dist: Disturbances,
    prev_true_temp_c: float,
    prev_clinker_silo_pct: float,
    prev_cement_silo_pct: float,
    epex_price_eur_mwh: float,
    grid_carbon_g_kwh: float,
    dt_hours: float = 0.25,
) -> dict[str, float]:
    """Advance coupled plant physics by one dt_hours step (default 15 minutes)."""
    clinker_tph = act.kiln_feed_tph / CLINKER_RAW_MEAL_RATIO

    # Wet RDF penalty: water evaporation + lower flame adiabatic temperature
    excess_rdf_moisture = max(0.0, dist.rdf_moisture_pct - 11.0)
    rdf_frac = act.alt_fuel_share_pct / 100.0
    moisture_heat_loss_mw = rdf_frac * excess_rdf_moisture * 0.72

    # Draft air supply vs stoichiometric demand + water vapor displacement
    draft_air_index = act.id_fan_rpm_pct / 83.0
    fuel_o2_demand = (act.fuel_thermal_mw / 114.5) * (1.0 + 0.22 * rdf_frac * (excess_rdf_moisture / 7.5))
    raw_o2 = 2.85 + 4.4 * (draft_air_index - fuel_o2_demand)
    backend_o2 = max(0.7, min(6.8, raw_o2))

    # Incomplete combustion penalty if O2 drops below 1.9%, false-air cooling if O2 is high
    starvation_loss_mw = max(0.0, (1.95 - backend_o2)) * 5.2
    excess_air_cooling_mw = max(0.0, backend_o2 - 2.9) * 1.45

    # Target equilibrium burning-zone temperature (°C)
    required_mw_for_1444 = 114.5 * (act.kiln_feed_tph / 204.0)
    net_effective_mw = act.fuel_thermal_mw - moisture_heat_loss_mw - starvation_loss_mw - excess_air_cooling_mw
    eq_temp_c = 1444.0 + (net_effective_mw - required_mw_for_1444) * 5.4 - rdf_frac * 6.0 + 3.9

    # First-order thermal inertia of refractory & charge (~22 min time constant -> alpha ≈ 0.50 per 15m)
    alpha = 1.0 - math.exp(-dt_hours / 0.36)
    true_bzt_c = prev_true_temp_c + alpha * (eq_temp_c - prev_true_temp_c)
    true_bzt_c = max(1310.0, min(1545.0, true_bzt_c))

    observed_bzt_c = (
        dist.frozen_pyrometer_value_c
        if dist.frozen_pyrometer_value_c is not None
        else true_bzt_c
    )

    # Kiln drive torque amps reflect TRUE liquid-phase melt inside the burning zone (key soft sensor!)
    kiln_amps = 568.0 + 1.65 * (true_bzt_c - 1444.0) + 0.75 * (act.kiln_feed_tph - 204.0)
    kiln_amps = max(390.0, min(690.0, kiln_amps))

    # Thermal + fuel NOx (Zeldovich sensitivity to true flame temperature and excess O2)
    thermal_nox = 388.0 * math.exp(0.0052 * (true_bzt_c - 1444.0))
    o2_nox_term = 22.0 * (backend_o2 - 2.85)
    rdf_nox_reduction = -0.55 * (act.alt_fuel_share_pct - 65.0)  # staged RDF volatile reduction effect
    nox_mg = max(140.0, min(640.0, thermal_nox + o2_nox_term + rdf_nox_reduction))

    # Clinker Free-Lime (f-CaO wt%): drops with higher burning-zone temperature, rises sharply when cold
    free_lime = 1.18 * math.exp(-0.0115 * (true_bzt_c - 1444.0)) + max(0.0, act.kiln_feed_tph - 210.0) * 0.012
    free_lime = max(0.45, min(3.40, free_lime))

    # Pyroprocessing electrical load (ID fan affinity cube-law + kiln & cooler drives)
    id_fan_mw = 2.45 * ((act.id_fan_rpm_pct / 83.0) ** 3)
    kiln_aux_mw = 1.90 + id_fan_mw

    # Finish Mill VRM-02 electrical power & Blaine fineness
    if act.mill_throughput_tph <= 5.0:
        mill_mw = 0.35  # Warm lubrication & classifier standby
        blaine = 3985.0
        eff_mill_tph = 0.0
    else:
        eff_mill_tph = act.mill_throughput_tph
        sep_factor = 1.0 + 0.0042 * (act.separator_rpm - 166.0)
        part_load_penalty = 1.0 + 0.09 * max(0.0, (145.0 - eff_mill_tph) / 65.0)
        specific_mill_kwh_t = 37.8 * dist.clinker_grindability_idx * sep_factor * part_load_penalty
        mill_mw = (eff_mill_tph * specific_mill_kwh_t) / 1000.0 + 0.35
        blaine = 3985.0 + 9.2 * (act.separator_rpm - 166.0) - 2.3 * (eff_mill_tph - 148.0)
        blaine = max(3450.0, min(4550.0, blaine))

    total_mw = kiln_aux_mw + mill_mw

    # Silo mass balances over dt_hours
    clinker_draw_tph = eff_mill_tph * CEM_II_CLINKER_FACTOR
    delta_clinker_t = (clinker_tph - clinker_draw_tph) * dt_hours
    clinker_silo_pct = max(0.0, min(100.0, prev_clinker_silo_pct + 100.0 * delta_clinker_t / CLINKER_SILO_CAP_T))

    delta_cement_t = (eff_mill_tph - dist.cement_dispatch_tph) * dt_hours
    cement_silo_pct = max(0.0, min(100.0, prev_cement_silo_pct + 100.0 * delta_cement_t / CEMENT_SILO_CAP_T))

    specific_thermal_mj_t = (act.fuel_thermal_mw * 3600.0) / max(clinker_tph, 1.0)
    denom_tph = eff_mill_tph if eff_mill_tph > 5.0 else clinker_tph
    specific_power_kwh_t = (total_mw * 1000.0) / max(denom_tph, 1.0)

    # Fuel & electricity economics (Coal ~17.5 €/MWh_th + ETS CO2 vs RDF gate-fee net ~4.5 €/MWh_th)
    fossil_mw = act.fuel_thermal_mw * (1.0 - rdf_frac)
    rdf_mw = act.fuel_thermal_mw * rdf_frac
    fuel_cost_eur_h = fossil_mw * 18.5 + rdf_mw * 4.8
    baseline_all_fossil_eur_h = act.fuel_thermal_mw * 18.5
    alt_fuel_savings_eur_h = baseline_all_fossil_eur_h - fuel_cost_eur_h

    elec_cost_eur_h = total_mw * epex_price_eur_mwh
    net_operating_cost_eur_h = elec_cost_eur_h + fuel_cost_eur_h
    grid_co2_kg_h = total_mw * grid_carbon_g_kwh  # MW * MWh/h * 1000 kWh/MWh * g/kWh / 1000 = MW * g/kWh

    return {
        "true_burning_zone_temp_c": round(true_bzt_c, 1),
        "burning_zone_temp_c": round(observed_bzt_c, 1),
        "backend_o2_pct": round(backend_o2, 2),
        "kiln_drive_amps": round(kiln_amps, 1),
        "nox_mg_nm3": round(nox_mg, 1),
        "free_lime_pct": round(free_lime, 2),
        "blaine_cm2_g": round(blaine, 0),
        "clinker_silo_pct": round(clinker_silo_pct, 2),
        "cement_silo_pct": round(cement_silo_pct, 2),
        "clinker_prod_tph": round(clinker_tph, 1),
        "kiln_aux_power_mw": round(kiln_aux_mw, 2),
        "mill_power_mw": round(mill_mw, 2),
        "total_power_mw": round(total_mw, 2),
        "specific_power_kwh_t_cem": round(specific_power_kwh_t, 1),
        "specific_thermal_mj_t_clinker": round(specific_thermal_mj_t, 0),
        "epex_price_eur_mwh": round(epex_price_eur_mwh, 2),
        "grid_carbon_g_kwh": round(grid_carbon_g_kwh, 0),
        "elec_cost_eur_h": round(elec_cost_eur_h, 2),
        "alt_fuel_savings_eur_h": round(alt_fuel_savings_eur_h, 2),
        "net_operating_cost_eur_h": round(net_operating_cost_eur_h, 2),
        "grid_co2_kg_h": round(grid_co2_kg_h, 1),
    }


def step_plant(
    state: PlantState,
    new_actuators: Actuators | None = None,
    epex_price_eur_mwh: float | None = None,
    grid_carbon_g_kwh: float | None = None,
    next_timestamp_label: str | None = None,
) -> PlantState:
    act = new_actuators if new_actuators is not None else state.actuators
    price = epex_price_eur_mwh if epex_price_eur_mwh is not None else state.epex_price_eur_mwh
    carbon = grid_carbon_g_kwh if grid_carbon_g_kwh is not None else state.grid_carbon_g_kwh
    out = compute_steady_physics(
        act=act,
        dist=state.disturbances,
        prev_true_temp_c=state.true_burning_zone_temp_c,
        prev_clinker_silo_pct=state.clinker_silo_pct,
        prev_cement_silo_pct=state.cement_silo_pct,
        epex_price_eur_mwh=price,
        grid_carbon_g_kwh=carbon,
        dt_hours=0.25,
    )
    return replace(
        state,
        step_idx=state.step_idx + 1,
        timestamp_label=next_timestamp_label or state.timestamp_label,
        actuators=act,
        **out,
    )


def simulate_trajectory(
    initial_state: PlantState,
    candidate_actuators: Actuators,
    price_horizon: list[float],
    carbon_horizon: list[float] | None = None,
    steps: int = 16,  # 16 * 15m = 4 hours lookahead
) -> list[PlantState]:
    """Roll out a candidate setpoint vector over a multi-step horizon (default 4h = 16 × 15m)."""
    traj: list[PlantState] = []
    cur = initial_state
    for i in range(steps):
        p = price_horizon[min(i, len(price_horizon) - 1)] if price_horizon else cur.epex_price_eur_mwh
        c = (
            carbon_horizon[min(i, len(carbon_horizon) - 1)]
            if carbon_horizon
            else cur.grid_carbon_g_kwh
        )
        cur = step_plant(cur, new_actuators=candidate_actuators, epex_price_eur_mwh=p, grid_carbon_g_kwh=c)
        traj.append(cur)
    return traj


def estimate_soft_sensor_burning_zone_c(kiln_drive_amps: float, nox_mg_nm3: float) -> float:
    """SOP-INST-11 soft-sensor estimate of burning-zone temperature when TI402A freezes."""
    from_amps = 1444.0 + (kiln_drive_amps - 568.0) / 1.65
    from_nox = 1444.0 + math.log(max(nox_mg_nm3, 120.0) / 388.0) / 0.0052
    return round(0.65 * from_amps + 0.35 * from_nox, 1)


SCENARIO_PRESETS: dict[str, dict[str, Any]] = {
    "epex_evening_spike": {
        "id": "epex_evening_spike",
        "title": "Evening EPEX Spot Peak — VRM-02 Mill Load Shifting",
        "badge": "ENERGY ARBITRAGE",
        "summary": (
            "18:00 CET evening wind drop pushes DE-LU spot power to €186/MWh while VRM-02 is still running at "
            "154 t/h (10.8 MW total plant load). Cement silos sit at 63% — ample buffer to shift grinding into "
            "tonight's €38/MWh wind trough."
        ),
        "market_cursor_override": "peak",
        "actuators": Actuators(
            kiln_feed_tph=204.0,
            fuel_thermal_mw=114.5,
            alt_fuel_share_pct=66.0,
            id_fan_rpm_pct=83.0,
            mill_throughput_tph=154.0,
            separator_rpm=168.0,
        ),
        "disturbances": Disturbances(
            rdf_moisture_pct=11.5,
            cement_dispatch_tph=108.0,
            frozen_pyrometer_value_c=None,
        ),
        "seed_temp_c": 1444.0,
        "clinker_silo_pct": 56.0,
        "cement_silo_pct": 63.0,
    },
    "wet_rdf_disturbance": {
        "id": "wet_rdf_disturbance",
        "title": "Wet RDF Bunker Pocket (18.8% H₂O) — Free-Lime & O₂ Drift",
        "badge": "PYRO STABILIZATION",
        "summary": (
            "High-moisture RDF fluff from Hall-2 bunker cools the burning zone toward 1,406 °C and displaces "
            "calciner O₂ down to 2.02%, pushing clinker free-lime toward 1.78 wt% (near off-spec limit)."
        ),
        "market_cursor_override": "mid",
        "actuators": Actuators(
            kiln_feed_tph=205.0,
            fuel_thermal_mw=113.5,
            alt_fuel_share_pct=69.0,
            id_fan_rpm_pct=81.5,
            mill_throughput_tph=142.0,
            separator_rpm=165.0,
        ),
        "disturbances": Disturbances(
            rdf_moisture_pct=18.8,
            cement_dispatch_tph=112.0,
            frozen_pyrometer_value_c=None,
        ),
        "seed_temp_c": 1408.0,
        "clinker_silo_pct": 58.0,
        "cement_silo_pct": 59.0,
    },
    "frozen_pyrometer_fault": {
        "id": "frozen_pyrometer_fault",
        "title": "Frozen Optical Pyrometer (TI402A) — Safety Interlock Lockout",
        "badge": "OT FAULT & LOCKOUT",
        "summary": (
            "Purge-air dust buildup froze KLN1_PYRO_TI402A_PV at 1,442.0 °C while actual burning-zone temperature "
            "climbed to 1,478 °C (revealed by kiln torque 624 A & NOx 463 mg/Nm³). Demonstrates OT fault detection "
            "blocking unsafe thermal automation while allowing safe mill optimization."
        ),
        "market_cursor_override": "peak",
        "actuators": Actuators(
            kiln_feed_tph=202.0,
            fuel_thermal_mw=120.5,
            alt_fuel_share_pct=62.0,
            id_fan_rpm_pct=85.0,
            mill_throughput_tph=150.0,
            separator_rpm=166.0,
        ),
        "disturbances": Disturbances(
            rdf_moisture_pct=11.0,
            cement_dispatch_tph=110.0,
            frozen_pyrometer_value_c=1442.0,
        ),
        "seed_temp_c": 1478.0,
        "clinker_silo_pct": 54.0,
        "cement_silo_pct": 62.0,
    },
    "solar_midday_surplus": {
        "id": "solar_midday_surplus",
        "title": "Solar/Wind Midday Trough (€11/MWh) — Green Grinding Bank",
        "badge": "LOW-CARBON GRINDING",
        "summary": (
            "Solar peak depresses DE-LU day-ahead power to €11/MWh (148 gCO₂/kWh) while VRM-02 is idling at "
            "96 t/h. Copilot ramps mill feed + classifier speed to bank EN 197-1 cement inventory before evening peak."
        ),
        "market_cursor_override": "trough",
        "actuators": Actuators(
            kiln_feed_tph=204.0,
            fuel_thermal_mw=114.5,
            alt_fuel_share_pct=66.0,
            id_fan_rpm_pct=82.5,
            mill_throughput_tph=96.0,
            separator_rpm=156.0,
        ),
        "disturbances": Disturbances(
            rdf_moisture_pct=11.5,
            cement_dispatch_tph=115.0,
            frozen_pyrometer_value_c=None,
        ),
        "seed_temp_c": 1445.0,
        "clinker_silo_pct": 67.0,
        "cement_silo_pct": 46.0,
    },
}
