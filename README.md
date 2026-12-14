# KilnPilot — Industrial AI Copilot for Historical Rotary Cement Kiln Diagnostics & Live Grid Decision Support

**KilnPilot** is an industrial AI copilot for diagnosing plant anomalies and evaluating operational decisions on **historical rotary cement kiln SCADA** paired with **separate live European electricity grid feeds, site weather, and official German industrial asset & emissions registers**.

> [!WARNING]
> **Historical Replay — Simulation Only & Non-SIL Safety Notice**  
> - **Simulation Only:** All kiln sensors come from a 2024 historical SCADA archive (*Zhang & Hao, Hebei, China*) paired for replay simulation with public German asset registers (*CEMEX Rüdersdorf MaStR & eFÜ*) and live European power/weather feeds. **Never interpret the Hebei kiln SCADA archive as actual CEMEX operating data.**  
> - **No Physical Plant Control:** Approving or rejecting setpoints updates only the replay simulation state and SQLite audit log; KilnPilot never writes to a physical PLC/DCS.  
> - **Not a Certified Safety System:** The 7 deterministic checks (`kilnpilot/safety.py`) are **application-level software guardrails** for replay evaluation — **not a certified SIL / IEC 61508 Safety Instrumented System (SIS)**.

![Python 3.11+ & 3.13](https://img.shields.io/badge/Python-3.11_%7C_3.13_(Zero--Dep_Core)-3776ab?style=flat-square&logo=python&logoColor=white)
![React + TypeScript](https://img.shields.io/badge/Frontend-React_18_%2B_TypeScript-38bdf8?style=flat-square&logo=react&logoColor=black)
![Replay Simulation](https://img.shields.io/badge/Mode-Historical_Replay_Simulation-f59e0b?style=flat-square)
![10 Data Sources](https://img.shields.io/badge/Data_Lineage-10_Cataloged_Sources-10b981?style=flat-square)
[![Live Demo](https://img.shields.io/badge/Live_Demo-kiln.martin--agent.win-10b981?style=flat-square)](https://kiln.martin-agent.win)

![KilnPilot Executive B2B Investigation Overview](docs/control-room-preview.png)

---

## 10-Source Data Provenance Matrix (Strict Historical vs. Live Separation)

Every numeric stream in the UI is tracked in the **Data Sources** tab (`web/src/DataLineagePanel.tsx`) with its data type, status (`Historical` / `Live` / `Fallback` / `Official Register`), source timestamp, retrieval UTC timestamp, and fallback flag:

| Source | Data Type | Origin / Scope | Status | Timestamp / Cadence | License |
|---|---|---|---|---|---|
| **1. Rotary Cement Kiln & Calciner SCADA** (`data/cement_kiln_scada_2024.csv.gz`) | Historical Time-Series (CSV) | **80,882** 1-min rows × 20 PLC & AutoLab sensors from a Hebei dry-process kiln *(explicitly NOT CEMEX operating data)* | **Historical** | `2024-03-10` → `2024-05-11` (1-min) | Boost-1.0 ([Zhang & Hao, YSU](https://github.com/YSUzzp/CementCalcinationProcessData)) |
| **2. Pulp & Paper Machine Sheet-Break SCADA** (`data/paper_mill_scada_sample.csv.gz`) | Historical Time-Series (CSV) | **18,398** 2-min rows × 12 channels with **124** `y=1` sheet-break events | **Historical** | Historical archive (2-min) | Open Benchmark ([Ranjan et al., arXiv:1809.10717](https://arxiv.org/abs/1809.10717)) |
| **3. Heavy-Industry 110 kV Substation SCADA** (`data/industrial_substation_15m_scada.csv.gz`) | Historical Smart-Meter (CSV) | **35,040** 15-min intervals (`kWh`, `kVarh`, power factor, load class — DAEWOO Steel) | **Historical** | 1 full operational year (15-min) | CC BY 4.0 ([UCI #851](https://archive.ics.uci.edu/dataset/851/steel+industry+energy+consumption)) |
| **4. German Cement Plant Asset Register** (`data/german_cement_plants_sfi.json`) | Official / Research Asset Register | **52** German cement plants extracted from Oxford Spatial Finance Initiative | **Official Register** | Static snapshot | CC0 ([Oxford SFI, Zenodo 8408245](https://zenodo.org/records/8408245)) |
| **5. Bundesnetzagentur MaStR — CEMEX Rüdersdorf ORC** (`data/ruedersdorf_mastr_assets.json` + SQLite) | Official Asset Register | **6 × 200 kW (`1.20 MW`)** registered ORC waste-heat units (`ABR909052687248`, `15562 Rüdersdorf`) | **Official Register** | Static MaStR extract | Bundesnetzagentur MaStR |
| **6. CEMEX Rüdersdorf eFÜ Stack CEMS & 17. BImSchV** (`efue.de` servlet + permit limits) | Live Portal Probe & Regulatory Limits | Live HTTP probe checking raw PNG magic bytes (`1150×665`) + 7 statutory 17. BImSchV daily limits (`NOx ≤ 200 mg/Nm³`) | **Live / Official Register** | Live HTTP check (cached TTL) | § 23 17. BImSchV Public Disclosure |
| **7. German DE-LU EPEX Spot & Grid Generation** (`api.energy-charts.info`) | Live Market & Grid API | 15-min `DE-LU` day-ahead power price (`€/MWh`), public power mix, and carbon intensity (`gCO₂/kWh`) | **Live** *(or Fallback in offline mode)* | Live 15-min / 15-min refresh | CC BY 4.0 (Fraunhofer ISE / SMARD) |
| **8. Open-Meteo Site Meteorology** (`52.4904°N, 13.8393°E`) | Live Weather API | Ambient temperature (`°C`), humidity (`%`), pressure (`hPa`), wind (`km/h`) at Rüdersdorf coordinates | **Live** *(or Fallback in offline mode)* | Live 15-min observations | CC BY 4.0 ([Open-Meteo](https://open-meteo.com)) |
| **9. UK Elexon Insights BMRS** (`data.elexon.co.uk`) | Live European Grid API | System frequency (`Hz`, 15 s), individual plant dispatch (`BOALF`, 1 min), and generation mix (`FUELINST`, 5 min) | **Live** *(or Fallback in offline mode)* | Live 15 s – 5 min | Elexon Open Data |
| **10. Denmark Energinet `PowerSystemRightNow`** (`api.energidataservice.dk`) | Live European Grid API | 1-min power system SCADA, central/decentralized generation (`MW`), cross-border flows, and `gCO₂/kWh` | **Live** *(or Fallback in offline mode)* | Live 1-min SCADA | Energinet Open Data |

![KilnPilot Data Lineage & Provenance Explorer](docs/data-lineage-preview.png)

---

## Rolling-Origin Model Evaluation & Uncertainty Quantification

Industrial time-series evaluation fails when short-horizon autocorrelation or sample-and-hold lab assays disguise model performance. KilnPilot evaluates every empirical predictor in `kilnpilot/real_data.py` under strict **time-series discipline**:

- **4-Fold Expanding Rolling-Origin CV with a 240-Minute Purge Gap:** Training windows expand chronologically (`45%` / `58%` / `72%` / `86%`), separated from each validation fold by a **240-minute (4-hour) purge gap** to prevent temporal leakage across multi-hour thermal inertia and lab-assay holds.
- **Exact Active Row Accounting:** From **80,882** raw SCADA rows, **49,562** active-production rows meet eligibility filters (counted at stride 1) and **12,380** stride-4 sampled observations (`44,635` eligible / `11,159` sampled at 60-min horizon) enter rolling-origin validation and fitting — reported directly in both the **Sensors** and **Data Sources** tabs.
- **Unfloored $R^2$ Honesty:** Negative out-of-sample $R^2$ values are never clipped to zero — e.g. train-mean baselines honestly report negative $R^2$ (`-0.029` to `-0.598`).
- **80% Conformal Prediction Intervals (`±PI80`):** Empirical out-of-fold residual quantiles provide calibrated `±PI80` half-widths propagated onto 1-hour forecasts in the UI.
- **60-Minute True Assay Horizon (`fcao_arx60`):** Because `f_CaO` is an hourly AutoLab XRF assay held constant across 1-minute SCADA rows, 15-minute metrics are dominated by carry-forward persistence. Highlighting `fcao_arx60` evaluates genuine 60-minute quality transitions beyond XRF hold intervals.

### Verified 4-Fold Purged Rolling-Origin Benchmark Results

| Target (Horizon) | Eval Samples | Best Model | Model MAE / $R^2$ | Naive Persistence / Mean MAE / $R^2$ | `±PI80` (Fold-4 Cov.) |
|---|---|---|---|---|---|
| **4. `thermal_energy_gbdt`** *(0 min non-fuel baseline)* | `3,892` *(stride-8)* | **Hist-GBDT (`depth=2, 16 trees`)** | **`0.1692 GJ/t`** / `-0.0501` | `0.1940` / `-0.1999` *(Train-Mean)*, `0.1694` / `-0.0942` *(Std-Ridge)* | `±0.2313 GJ/t` (`62.4%`) |
| **`fcao_arx60`** *(60 min true assay)* | `5,902` | **Huber-Ridge** | **`0.1628`** / **`+0.223`** | `0.1775` / `+0.028` *(Persistence)* | `±0.283 wt%` (`75.7%`) |
| `fcao_arx15` *(15 min hold-dominated)* | `6,592` | Delta-Ridge | `0.0577` / `+0.774` | `0.0441` / `+0.760` *(Persistence)* | `±0.059 wt%` (`76.7%`) |
| **`inlet_arx15`** *(15 min inlet temp)* | `6,592` | **Stationary Huber-Ridge** | **`4.90 °C`** / `+0.627` | `5.11 °C` / `+0.635` *(Persistence)* | `±6.67 °C` (`69.0%`) |
| **`draft_arx15`** *(15 min hood draft)* | `6,592` | **Delta-Ridge** | **`23.8 Pa`** / **`+0.876`** | `26.9 Pa` / `+0.834` *(Persistence)* | `±36.7 Pa` (`56.1%`) |
| `soft_unit_power_kwh_t` *(0 min backup)* | `6,592` | **Standardized Ridge** | **`0.400 kWh/t`** / **`+0.429`** | `0.833 kWh/t` / `-0.598` *(Train-Mean)* | `±0.59 kWh/t` (`83.1%`) |
| `soft_std_coal_kgce_t` *(0 min backup)* | `6,592` | **Standardized Ridge** | **`5.65 kgce/t`** / **`+0.086`** | `7.24 kgce/t` / `-0.186` *(Train-Mean)* | `±8.30 kgce/t` (`50.7%`) |
| `soft_secondary_air_c` *(0 min backup)* | `6,404` | **Standardized Ridge** | **`28.3 °C`** / **`+0.048`** | `28.6 °C` / `-0.029` *(Train-Mean)* | `±44.9 °C` (`55.5%`) |

*(Note: `thermal_energy_gbdt` trains over `58,316` eligible stride-1 / `7,286` sampled stride-8 active rows and deliberately excludes fuel-firing tags so excess firing appears as positive `actual - expected` residual; unfloored out-of-fold $R^2$ `-0.0501` improves on `Train-Mean` `-0.1999` and `Std-Ridge` `-0.0942` without hiding negative $R^2$. Click any model row inside **Reliability & Evaluation** or **Data & Live Feeds** to inspect all CV metrics.)*

---

## AI Agent & Optimization Architecture

KilnPilot separates **diagnosis**, **retrieval**, **trade-off ranking**, and **deterministic guardrail enforcement**:

1. **BM25 SOP Passage Retrieval & Abstention (`insufficient_evidence`):**
   - Standard operating procedures are indexed at the passage/section level (`sop_id`, `section_id`, `heading`, `source_doc`, `passage_excerpt`, BM25 score, and confidence %).
   - When query or operating-state evidence falls below threshold, both recommendation SOP retrieval and operator Q&A return an explicit **`Insufficient Evidence`** warning instead of fabricating citations.
2. **5 Strictly Read-Only Inspection Tools:**
   - The agent interacts exclusively through read-only diagnostic tools (SCADA tag health, soft-sensor reconstructions, BM25 SOP lookup, grid/site context, and 4-hour replay trajectory rollout)—zero autonomous actuator write-back.
3. **Schema-Validated Structured Outputs:**
   - Analysis payloads follow a strict schema (`diagnosis`, `evidence`, `possible_causes`, `recommended_next_steps`, `uncertainties`, `sop_references`, `insufficient_evidence`).
4. **4-Tier Lexicographic Optimization (Replacing Arbitrary Composite Weights):**
   - **Tier 1 — Hard Feasibility:** All 7 software guardrails (`IL-01` through `IL-07`) must pass (zero `BLOCKED` rules).
   - **Tier 2 — Constraint Margin / Gap:** Minimize violations/proximity to process envelopes (`f_CaO`, hood draft, inlet thermal window).
   - **Tier 3 — Operating Cost & Grid CO₂ Delta:** Minimize net hourly cost (`€/h`) and grid carbon (`kgCO₂/h`) against live EPEX Spot prices.
   - **Tier 4 — Minimum Intervention (%):** Among equally feasible & cost-optimal trajectories, prefer the smallest setpoint perturbation.

---

## Guided 5-Step Executive Workflow (Default Incident: Thermal Energy Drift Row `#56,850`)

Built around one concrete industrial question: *"A cement kiln consumes more energy while production output remains stable. Why?"* — designed for executive triage inside 60–90 seconds, with an optional collapsible **`3D Plant Twin`** view (`Kiln3DScene` + `SynopticFlow`):

1. **Step 1 · Overview:** Shows real calculated thermal intensity (`3.4773 GJ/t` from `std_coal_kgce_t × 0.0293076`) vs. pure-Python `Hist-GBDT` expectation (`3.0913 ± 0.2313 GJ/t`), `+0.386 GJ/t` (`+12.49%`) deviation while clinker output held steady (`244.55 t/h`, `+0.31%` delta from `381.5 t/h` meal feed), yielding `€519.18/h` excess fuel exposure (`€4.15M/yr` at `8,000 h/yr`) and `8.93 t CO₂/h` excess emissions — each badged **`Measured`**, **`Calculated`**, or **`Simulated`**.
2. **Step 2 · Detect:** Synchronized 6-hour SVG time-series plots actual `GJ/t` vs. `Hist-GBDT` expected baseline + `±PI80` uncertainty band with onset annotation alongside stable clinker throughput, calciner coal firing, and Stage-4A temperature, plus an Early-vs-Late **`Measured`** sensor delta table.
3. **Step 3 · Diagnose:** Shows the deterministic diagnostic pipeline (`OT Telemetry -> Hist-GBDT Anomaly -> Cross-Sensor Attribution -> 7-Rule Safety Gate`), calibrated confidence (`78%`) and evidence completeness (`80%`), physical root causes (calciner coal surge `+25.6%`, C4A cooling `-31.4 °C`, drive torque drop `-96.3 A`, hood draft shift `+47.5 Pa`), and **explicit missing-instrument disclosures** (no calciner exit O₂/CO analyzer, tertiary air damper feedback, kiln shell IR scanner, or burnability assay in archive).
4. **Step 4 · Recommend:** Presents prioritized setpoint actions (verified calciner coal trim `18.51 -> 17.86 t/h` + ID fan adjustment), physical field checks, live What-If replay tuning, and all 7 deterministic guardrails before **`Approve & Apply to Replay`**.
5. **Step 5 · Impact:** Separates **Before (`Calculated`)** vs. **After (`Simulated`)** energy, electricity, net cost, and CO₂ under explicit parameters (`pulv_coal_lhv_gj_t = 24.5 GJ/t`, `€5.50/GJ`, `0.0946 t CO₂/GJ`, `€65/t ETS`, `8,000 h/yr`, live EPEX spot power) plus an interactive **Simulated Sensitivity Explorer**.

### Reliability & Evaluation Suite (`GET /api/evaluation`)

The **Reliability & Evaluation** tab executes 5 deterministic runtime verification cases (`TC-01..TC-05`, **`5 / 5 Passed`**) directly against `Hist-GBDT` and `diagnose_incident`:
- `TC-01`: Real thermal energy drift detection on SCADA Row `#56,850`
- `TC-02`: Normal high-efficiency benchmark (`Row #13,216`) without false alarms
- `TC-03`: Missing / `NaN` / frozen sensor degradation (`sensor_fault_missing_data` lowers completeness and withholds causal fabrication)
- `TC-04`: Cross-sensor contradiction check (`conflicting_measurements` flags energy/thermal inversions)
- `TC-05`: Out-of-signature thermal anomaly (`unknown_anomaly = True` abstains from inventing root causes)

Other curated historical episodes in the archive:
- **Row `#2,905` (`2024-03-12 00:25`)** — Frozen Thermocouple & Meter Dropout (`COOL_SEC_TI401_PV` clamped at `1,071.86 °C`; `IL-03` locks out thermal optimization)
- **Row `#43,894` (`2024-04-16 07:31`)** — Clinker Free-Lime Excursion (`f-CaO = 1.87 wt% > 1.85%` EN 197-1 target)
- **Row `#50,989` (`2024-04-21 05:46`)** — Kiln Hood Draft Collapse (`-71.7 Pa` near positive hood blowback)
- **Row `#13,216` (`2024-03-26 00:13`)** — Peak-Efficiency Run (`427.9 t/h`, `96.98 kgce/t`, `f-CaO 1.17%`) evaluated against live DE-LU EPEX Spot prices

---

## Multi-Vertical Portability & Day-1 FDE Workbench

![Multi-Vertical Agentic Factory OS](docs/multi-vertical-preview.png)

![Day-1 FDE Workbench — 20 Real SCADA Tags & System-ID](docs/fde-workbench-preview.png)

---

### Honest Scope & Remaining Limitations
- **Missing Field Analyzers:** The 20-tag SCADA archive has no calciner-exit O₂/CO gas analyzer, tertiary-air damper position sensor, kiln-shell IR scanner, or raw-meal burnability lab feed — the UI explicitly lowers confidence/completeness rather than inventing hidden readings.
- **Unfloored Baseline Variance:** Excluding fuel tags makes `thermal_energy_gbdt` useful for positive residual drift detection (`+0.386 GJ/t` at Row `#56,850`), at the cost of a negative purged out-of-fold $R^2$ (`-0.0501`) due to unmeasured raw-meal moisture/grindability changes.
- **Simulation & Perturbation Coverage:** Setpoint recommendations are simulated against a Ridge ARX trajectory model calibrated on the 2024 Hebei kiln archive (not CEMEX Rüdersdorf site tuning), and `TC-03`–`TC-05` inject controlled sensor/conflict perturbations where labeled ground-truth meter faults are absent from the CSV.

---

## Security & Hardening

- **Localhost Bind Default:** Server binds to `127.0.0.1:8098` by default rather than exposing unauthenticated control surfaces on `0.0.0.0`.
- **Request Size & Rate Controls:** Enforces JSON request body caps and per-IP rate limiting across API endpoints.
- **CSRF Origin Validation & Optional Bearer RBAC:** Validates `Origin` / `Referer` headers on state-mutating `POST` routes and supports optional Bearer token authorization for replay approvals, rejections, and shift-log writes.
- **CI Workflow Template (`deploy/github-ci.yml`):** Defines offline Python unit tests (`KILNPILOT_OFFLINE=1 python3 -m unittest discover -s tests -v`) across Python `3.11` and `3.13`, plus Node `22` TypeScript typechecking (`npm run typecheck`) and esbuild bundle verification (`npm run build`). Copy to `.github/workflows/ci.yml` (via GitHub UI or a `workflow`-scoped token) to activate on GitHub Actions.

---

## Quickstart

```bash
# Run offline unit & guardrail test suite (zero external network calls)
KILNPILOT_OFFLINE=1 python3 -m unittest discover -s tests -v

# Start local replay server (zero third-party Python packages; UI bundled in web/dist/)
python3 main.py
# Open http://127.0.0.1:8098

# Rebuild TypeScript/React frontend bundle via ephemeral node:22-slim container
./deploy/build_web.sh

# Or run via Docker Compose
docker compose up -d
```
