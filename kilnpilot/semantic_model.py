"""ISA-95 semantic plant hierarchy, OT historian tag mappings, and SOP corpus.

Models a 3,200 t/d dry-process cement plant (modeled on German VDZ benchmarks):
  - Area 1: Pyroprocessing (5-stage cyclone preheater, inline calciner, rotary kiln, grate cooler)
  - Area 2: Intermediate & Product Storage (18,000 t clinker silo, 22,000 t CEM I/II silo)
  - Area 3: Finish Grinding (11.5 MW vertical roller cement mill + dynamic separator)
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class TagSpec:
    semantic_id: str
    ot_tag: str
    opc_node: str
    unit_id: str
    area: str
    label: str
    eng_unit: str
    role: str  # "actuator" | "process_var" | "quality_lab" | "inventory" | "market"
    normal_min: float
    normal_max: float
    hard_min: float
    hard_max: float
    max_step_15m: float | None = None
    soft_sensor_hint: str | None = None


ISA95_PLANT: dict[str, Any] = {
    "enterprise": "Brandenburg Zementwerke GmbH",
    "site_id": "DE-BB-RUE-01",
    "site_name": "Werk Rüdersdorf-Nord (Line 1 — 3,200 t/d Clinker)",
    "bidding_zone": "DE-LU",
    "units": [
        {
            "unit_id": "PREHEATER-01",
            "area": "Pyroprocessing",
            "name": "5-Stage Cyclone Preheater & Inline Calciner",
            "upstream": ["RAW-MEAL-SILO"],
            "downstream": ["KILN-01"],
            "rated_capacity": "230 t/h raw meal",
        },
        {
            "unit_id": "KILN-01",
            "area": "Pyroprocessing",
            "name": "Rotary Kiln Ø4.4m × 68m + Multi-Channel Burner",
            "upstream": ["PREHEATER-01"],
            "downstream": ["COOLER-01"],
            "rated_capacity": "138 t/h clinker (3,300 t/d max)",
        },
        {
            "unit_id": "COOLER-01",
            "area": "Pyroprocessing",
            "name": "Reciprocating Grate Clinker Cooler",
            "upstream": ["KILN-01"],
            "downstream": ["SILO-CLNK-01"],
            "rated_capacity": "145 t/h clinker recuperation",
        },
        {
            "unit_id": "SILO-CLNK-01",
            "area": "Storage & Buffer",
            "name": "Clinker Buffer Dome Silo (18,000 t)",
            "upstream": ["COOLER-01"],
            "downstream": ["MILL-02"],
            "rated_capacity": "18,000 t (decouples kiln from grid-flexible grinding)",
        },
        {
            "unit_id": "MILL-02",
            "area": "Finish Grinding",
            "name": "Vertical Roller Cement Mill VRM-11.5MW + High-Eff Separator",
            "upstream": ["SILO-CLNK-01"],
            "downstream": ["SILO-CEM-01"],
            "rated_capacity": "165 t/h CEM II/A-LL 42.5N (11.5 MW drive)",
        },
        {
            "unit_id": "SILO-CEM-01",
            "area": "Storage & Dispatch",
            "name": "Finished Cement Dispatch Silos 1–4 (22,000 t)",
            "upstream": ["MILL-02"],
            "downstream": ["BULK-TRUCK-RAIL-LOADOUT"],
            "rated_capacity": "22,000 t (115 t/h daytime truck/rail SLA)",
        },
    ],
}


TAG_SPECS: dict[str, TagSpec] = {
    spec.semantic_id: spec
    for spec in [
        # --- Actuators (Setpoints controlled by DCS / proposed by Copilot) ---
        TagSpec(
            semantic_id="kiln_feed_tph",
            ot_tag="KLN1_FEED_FIC201_SP",
            opc_node="ns=2;s=PLC_PYRO.FIC201.SP",
            unit_id="KILN-01",
            area="Pyroprocessing",
            label="Kiln Raw Meal Feed",
            eng_unit="t/h",
            role="actuator",
            normal_min=185.0,
            normal_max=218.0,
            hard_min=170.0,
            hard_max=226.0,
            max_step_15m=6.0,
        ),
        TagSpec(
            semantic_id="fuel_thermal_mw",
            ot_tag="KLN1_FUEL_FIC205_MW",
            opc_node="ns=2;s=PLC_PYRO.FIC205.SP",
            unit_id="KILN-01",
            area="Pyroprocessing",
            label="Total Thermal Fuel Firing",
            eng_unit="MW_th",
            role="actuator",
            normal_min=104.0,
            normal_max=124.0,
            hard_min=96.0,
            hard_max=130.0,
            max_step_15m=4.0,
        ),
        TagSpec(
            semantic_id="alt_fuel_share_pct",
            ot_tag="KLN1_RDF_FIC209_RATIO",
            opc_node="ns=2;s=PLC_PYRO.FIC209.SP",
            unit_id="PREHEATER-01",
            area="Pyroprocessing",
            label="Alternative Fuel (RDF/Biomass) Share",
            eng_unit="%",
            role="actuator",
            normal_min=52.0,
            normal_max=74.0,
            hard_min=35.0,
            hard_max=78.0,
            max_step_15m=7.0,
        ),
        TagSpec(
            semantic_id="id_fan_rpm_pct",
            ot_tag="KLN1_IDFAN_SIC310_PCT",
            opc_node="ns=2;s=PLC_PYRO.SIC310.SP",
            unit_id="PREHEATER-01",
            area="Pyroprocessing",
            label="Preheater ID Draft Fan Speed",
            eng_unit="%",
            role="actuator",
            normal_min=74.0,
            normal_max=92.0,
            hard_min=65.0,
            hard_max=97.0,
            max_step_15m=5.0,
        ),
        TagSpec(
            semantic_id="mill_throughput_tph",
            ot_tag="CM2_FEED_FIC801_SP",
            opc_node="ns=3;s=PLC_MILL2.FIC801.SP",
            unit_id="MILL-02",
            area="Finish Grinding",
            label="Cement Mill Feed Setpoint",
            eng_unit="t/h",
            role="actuator",
            normal_min=85.0,
            normal_max=162.0,
            hard_min=0.0,
            hard_max=165.0,
            max_step_15m=45.0,
        ),
        TagSpec(
            semantic_id="separator_rpm",
            ot_tag="CM2_SEP_SIC812_SP",
            opc_node="ns=3;s=PLC_MILL2.SIC812.SP",
            unit_id="MILL-02",
            area="Finish Grinding",
            label="Dynamic Classifier Rotor Speed",
            eng_unit="rpm",
            role="actuator",
            normal_min=148.0,
            normal_max=182.0,
            hard_min=135.0,
            hard_max=195.0,
            max_step_15m=10.0,
        ),
        # --- Process Variables & Quality Sensors ---
        TagSpec(
            semantic_id="burning_zone_temp_c",
            ot_tag="KLN1_PYRO_TI402A_PV",
            opc_node="ns=2;s=PLC_PYRO.TI402A.PV",
            unit_id="KILN-01",
            area="Pyroprocessing",
            label="Burning Zone Optical Pyrometer",
            eng_unit="°C",
            role="process_var",
            normal_min=1420.0,
            normal_max=1465.0,
            hard_min=1400.0,
            hard_max=1485.0,
            soft_sensor_hint="Cross-check via kiln main drive current (KLN1_DRV_II405_AMPS) + thermal NOx gradient per SOP-INST-11.",
        ),
        TagSpec(
            semantic_id="backend_o2_pct",
            ot_tag="KLN1_CALC_AI108_O2",
            opc_node="ns=2;s=PLC_PYRO.AI108.PV",
            unit_id="PREHEATER-01",
            area="Pyroprocessing",
            label="Kiln Inlet / Calciner Exit O₂",
            eng_unit="vol%",
            role="process_var",
            normal_min=2.2,
            normal_max=3.8,
            hard_min=1.8,
            hard_max=5.5,
            soft_sensor_hint="Hard CO explosion trip at <1.5% O₂; minimum 1.8% required for automated firing actions.",
        ),
        TagSpec(
            semantic_id="kiln_drive_amps",
            ot_tag="KLN1_DRV_II405_AMPS",
            opc_node="ns=2;s=PLC_PYRO.II405.PV",
            unit_id="KILN-01",
            area="Pyroprocessing",
            label="Kiln Main Drive Torque Current",
            eng_unit="A",
            role="process_var",
            normal_min=490.0,
            normal_max=625.0,
            hard_min=380.0,
            hard_max=685.0,
        ),
        TagSpec(
            semantic_id="nox_mg_nm3",
            ot_tag="KLN1_STACK_AI501_NOX",
            opc_node="ns=2;s=CEMS.AI501.PV",
            unit_id="PREHEATER-01",
            area="Pyroprocessing",
            label="Stack CEMS NOx (10% O₂ ref)",
            eng_unit="mg/Nm³",
            role="process_var",
            normal_min=290.0,
            normal_max=450.0,
            hard_min=100.0,
            hard_max=480.0,
        ),
        TagSpec(
            semantic_id="free_lime_pct",
            ot_tag="LAB_CLNK_QIC601_FCAO",
            opc_node="ns=4;s=POLAB.QIC601.PV",
            unit_id="COOLER-01",
            area="Pyroprocessing",
            label="AutoLab Clinker Free Lime (f-CaO)",
            eng_unit="wt%",
            role="quality_lab",
            normal_min=0.85,
            normal_max=1.55,
            hard_min=0.65,
            hard_max=1.85,
        ),
        TagSpec(
            semantic_id="blaine_cm2_g",
            ot_tag="CM2_PROD_QIC820_BLAINE",
            opc_node="ns=4;s=POLAB.QIC820.PV",
            unit_id="MILL-02",
            area="Finish Grinding",
            label="Cement Blaine Specific Surface",
            eng_unit="cm²/g",
            role="quality_lab",
            normal_min=3850.0,
            normal_max=4150.0,
            hard_min=3700.0,
            hard_max=4350.0,
        ),
        TagSpec(
            semantic_id="clinker_silo_pct",
            ot_tag="SILO_CLNK_LI701_PCT",
            opc_node="ns=3;s=PLC_SILO.LI701.PV",
            unit_id="SILO-CLNK-01",
            area="Storage & Buffer",
            label="Clinker Dome Inventory Level",
            eng_unit="%",
            role="inventory",
            normal_min=30.0,
            normal_max=84.0,
            hard_min=18.0,
            hard_max=92.0,
        ),
        TagSpec(
            semantic_id="cement_silo_pct",
            ot_tag="SILO_CEM_LI901_PCT",
            opc_node="ns=3;s=PLC_SILO.LI901.PV",
            unit_id="SILO-CEM-01",
            area="Storage & Dispatch",
            label="Finished Cement Silo Inventory",
            eng_unit="%",
            role="inventory",
            normal_min=32.0,
            normal_max=88.0,
            hard_min=22.0,
            hard_max=94.0,
        ),
        TagSpec(
            semantic_id="total_power_mw",
            ot_tag="PLANT_SUB_JI001_MW",
            opc_node="ns=1;s=HV_110KV.JI001.PV",
            unit_id="MILL-02",
            area="Finish Grinding",
            label="110 kV Substation Active Power",
            eng_unit="MW",
            role="process_var",
            normal_min=8.0,
            normal_max=19.8,
            hard_min=4.0,
            hard_max=22.5,
        ),
    ]
}


OT_TO_SEMANTIC: dict[str, str] = {spec.ot_tag: sid for sid, spec in TAG_SPECS.items()}


STANDARD_OPERATING_PROCEDURES: list[dict[str, Any]] = [
    {
        "sop_id": "SOP-KILN-04",
        "title": "Wet RDF / Alternative Fuel Moisture Compensation",
        "unit_id": "KILN-01",
        "keywords": ["rdf", "moisture", "alt_fuel", "free_lime", "burning_zone", "temperature", "wet"],
        "rule_summary": (
            "When RDF moisture exceeds 15% (indicated by burning-zone drop <1,415 °C and rising flue-gas volume "
            "depressing back-end O₂ <2.2%), reduce KLN1_RDF_FIC209_RATIO by 4–7 percentage points, increase total "
            "thermal firing by +1.5 to +3.0 MW_th (coal/petcoke trim), and raise ID fan speed +3–5% until "
            "f-CaO stabilizes below 1.50 wt%."
        ),
        "safety_constraint": "Never increase total fuel firing if KLN1_CALC_AI108_O2 is below 1.9 vol%.",
    },
    {
        "sop_id": "SOP-KILN-09",
        "title": "Calciner & Kiln Inlet O₂ Envelope and CO-Trip Prevention",
        "unit_id": "PREHEATER-01",
        "keywords": ["o2", "oxygen", "co", "trip", "id_fan", "draft", "combustion"],
        "rule_summary": (
            "Maintain calciner exit O₂ (KLN1_CALC_AI108_O2) between 2.2 and 3.6 vol%. Below 1.8 vol%, automated "
            "fuel increases are locked out; raise ID fan speed (KLN1_IDFAN_SIC310_PCT) or trim kiln feed first. "
            "Above 3.9 vol%, excessive false air wastes fan power and thermal energy — trim ID fan speed by 2–4%."
        ),
        "safety_constraint": "Hard electrostatic precipitator / filter CO interlock trips burner at 1.5 vol% O₂.",
    },
    {
        "sop_id": "SOP-INST-11",
        "title": "Optical Pyrometer Freeze Detection & Kiln Torque Soft-Sensor",
        "unit_id": "KILN-01",
        "keywords": ["frozen", "sensor", "pyrometer", "TI402A", "torque", "amps", "slag", "lens"],
        "rule_summary": (
            "Dust build-up or purge-air loss on optical pyrometer KLN1_PYRO_TI402A_PV can cause frozen or clamped "
            "readings (6-sample σ < 0.05 °C while kiln drive amps KLN1_DRV_II405_AMPS and stack NOx drift). "
            "Immediately place automated thermal loops in ADVISORY-ONLY Lockout, estimate true burning-zone state "
            "from kiln torque amps (565 A ≈ 1,440 °C; +1.8 A per +1 °C liquid-phase melt) + CEMS NOx, and dispatch "
            "field operator to clean purge lens."
        ),
        "safety_constraint": "Automated fuel/feed writes MUST be blocked whenever TI402A sensor health != GOOD.",
    },
    {
        "sop_id": "SOP-MILL-03",
        "title": "EPEX Spot DE-LU Tariff-Aware Finish Grinding & Silo Buffer Dispatch",
        "unit_id": "MILL-02",
        "keywords": ["epex", "price", "spot", "electricity", "mill", "grinding", "silo", "peak", "solar", "negative"],
        "rule_summary": (
            "VRM-02 (11.5 MW) is decoupled from continuous kiln operation via the 18,000 t clinker dome and 22,000 t "
            "cement silos. During EPEX Spot DE-LU peaks (>115 €/MWh), throttle CM2_FEED_FIC801_SP down to 85–95 t/h "
            "(or warm standby 0 t/h if cement silo >48% and clinker dome <82%). During renewable troughs (<45 €/MWh), "
            "maximize feed to 158–164 t/h to bank low-cost, low-carbon cement inventory."
        ),
        "safety_constraint": "Keep 6-hour projected SILO_CEM_LI901_PCT >= 24% to guarantee 115 t/h truck/rail SLA.",
    },
    {
        "sop_id": "SOP-ENV-02",
        "title": "17. BImSchV Stack NOx Compliance Ceiling",
        "unit_id": "PREHEATER-01",
        "keywords": ["nox", "emissions", "bimschv", "stack", "overburning", "compliance"],
        "rule_summary": (
            "German 17. BImSchV enforces a strict 500 mg/Nm³ daily average NOx limit (plant internal ceiling: "
            "460 mg/Nm³, hard interlock: 480 mg/Nm³). Thermal NOx rises exponentially above 1,465 °C burning-zone "
            "temperature and >3.8% excess O₂. Trim coal firing or slightly reduce excess O₂ if NOx exceeds 445 mg/Nm³."
        ),
        "safety_constraint": "Reject any setpoint vector projecting stack NOx > 480 mg/Nm³.",
    },
    {
        "sop_id": "SOP-QUAL-01",
        "title": "EN 197-1 Clinker Free-Lime & Cement Blaine Quality Envelope",
        "unit_id": "MILL-02",
        "keywords": ["blaine", "fineness", "separator", "free_lime", "quality", "strength", "en197"],
        "rule_summary": (
            "Target CEM II/A-LL 42.5N Blaine fineness of 3,920–4,080 cm²/g via classifier speed CM2_SEP_SIC812_SP. "
            "Higher mill throughput lowers residence time — compensate +15 t/h mill feed with +4 to +6 rpm separator "
            "speed so 2-day compressive strength stays within spec."
        ),
        "safety_constraint": "Projected Blaine must remain within [3,750, 4,300] cm²/g and f-CaO within [0.70, 1.85]%.",
    },
]


DEFAULT_SHIFT_LOGS: list[dict[str, str]] = [
    {
        "timestamp": "05:40 CET",
        "author": "K. Lehmann (Leitstand Schicht B)",
        "area": "Finish Grinding",
        "note": (
            "Daytime bulk truck dispatch scheduled at ~112 t/h until 19:00. Cement Silos 1–4 sitting healthy at 61%, "
            "Clinker Dome at 58% — full flexibility on VRM-02 for today's EPEX evening ramp."
        ),
    },
    {
        "timestamp": "06:15 CET",
        "author": "M. Nowak (Drehofenmeister)",
        "area": "Pyroprocessing",
        "note": (
            "Switched RDF dosing to Hall-2 shredded fluff bunker. Lab moisture sample came back variable (13–19% H2O). "
            "Watch calciner exit O2 and AutoLab free-lime closely if wet pockets hit burner."
        ),
    },
    {
        "timestamp": "07:05 CET",
        "author": "T. Brandt (EMSR / Instrumentation)",
        "area": "Instrumentation",
        "note": (
            "Purge air compressor on kiln hood optical pyrometer TI402A showed transient pressure dip yesterday; "
            "scheduled lens inspection on afternoon round."
        ),
    },
]


def export_semantic_catalog() -> dict[str, Any]:
    return {
        "plant": ISA95_PLANT,
        "tags": {sid: asdict(spec) for sid, spec in TAG_SPECS.items()},
        "sops": STANDARD_OPERATING_PROCEDURES,
    }
