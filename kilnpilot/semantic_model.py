"""ISA-95 semantic plant hierarchy, 20 real SCADA tag mappings, and plant SOP corpus.

Every tag maps 1-to-1 to one of the 20 real 1-minute PLC/DCS/AutoLab sensor columns in
`data/cement_kiln_scada_2024.csv.gz` (80,882 real rows, 2024-03-10 to 2024-05-11), paired with
German regulatory context (17. BImSchV, EN 197-1, CEMEX Rüdersdorf MaStR ORC & eFÜ CEMS).
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class TagSpec:
    semantic_id: str
    ot_tag: str
    raw_column: str
    opc_node: str
    unit_id: str
    area: str
    label: str
    eng_unit: str
    role: str  # "actuator" | "process_var" | "quality_lab" | "energy_meter"
    normal_min: float
    normal_max: float
    hard_min: float
    hard_max: float
    is_sampled_hold: bool = False  # True for hourly XRF/AutoLab tags like f_CaO where 8-min flatline is normal!
    max_step_15m: float | None = None
    soft_sensor_hint: str | None = None


ISA95_PLANT: dict[str, Any] = {
    "enterprise": "Rüdersdorf / Hebei Reference Pyroprocessing Benchmark",
    "site_id": "DE-BB-15562 / REAL-SCADA-2024",
    "site_name": "6,500 t/d 5-Stage Preheater & Rotary Kiln (80,882 Real 1-Min SCADA Rows + Live DE-LU Grid)",
    "bidding_zone": "DE-LU",
    "units": [
        {
            "unit_id": "PREHEATER-C2-C4",
            "area": "Twin-String Cyclone Preheater",
            "name": "5-Stage Twin-String Preheater (Cyclones C2A, C4A, C4B)",
            "upstream": ["RAW-MEAL-HOIST"],
            "downstream": ["CALCINER-01"],
            "rated_capacity": "435 t/h raw meal (C2A ~408 °C, C4A/C4B ~680–805 °C)",
        },
        {
            "unit_id": "CALCINER-01",
            "area": "Inline Calciner & Exhaust Draft",
            "name": "Inline Calciner + High-Temp ID Fan & Tail VFD Exhaust",
            "upstream": ["PREHEATER-C2-C4"],
            "downstream": ["KILN-01"],
            "rated_capacity": "12–20 t/h pulverized coal firing · -6,000 Pa ID fan suction",
        },
        {
            "unit_id": "KILN-01",
            "area": "Rotary Kiln Pyroprocessing",
            "name": "Rotary Kiln (Main Drive 600–950 A · Inlet ~1,040 °C)",
            "upstream": ["CALCINER-01"],
            "downstream": ["COOLER-ORC-01"],
            "rated_capacity": "~270 t/h clinker (~6,480 t/d) · Hood draft -200 to -440 Pa",
        },
        {
            "unit_id": "COOLER-ORC-01",
            "area": "Clinker Cooler & Waste-Heat ORC",
            "name": "Grate Clinker Cooler + MaStR 6×200 kW Waste-Heat ORC",
            "upstream": ["KILN-01"],
            "downstream": ["AUTOLAB-QIC"],
            "rated_capacity": "Secondary air ~1,080 °C · Tertiary air ~958 °C · 1.20 MW ORC",
        },
    ],
}


# All 20 real sensors from CementCalcinationProcessData.csv (zero synthetic tags!)
TAG_SPECS: dict[str, TagSpec] = {
    spec.semantic_id: spec
    for spec in [
        # --- 4 Real Manipulated Actuators / Control Loops ---
        TagSpec(
            semantic_id="kiln_feed_tph",
            ot_tag="KLN_FEED_FIC101_PV",
            raw_column="喂料量反馈",
            opc_node="ns=2;s=DCS_KILN.FIC101.PV",
            unit_id="PREHEATER-C2-C4",
            area="Pyroprocessing",
            label="Raw Meal Feeding Rate",
            eng_unit="t/h",
            role="actuator",
            normal_min=356.0,
            normal_max=425.0,
            hard_min=310.0,
            hard_max=435.0,
            max_step_15m=16.0,
        ),
        TagSpec(
            semantic_id="calciner_coal_tph",
            ot_tag="CALC_COAL_FIC102_PV",
            raw_column="分解炉煤反馈",
            opc_node="ns=2;s=DCS_CALC.FIC102.PV",
            unit_id="CALCINER-01",
            area="Pyroprocessing",
            label="Calciner Coal Feed Rate",
            eng_unit="t/h",
            role="actuator",
            normal_min=13.5,
            normal_max=18.6,
            hard_min=10.0,
            hard_max=20.2,
            max_step_15m=1.4,
        ),
        TagSpec(
            semantic_id="tail_fan_amps",
            ot_tag="TAIL_IDFAN_IIC103_PV",
            raw_column="尾排风机变频电流反馈",
            opc_node="ns=2;s=DCS_DRAFT.IIC103.PV",
            unit_id="CALCINER-01",
            area="Draft & Exhaust",
            label="Tail Exhaust ID Fan VFD Current",
            eng_unit="A",
            role="actuator",
            normal_min=81.5,
            normal_max=93.5,
            hard_min=70.0,
            hard_max=104.0,
            max_step_15m=6.0,
        ),
        TagSpec(
            semantic_id="head_fan_amps",
            ot_tag="HEAD_FAN_IIC104_PV",
            raw_column="窑头排风机工频电流",
            opc_node="ns=2;s=DCS_COOLER.IIC104.PV",
            unit_id="COOLER-ORC-01",
            area="Clinker Cooler",
            label="Kiln Head Exhaust Fan Current",
            eng_unit="A",
            role="actuator",
            normal_min=48.5,
            normal_max=73.0,
            hard_min=38.0,
            hard_max=84.0,
            max_step_15m=5.5,
        ),
        # --- 16 Real Measured Process Variables, Quality Analyzers & Energy Totalizers ---
        TagSpec(
            semantic_id="free_lime_pct",
            ot_tag="LAB_CLNK_QIC201_FCAO",
            raw_column="f_CaO",
            opc_node="ns=4;s=AUTOLAB.QIC201.PV",
            unit_id="COOLER-ORC-01",
            area="Quality Lab",
            label="Clinker Free-Lime (f-CaO)",
            eng_unit="wt%",
            role="quality_lab",
            normal_min=0.85,
            normal_max=1.55,
            hard_min=0.55,
            hard_max=1.85,
            is_sampled_hold=True,  # Hourly XRF AutoLab sample-and-hold; 0.00 indicates lab dropout
        ),
        TagSpec(
            semantic_id="alumina_iron_ratio",
            ot_tag="LAB_MEAL_QIC202_IM",
            raw_column="铝氧率平均值",
            opc_node="ns=4;s=AUTOLAB.QIC202.PV",
            unit_id="PREHEATER-C2-C4",
            area="Quality Lab",
            label="Raw Meal Alumina-Iron Ratio (IM)",
            eng_unit="ratio",
            role="quality_lab",
            normal_min=0.98,
            normal_max=1.24,
            hard_min=0.70,
            hard_max=1.60,
            is_sampled_hold=True,
        ),
        TagSpec(
            semantic_id="kiln_unit_power_kwh_t",
            ot_tag="KLN_PWR_JIC301_KWHT",
            raw_column="窑系统单位电耗",
            opc_node="ns=3;s=EMS.JIC301.PV",
            unit_id="KILN-01",
            area="Energy Metering",
            label="Kiln System Specific Power",
            eng_unit="kWh/t",
            role="energy_meter",
            normal_min=22.5,
            normal_max=27.8,
            hard_min=15.0,
            hard_max=36.0,
            is_sampled_hold=True,
            soft_sensor_hint="Reconstructed via Ridge soft-sensor from drive & fan currents (MAE 0.62 kWh/t) on 0.00 meter dropouts.",
        ),
        TagSpec(
            semantic_id="std_coal_kgce_t",
            ot_tag="KLN_COAL_FIQ302_KGCE",
            raw_column="吨熟料标煤耗",
            opc_node="ns=3;s=EMS.FIQ302.PV",
            unit_id="CALCINER-01",
            area="Energy Metering",
            label="Specific Standard Coal Consumption",
            eng_unit="kgce/t",
            role="energy_meter",
            normal_min=95.0,
            normal_max=113.0,
            hard_min=85.0,
            hard_max=128.0,
            is_sampled_hold=True,
            soft_sensor_hint="Reconstructed from calciner coal / raw-meal feed ratio when totalizer reports 0.00.",
        ),
        TagSpec(
            semantic_id="secondary_air_temp_c",
            ot_tag="COOL_SEC_TI401_PV",
            raw_column="二次风温平均值",
            opc_node="ns=2;s=DCS_COOLER.TI401.PV",
            unit_id="COOLER-ORC-01",
            area="Clinker Cooler",
            label="Secondary Combustion Air Temp",
            eng_unit="°C",
            role="process_var",
            normal_min=1005.0,
            normal_max=1135.0,
            hard_min=900.0,
            hard_max=1220.0,
            soft_sensor_hint="Real frozen plateau at 1,071.86 °C detected via 8-min σ=0.000; cross-checked with Tertiary Air + Kiln Amps.",
        ),
        TagSpec(
            semantic_id="tertiary_air_temp_c",
            ot_tag="CALC_TERT_TI402_PV",
            raw_column="三次风温",
            opc_node="ns=2;s=DCS_CALC.TI402.PV",
            unit_id="COOLER-ORC-01",
            area="Clinker Cooler",
            label="Tertiary Air Duct Temperature",
            eng_unit="°C",
            role="process_var",
            normal_min=860.0,
            normal_max=1010.0,
            hard_min=750.0,
            hard_max=1150.0,
        ),
        TagSpec(
            semantic_id="kiln_inlet_temp_c",
            ot_tag="KLN_INLET_TI403_PV",
            raw_column="窑尾温度平均值",
            opc_node="ns=2;s=DCS_KILN.TI403.PV",
            unit_id="KILN-01",
            area="Pyroprocessing",
            label="Kiln Inlet / Transition Chamber Temp",
            eng_unit="°C",
            role="process_var",
            normal_min=995.0,
            normal_max=1075.0,
            hard_min=920.0,
            hard_max=1125.0,
        ),
        TagSpec(
            semantic_id="c4a_outlet_temp_c",
            ot_tag="PH_C4A_TI404_PV",
            raw_column="C4A出口温度",
            opc_node="ns=2;s=DCS_PH.TI404.PV",
            unit_id="PREHEATER-C2-C4",
            area="Preheater",
            label="Cyclone Stage-4A Outlet Temp",
            eng_unit="°C",
            role="process_var",
            normal_min=620.0,
            normal_max=765.0,
            hard_min=520.0,
            hard_max=885.0,
        ),
        TagSpec(
            semantic_id="c4b_outlet_temp_c",
            ot_tag="PH_C4B_TI405_PV",
            raw_column="C4B出口温度",
            opc_node="ns=2;s=DCS_PH.TI405.PV",
            unit_id="PREHEATER-C2-C4",
            area="Preheater",
            label="Cyclone Stage-4B Outlet Temp",
            eng_unit="°C",
            role="process_var",
            normal_min=680.0,
            normal_max=815.0,
            hard_min=550.0,
            hard_max=895.0,
        ),
        TagSpec(
            semantic_id="c2a_outlet_temp_c",
            ot_tag="PH_C2A_TI406_PV",
            raw_column="C2A出口温度",
            opc_node="ns=2;s=DCS_PH.TI406.PV",
            unit_id="PREHEATER-C2-C4",
            area="Preheater",
            label="Cyclone Stage-2A Outlet Temp",
            eng_unit="°C",
            role="process_var",
            normal_min=395.0,
            normal_max=426.0,
            hard_min=320.0,
            hard_max=490.0,
        ),
        TagSpec(
            semantic_id="id_fan_inlet_temp_c",
            ot_tag="IDFAN_IN_TI407_PV",
            raw_column="高温风机入口气体温度",
            opc_node="ns=2;s=DCS_DRAFT.TI407.PV",
            unit_id="CALCINER-01",
            area="Draft & Exhaust",
            label="High-Temp ID Fan Inlet Gas Temp",
            eng_unit="°C",
            role="process_var",
            normal_min=202.0,
            normal_max=217.0,
            hard_min=160.0,
            hard_max=255.0,
        ),
        TagSpec(
            semantic_id="kiln_drive_amps",
            ot_tag="KLN_DRV_II501_PV",
            raw_column="窑电流平均值",
            opc_node="ns=2;s=DCS_KILN.II501.PV",
            unit_id="KILN-01",
            area="Pyroprocessing",
            label="Rotary Kiln Main Drive Current",
            eng_unit="A",
            role="process_var",
            normal_min=600.0,
            normal_max=860.0,
            hard_min=420.0,
            hard_max=980.0,
        ),
        TagSpec(
            semantic_id="feed_hoist_amps",
            ot_tag="MEAL_HOIST_II502_PV",
            raw_column="窑喂料提升机电流",
            opc_node="ns=2;s=DCS_PH.II502.PV",
            unit_id="PREHEATER-C2-C4",
            area="Preheater",
            label="Kiln Feed Bucket Hoist Current",
            eng_unit="A",
            role="process_var",
            normal_min=185.0,
            normal_max=216.0,
            hard_min=120.0,
            hard_max=260.0,
        ),
        TagSpec(
            semantic_id="kiln_hood_draft_pa",
            ot_tag="KLN_INLET_PI601_PA",
            raw_column="窑尾负压",
            opc_node="ns=2;s=DCS_KILN.PI601.PV",
            unit_id="KILN-01",
            area="Draft & Exhaust",
            label="Kiln Inlet / Transition Negative Draft",
            eng_unit="Pa",
            role="process_var",
            normal_min=-445.0,
            normal_max=-195.0,
            hard_min=-590.0,
            hard_max=-110.0,  # Above -110 Pa risks positive hood puffing / dust blowback & CO hazard!
        ),
        TagSpec(
            semantic_id="c2a_outlet_press_pa",
            ot_tag="PH_C2A_PI602_PA",
            raw_column="C2A出口压力",
            opc_node="ns=2;s=DCS_PH.PI602.PV",
            unit_id="PREHEATER-C2-C4",
            area="Preheater",
            label="Cyclone Stage-2A Outlet Pressure",
            eng_unit="Pa",
            role="process_var",
            normal_min=-3180.0,
            normal_max=-2580.0,
            hard_min=-3600.0,
            hard_max=-1800.0,
        ),
        TagSpec(
            semantic_id="id_fan_inlet_press_pa",
            ot_tag="IDFAN_IN_PI603_PA",
            raw_column="高温风机入口气体压力",
            opc_node="ns=2;s=DCS_DRAFT.PI603.PV",
            unit_id="CALCINER-01",
            area="Draft & Exhaust",
            label="High-Temp ID Fan Suction Pressure",
            eng_unit="Pa",
            role="process_var",
            normal_min=-6100.0,
            normal_max=-5150.0,
            hard_min=-6450.0,
            hard_max=-3800.0,
        ),
    ]
}


STANDARD_OPERATING_PROCEDURES: list[dict[str, Any]] = [
    {
        "sop_id": "SOP-PYRO-01",
        "title": "Off-Spec Clinker Free-Lime (f-CaO > 1.55 wt%) & Cold Kiln Recovery",
        "unit_id": "KILN-01",
        "source_doc": "KilnOps Operating Manual Rev. 2024.3",
        "section": "Section 4.2",
        "keywords": ["f_cao", "free_lime", "underburning", "coal", "calciner", "quality", "en197"],
        "rule_summary": (
            "When AutoLab f-CaO (LAB_CLNK_QIC201_FCAO) exceeds 1.55 wt% (or breaches the 1.85 wt% EN 197-1 ceiling, "
            "as seen in real historian episode 2024-04-16 07:31 @ 1.87 wt% & 475 A drive torque), increase calciner "
            "coal firing (CALC_COAL_FIC102_PV) by +0.6 to +1.2 t/h and/or trim raw meal feed (KLN_FEED_FIC101_PV) by "
            "-6 to -12 t/h while maintaining tail ID fan draft <= -200 Pa."
        ),
        "safety_constraint": "15-min ramp cap: max +1.4 t/h coal and max ±16 t/h raw meal feed per cycle.",
        "passages": [
            {
                "section_id": "4.2.1",
                "heading": "Free-Lime Excursion Detection & Sintering Heat Recovery",
                "text": (
                    "When hourly AutoLab XRF clinker free-lime (LAB_CLNK_QIC201_FCAO / f-CaO) exceeds the 1.55 wt% "
                    "operating target or breaches the 1.85 wt% EN 197-1 ceiling alongside low rotary kiln drive current "
                    "(KLN_DRV_II501_PV < 560 A), the burning zone is under-fired. Increase calciner pulverized coal "
                    "feed (CALC_COAL_FIC102_PV) by +0.60 to +1.20 t/h and trim raw meal feed (KLN_FEED_FIC101_PV) by "
                    "-6.0 to -12.0 t/h to raise specific burning heat per ton of clinker."
                ),
            },
            {
                "section_id": "4.2.2",
                "heading": "15-Minute Ramp Caps & Exhaust Draft Coupling",
                "text": (
                    "All pyrolysis recovery actions must respect 15-minute ramp-rate caps (max +1.4 t/h coal, "
                    "max ±16.0 t/h raw meal feed, max ±6.0 A tail ID fan) to avoid preheater cyclone meal flushes "
                    "and refractory thermal shock. Pair coal increases with tail ID fan current (TAIL_IDFAN_IIC103_PV) "
                    "adjustment so kiln inlet negative draft stays <= -185 Pa."
                ),
            },
        ],
    },
    {
        "sop_id": "SOP-DRAFT-02",
        "title": "Kiln Inlet Negative Draft Collapse & Blowback Prevention",
        "unit_id": "CALCINER-01",
        "source_doc": "KilnOps Operating Manual Rev. 2024.3",
        "section": "Section 5.1",
        "keywords": ["draft", "pressure", "hood", "negative", "puffing", "tail_fan", "pi601"],
        "rule_summary": (
            "Maintain kiln inlet negative pressure (KLN_INLET_PI601_PA) between -445 and -195 Pa. When draft "
            "collapses above -130 Pa (such as real episode 2024-04-21 05:46 @ -71.7 Pa), immediately raise tail "
            "exhaust ID fan VFD current (TAIL_IDFAN_IIC103_PV) by +3.5 to +5.5 A and trim raw meal feed by -8 to -14 t/h "
            "to prevent positive hood blowback and incomplete calciner combustion."
        ),
        "safety_constraint": "Hard interlock blocks any coal increase or fan reduction projecting draft > -110 Pa.",
        "passages": [
            {
                "section_id": "5.1.1",
                "heading": "Kiln Inlet Negative Draft Envelope & Collapse Recovery",
                "text": (
                    "Maintain kiln inlet transition-chamber negative suction pressure (KLN_INLET_PI601_PA) within "
                    "-445 to -195 Pa (operating target <= -185 Pa). When draft collapses above -170 Pa or crosses "
                    "-130 Pa toward zero pressure, immediately increase tail exhaust ID fan VFD current "
                    "(TAIL_IDFAN_IIC103_PV) by +3.5 to +5.5 A and trim raw meal feed by -6.0 to -14.0 t/h."
                ),
            },
            {
                "section_id": "5.1.2",
                "heading": "Positive Hood Blowback & CO Back-Flow Hard Interlock",
                "text": (
                    "Loss of negative kiln hood draft risks positive-pressure hot dust puffing, flame instability, "
                    "and toxic CO blowback into firing-floor inspection ports. Deterministic interlock IL-04-DRAFT "
                    "strictly blocks any setpoint proposal whose projected worst pressure exceeds -110 Pa, and blocks "
                    "fuel increases or ID fan reductions during active draft collapse."
                ),
            },
        ],
    },
    {
        "sop_id": "SOP-INST-03",
        "title": "Frozen Thermocouple & Energy Totalizer Dropout Lockout",
        "unit_id": "COOLER-ORC-01",
        "source_doc": "Instrumentation & Control Handbook v4.1",
        "section": "Section 3.4",
        "keywords": ["frozen", "dropout", "sensor", "ti401", "secondary_air", "zero", "soft_sensor"],
        "rule_summary": (
            "Continuous DCS thermocouples and fan current transmitters must exhibit non-zero 8-minute rolling variance "
            "(σ > 0) during active kiln feed (>330 t/h). If COOL_SEC_TI401_PV freezes (e.g., real 2024-03-12 00:25 plateau "
            "at 1,071.86 °C with σ=0.000) or energy meters report 0.00, place automated coal/feed writes in "
            "ADVISORY LOCKOUT and display Ridge soft-sensor reconstructions trained on clean active historian rows."
        ),
        "safety_constraint": "Automated fuel/feed writes are HARD-BLOCKED whenever a continuous thermal/fan sensor is FROZEN.",
        "passages": [
            {
                "section_id": "3.4.1",
                "heading": "Frozen Thermocouple Detection & Thermal Advisory Lockout",
                "text": (
                    "Continuous DCS thermocouples and fan current transmitters (including secondary air "
                    "COOL_SEC_TI401_PV, inlet TI403, cyclone TI404/TI405, kiln drive amps, and fan currents) must "
                    "exhibit non-zero 8-minute rolling standard deviation (sigma > 0) whenever active raw meal feed "
                    "is >= 280 t/h. A flatline plateau (such as TI401 frozen at 1,071.86 °C with sigma = 0.000) "
                    "triggers Interlock IL-03-OT-HEALTH and hard-blocks automated writes to coal and raw meal feed loops."
                ),
            },
            {
                "section_id": "3.4.2",
                "heading": "0.00 Modbus Totalizer Dropouts & Ridge Soft-Sensor Fallback",
                "text": (
                    "When energy or fuel totalizers (KLN_PWR_JIC301_KWHT in kWh/t or KLN_COAL_FIQ302_KGCE in kgce/t) "
                    "report 0.00 communication dropouts during active kiln runs, flag DROPOUT status and substitute "
                    "empirical Ridge soft-sensor reconstructions derived from tertiary air, kiln drive amps, hoist "
                    "current, and cyclone temperatures while keeping frozen thermal actuators locked."
                ),
            },
        ],
    },
    {
        "sop_id": "SOP-GRID-04",
        "title": "EPEX Spot DE-LU Tariff & MaStR Waste-Heat ORC Power Optimization",
        "unit_id": "KILN-01",
        "source_doc": "Energy & Grid Dispatch Procedure",
        "section": "Section 2.3",
        "keywords": ["epex", "price", "spot", "power", "orc", "mastr", "electricity", "tariff"],
        "rule_summary": (
            "During extreme DE-LU EPEX Spot peaks (>150 €/MWh), trim excessive ID/cooler fan overdrive and hold "
            "steady high-efficiency kiln feed around 412–425 t/h while leveraging the site's 1.20 MW MaStR-registered "
            "Organic Rankine Cycle (6 × 200 kW waste-heat recovery units) to reduce net 110 kV grid import."
        ),
        "safety_constraint": "Never sacrifice negative draft (< -180 Pa) or clinker f-CaO (<= 1.85 wt%) for fan power savings.",
        "passages": [
            {
                "section_id": "2.3.1",
                "heading": "DE-LU EPEX Spot Peak Shaving & Fan VFD Trimming",
                "text": (
                    "When live DE-LU EPEX Spot wholesale electricity prices spike (>= 120 €/MWh or > 150 €/MWh) "
                    "during steady healthy kiln operation (f-CaO 0.70–1.45 wt% and strong negative draft <= -245 Pa), "
                    "trim unnecessary tail ID fan (TAIL_IDFAN_IIC103_PV) and cooler head fan (HEAD_FAN_IIC104_PV) "
                    "VFD overdrive and minor over-burning coal excess to cut hourly electricity cost and grid CO2."
                ),
            },
            {
                "section_id": "2.3.2",
                "heading": "MaStR Waste-Heat ORC Offset & Quality-First Guardrails",
                "text": (
                    "Net 110 kV grid import deducts CEMEX Rüdersdorf's 6 x 200 kW (1.20 MW) MaStR-registered Organic "
                    "Rankine Cycle waste-heat power generation whenever active feed exceeds 250 t/h. Under 4-tier "
                    "lexicographic optimization, electricity and CO2 arbitrage only operates after safety interlocks "
                    "(Tier 1) and clinker f-CaO <= 1.55 wt% / draft <= -185 Pa targets (Tier 2) are fully satisfied."
                ),
            },
        ],
    },
    {
        "sop_id": "SOP-ENV-05",
        "title": "17. BImSchV Daily Stack Ceiling & Thermal Over-Burning Cap",
        "unit_id": "KILN-01",
        "source_doc": "Environmental Permit Compliance Guide (17. BImSchV)",
        "section": "Section 6.1",
        "keywords": ["bimschv", "efue", "nox", "inlet_temp", "emissions", "ruedersdorf"],
        "rule_summary": (
            "CEMEX Rüdersdorf's official eFÜ 17. BImSchV permit enforces daily limits of NOx <= 200 mg/Nm³, "
            "NH3 <= 30 mg/Nm³, Staub <= 10 mg/Nm³, and CO <= 800 mg/Nm³. Keep kiln inlet temperature "
            "(KLN_INLET_TI403_PV) <= 1,110 °C to curb thermal NOx formation and cyclone alkali coating build-up."
        ),
        "safety_constraint": "Reject any setpoint vector projecting kiln inlet temperature > 1,125 °C.",
        "passages": [
            {
                "section_id": "6.1.1",
                "heading": "17. BImSchV Statutory Daily Stack Emission Ceilings",
                "text": (
                    "CEMEX Rüdersdorf Kiln Line 1 operates under 17. BImSchV statutory 24-hour daily mean limits "
                    "monitored via the eFÜ CEMS portal: NOx (as NO2) <= 200 mg/Nm3, NH3 slip <= 30 mg/Nm3, total "
                    "dust (Staub) <= 10 mg/Nm3, SO2 <= 350 mg/Nm3, TOC <= 30 mg/Nm3, Hg <= 30 ug/Nm3, and "
                    "CO <= 800 mg/Nm3."
                ),
            },
            {
                "section_id": "6.1.2",
                "heading": "Kiln Inlet Thermal Ceiling & Alkali Coating Prevention",
                "text": (
                    "Keep kiln inlet / transition-chamber gas temperature (KLN_INLET_TI403_PV) within 920–1,110 °C "
                    "(target <= 1,095 °C) to suppress thermal NOx formation, maintain SNCR efficiency, and prevent "
                    "cyclone alkali coating ring build-up. Interlock IL-05-BIMSCHV strictly rejects any setpoint "
                    "trajectory projecting inlet temperature > 1,125 °C or < 920 °C."
                ),
            },
        ],
    },
]


DEFAULT_SHIFT_LOGS: list[dict[str, str]] = [
    {
        "timestamp": "2024-04-16 07:15",
        "author": "M. Nowak (Drehofenmeister)",
        "area": "Pyroprocessing",
        "note": (
            "2024 SCADA archive replay note (Row #43,894 episode): Morning AutoLab XRF titration jumped to "
            "f-CaO = 1.87 wt% (>1.85 wt% EN 197-1 limit) as main kiln drive current dipped to 475 A — burning "
            "zone running cold relative to 366 t/h raw meal feed."
        ),
    },
    {
        "timestamp": "2024-03-12 00:10",
        "author": "T. Brandt (EMSR / Instrumentation)",
        "area": "Instrumentation",
        "note": (
            "2024 SCADA archive replay anomaly note (Row #2,905 episode): Secondary air thermocouple TI401 "
            "clamped flat at 1,071.86 °C (8-min sigma = 0.000) and EMS kWh/t + kgce/t totalizer registers "
            "dropped to 0.00 — IL-03 advisory lockout active, use Ridge soft-sensor cross-check."
        ),
    },
    {
        "timestamp": "Live Context",
        "author": "DE-LU Grid & Rüdersdorf Site Bridge",
        "area": "Energy & Environment",
        "note": (
            "Replay boundary: 2024 Hebei 1-minute kiln SCADA telemetry (Zhang & Hao, YSU) is paired for "
            "simulation with live DE-LU EPEX Spot tariffs, CEMEX Rüdersdorf MaStR 6×200 kW ORC units "
            "(ABR909052687248), Open-Meteo site weather, and Rüdersdorf 17. BImSchV eFÜ limits."
        ),
    },
]


def export_semantic_catalog() -> dict[str, Any]:
    return {
        "plant": ISA95_PLANT,
        "tags": {sid: asdict(spec) for sid, spec in TAG_SPECS.items()},
        "sops": STANDARD_OPERATING_PROCEDURES,
    }
