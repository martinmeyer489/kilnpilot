# KilnPilot — Real-Data Agentic Cement & Heavy-Industry Process Copilot

> **Forward-Deployed Industrial AI Showcase ("Agentic Factory OS") — 134,320 Real Industrial SCADA Rows Across 3 Verticals**  
> Built on **80,882 real 1-minute rotary cement kiln SCADA rows**, **18,398 real 2-minute pulp & paper machine sheet-break SCADA rows**, **35,040 real 15-minute heavy-industry 110 kV substation smart-meter records**, **52 Oxford SFI German cement plant records**, **Bundesnetzagentur MaStR ORC waste-heat assets**, **live CEMEX Rüdersdorf eFÜ CEMS stack telemetry**, **live Open-Meteo weather**, and **live DE-LU EPEX Spot electricity prices**.

![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B_(Zero--Dep_Core)-3776ab?style=flat-square&logo=python&logoColor=white)
![React + TypeScript](https://img.shields.io/badge/Frontend-React_18_%2B_TypeScript-38bdf8?style=flat-square&logo=react&logoColor=black)
![Real Sensor Rows](https://img.shields.io/badge/Real_Industrial_Telemetry-134%2C320_SCADA_Rows-10b981?style=flat-square)
![Compliance](https://img.shields.io/badge/Governance-EU_AI_Act_Art.14_%7C_17._BImSchV_%7C_EN_197--1-f59e0b?style=flat-square)
[![Live Control Room](https://img.shields.io/badge/Live_Demo-kiln.martin--agent.win-10b981?style=flat-square)](https://kiln.martin-agent.win)

![KilnPilot Interactive 3D Cement Plant Control Room](docs/control-room-preview.png)

---

## Interactive 3D Cement Plant & Plain-English Control Room

First-time visitors understand what is happening in 5 seconds via a **Plain-English Situation Hero Banner**, **4 real-factory story presets**, and a live **Three.js WebGL 3D Digital Twin** (`web/src/Kiln3DScene.tsx`, with automatic 2D schematic fallback):
- **4 Selectable 3D Assemblies Driven by Real Sensors:** Raw Meal Silo & 5-Stage Cyclone Preheater Tower, Inline Calciner & Spinning Tail ID Fan, -3.5° Inclined 68 m Rotating Kiln with live burner flame, and Grate Clinker Cooler + 6 MaStR Waste-Heat ORC Skids + 110 kV Grid Pylon.
- **Visual Fault Storytelling & Live What-If Feedback:** 4 camera presets (`Full Plant`, `Preheater Tower`, `Kiln & Flame`, `Cooler & Grid`), frozen-thermocouple beacon & burner safety-lock halo (`Row #2,905`), red hood-blowback particles (`Row #50,989`), and real-time What-If flame/fan animations.
- **4-Color Provenance Badges on Every Card:** `RECORDED SCADA` · `LIVE API` · `OFFICIAL REGISTER` · `MODEL FORECAST`, plus a **"Where is the data from?"** inspector showing raw unmodified CSV/JSON lines per source.

![KilnPilot 3D Safety Lockout — Frozen Thermocouple Beacon](docs/kiln-3d-frozen.png)

---

## Data Lineage & Provenance Inspector ("Where Every Number Comes From")

![KilnPilot 8-Source Data Lineage & Raw Sample Explorer](docs/data-lineage-preview.png)

---

## 8 Real Industrial Data Sources (Zero Synthetic Sensor Streams)

| # | Industrial Data Layer | Real Dataset / Live Feed | Volume / Scope | License / Source |
|---|---|---|---|---|
| **1** | **Rotary Kiln & 5-Stage Preheater/Calciner SCADA** | `data/cement_kiln_scada_2024.csv.gz` — Raw `GB18030`-encoded factory DCS historian export (`2024-03-10` → `2024-05-11`, ~6,500 t/d dry-process clinker line) | **80,882** 1-min rows × **20** real physical PLC & AutoLab sensors | Boost-1.0 ([Zhang & Hao, YSU](https://github.com/YSUzzp/CementCalcinationProcessData)) |
| **2** | **Pulp & Paper Machine Sheet-Break SCADA** | `data/paper_mill_scada_sample.csv.gz` — Real pulp-and-paper manufacturing mill DCS channels (couch vacuum, blade PSI, rotor speed, dryer steam) + binary sheet-break events (`y=1`) | **18,398** 2-min rows · **124** real sheet breaks (`82.9%` precursor recall) | Open Benchmark ([Ranjan et al., ProcessMiner, arXiv:1809.10717](https://arxiv.org/abs/1809.10717)) |
| **3** | **Heavy-Industry 15-Min Substation Smart-Meter SCADA** | `data/industrial_substation_15m_scada.csv.gz` — Active/reactive power (`kWh`, `kVarh`), power factor (`%`), `tCO₂`, and load regime (`Light` / `Medium` / `Maximum`) | **35,040** 15-min intervals (full operational year) | CC BY 4.0 ([UCI #851 — DAEWOO Steel](https://archive.ics.uci.edu/dataset/851/steel+industry+energy+consumption)) |
| **4** | **German Cement Plant Asset Register** | `data/german_cement_plants_sfi.json` — Integrated dry kilns & decoupled grinding plants across Germany (incl. `GACTDEU0012` CEMEX Rüdersdorf 2.5 Mt/yr & `GACTDEU0013` Eisenhüttenstadt 2.0 Mt/yr) | **52** German cement plants (from 3,117 global assets) | CC0 Public Domain ([University of Oxford SFI, Zenodo 8408245](https://zenodo.org/records/8408245)) |
| **5** | **Live German Electricity Spot Market & Carbon** | Sibling `de-energy-live` microservice (`127.0.0.1:8090`) + Fraunhofer ISE Energy-Charts (`api.energy-charts.info/price?bzn=DE-LU`) | **96** × 15-min daily `DE-LU` EPEX Spot `€/MWh` + `gCO₂/kWh` | CC BY 4.0 (SMARD / Bundesnetzagentur / Fraunhofer ISE) |
| **6** | **Registered Plant Waste-Heat ORC Generators** | `data/ruedersdorf_mastr_assets.json` + local Bundesnetzagentur MaStR SQLite index for `ABR909052687248` (`CEMEX Zement GmbH`, `15562 Rüdersdorf`) | **6 × 200 kW** (`1.20 MW`) ORC units (`SEE922838907293`..`SEE927740528307`) + `IKW Rüdersdorf` | Official Register (Bundesnetzagentur MaStR) |
| **7** | **Live Plant Stack CEMS Portal (`eFÜ`)** | Live HTTP byte-stream probe to CEMEX Rüdersdorf's legacy eFÜ CEMS servlet (`efue.de/.../line1_tag`) + official **17. BImSchV** daily permit limits | Live `1150×665` PNG servlet stream + 7 regulated pollutants (`NOx <= 200 mg/Nm³`) | Public Regulatory Disclosure (§ 23 17. BImSchV) |
| **8** | **Live Site Meteorology** | Open-Meteo API at CEMEX Rüdersdorf kiln coordinates (`52.4904°N, 13.8393°E`) | Live 15-min ambient `°C`, `% RH`, `hPa`, `km/h` wind | CC BY 4.0 (`api.open-meteo.com`) |

---

## Cross-Vertical Portability: Pulp & Paper Machine Sheet-Break Guard + 110 kV Substation

![Multi-Vertical Agentic Factory OS](docs/multi-vertical-preview.png)

---

## Day-1 FDE Workbench: Messy Non-English DCS Exports, Real Frozen Sensors & Empirical System-ID

![Day-1 FDE Workbench — 20 Real SCADA Tags & System-ID](docs/fde-workbench-preview.png)

Walking onto an industrial plant floor as a Forward Deployed Engineer means confronting legacy encodings (`GB18030` Chinese DCS column headers or legacy German Java servlets streaming raw `PNG` bytes with `Content-Type: text/html`) and real instrumentation failures:

1. **Sample-and-Hold vs. Genuine Frozen Thermocouples (`kilnpilot/ot_ingestion.py`):**
   - Naive zero-variance detectors fail in cement plants because AutoLab XRF analyzers (`f_CaO`, `铝氧率平均值`) legitimately hold constant values between hourly titrations.
   - KilnPilot distinguishes **sample-and-hold lab/EMS registers** from **continuous DCS thermocouples and motor current transmitters**, automatically catching genuine frozen sensors in the 2024 archive—such as **Row `#2,905` (`2024-03-12 00:25`)**, where `COOL_SEC_TI401_PV` (`二次风温平均值`) freezes flat at `1,071.86 °C` ($\sigma_8 = 0.000$) and `HEAD_FAN_IIC104_PV` freezes at `49.05 A` while raw meal feed (`400.66 t/h`) and kiln drive torque (`766.1 A`) are actively moving, alongside `0.00` Modbus dropouts on `窑系统单位电耗` and `吨熟料标煤耗`.
2. **Pure-Python Empirical Ridge ARX & Soft-Sensor Identification (`kilnpilot/real_data.py`):**
   - At startup (`< 1.5 s`, zero `numpy`/`scipy` dependencies), a Gauss-Jordan Ridge normal-equation solver trains 15-minute ARX transition models and soft-sensor reconstructors across **49,522 clean active-production rows** and evaluates them on a strict **chronological 20% out-of-sample holdout**:
     - **15-min Clinker Free-Lime ARX (`fcao_arx15`):** Holdout **$R^2 = 0.800$** ($\text{MAE} = 0.065\text{ wt\%}$) vs. naive persistence **$R^2 = 0.792$** ($\text{MAE} = 0.044\text{ wt\%}$)
     - **15-min Kiln Inlet Temp ARX (`inlet_arx15`):** Holdout **$R^2 = 0.429$** ($\text{MAE} = 9.23\text{ °C}$) vs. naive persistence **$R^2 = 0.361$** ($\text{MAE} = 6.41\text{ °C}$)
     - **15-min Kiln Hood Draft ARX (`draft_arx15`):** Holdout **$R^2 = 0.713$** ($\text{MAE} = 34.9\text{ Pa}$) vs. naive persistence **$R^2 = 0.713$** ($\text{MAE} = 34.4\text{ Pa}$)
     - **Kiln Specific Power Soft-Sensor (`soft_unit_power_kwh_t`):** Holdout $\text{MAE} = 0.63\text{ kWh/t}$ (~2.4% relative error on `~25.7 kWh/t` steady draw)
   - **Modeling Transparency:**
     - `f_CaO` is an hourly AutoLab sample-and-hold measurement, so short-horizon persistence contributes significantly to 15-min $R^2 = 0.800$.
     - Because observational kiln SCADA is feedback-controlled (collinear coal/feed/fan signals), `predict_arx_15m` in `kilnpilot/real_data.py` pairs the learned Ridge ARX transition with explicit directional physical sensitivity priors (`-0.22 * d_coal_ratio` for free-lime and `-14.5 * d_tail_fan_amps` for hood draft) for counterfactual What-If rollouts.

---

## 4 Genuine Recorded Factory Episodes (Plus Full 80,882-Row Scrubber)

Use the top timeline slider or `+1m Real` / `+15m Real` buttons to scrub to **any minute** between `2024-03-10 00:00` and `2024-05-11 23:59`, or jump directly into 4 real recorded plant episodes:

1. **Row `#43,894` (`2024-04-16 07:31`) — Real Clinker Free-Lime Breach (`f-CaO = 1.87 wt%`):** Recorded under-burning excursion prior to the April 16 afternoon upset (`f-CaO > 1.85 wt%` EN 197-1 limit, drive current down to `475.5 A`). Copilot raises calciner coal (`15.44 → 16.29 t/h`) and trims raw meal feed (`366.4 → 360.4 t/h`) per `SOP-PYRO-01`, driving 1h ARX projected `f-CaO` to `1.42 wt%`.
2. **Row `#2,905` (`2024-03-12 00:25`) — Real Frozen Secondary-Air Thermocouple & `0.00` Meter Dropouts:** Genuine sensor fault during `400.7 t/h` production. **Interlock `IL-03-OT-HEALTH`** hard-blocks automated coal/feed writes (`HTTP 409` server-side enforcement) while displaying Ridge soft-sensor reconstructions (`1,063.8 °C`, `25.61 kWh/t`, `108.4 kgce/t`).
3. **Row `#50,989` (`2024-04-21 05:46`) — Real Kiln Inlet Draft Collapse (`-71.7 Pa`):** Negative draft collapsed from `-321 Pa` to `-71.7 Pa` (near positive hood blowback). Copilot boosts tail ID fan VFD (`82.1 → 85.9 A`) and trims raw meal feed (`360.4 → 354.4 t/h`) per `SOP-DRAFT-02`; 1h ARX projected draft returns to `-345 Pa`.
4. **Row `#13,216` (`2024-03-26 00:13`) — Peak-Efficiency Run (`427.9 t/h`, `96.98 kgce/t`, `f-CaO 1.17%`) + Live DE-LU EPEX Peak:** Evaluates high-efficiency real kiln operation against live German EPEX Spot peaks and CEMEX Rüdersdorf's `1.20 MW` MaStR waste-heat ORC offset.

---

## Deterministic 7-Rule Safety & Regulatory Interlock Gate (`kilnpilot/safety.py`)

| Rule ID | Guardrail | Hard Limit / Specification | Governing SOP / Regulation |
|---|---|---|---|
| `IL-01-BOUNDS` | DCS Feeder & VFD Drive Limits | All 4 real actuators within mechanical min–max | ISA-95 PLC Limits |
| `IL-02-RAMP` | 15-Min Ramp-Rate Guard | Feed $\pm 16\text{ t/h}$ · Coal $\pm 1.4\text{ t/h}$ · Tail Fan $\pm 6\text{ A}$ | `SOP-PYRO-01` |
| `IL-03-OT-HEALTH` | Frozen-Sensor & Dropout Lockout | Blocks thermal writes when continuous loop $\sigma_8 = 0$ | `SOP-INST-03` |
| `IL-04-DRAFT` | Kiln Hood Negative Draft Guard | Projected pressure $\le -110\text{ Pa}$ (target $\le -180\text{ Pa}$) | `SOP-DRAFT-02` |
| `IL-05-BIMSCHV` | Transition Thermal & 17. BImSchV Cap | Kiln inlet `920–1,125 °C` · Rüdersdorf eFÜ `NOx <= 200 mg/Nm³` | **17. BImSchV** / `SOP-ENV-05` |
| `IL-06-EN197-FCAO` | Clinker Free-Lime Sintering Spec | 1h Ridge ARX projected `f-CaO` within `0.55–1.85 wt%` | **EN 197-1** / `SOP-PYRO-01` |
| `IL-07-STOICH` | Coal-to-Meal Stoichiometry & Torque | Calciner coal/meal `3.1–5.4%` · Main drive $\le 980\text{ A}$ | `SOP-GRID-04` |

---

## Quickstart

```bash
# Run real-data unit & safety-interlock test suite
python3 -m unittest discover -s tests -v

# Start server directly (zero pip packages required; UI pre-bundled in web/dist/)
python3 main.py
# Open http://127.0.0.1:8098

# Or run via Docker Compose
docker compose up -d
```
