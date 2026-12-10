# AGENTS.md — KilnPilot (Real-Data Edition)

## What this project is
**KilnPilot** is a **100% real-data** Forward Deployed Engineer (FDE) industrial AI showcase ("Agentic Factory OS" for heavy process manufacturing such as **Juna AI**). Every sensor reading, fault, sparkline, and predictive model is grounded in real industrial datasets and live German feeds:
1. **80,882 Real 1-Minute Rotary Cement Kiln & Preheater/Calciner SCADA Rows** (`data/cement_kiln_scada_2024.csv.gz`, 20 physical PLC/AutoLab sensors from March–May 2024 in raw `GB18030` industrial historian CSV encoding, Boost-1.0 License).
2. **18,398 Real 2-Minute Pulp & Paper Machine Sheet-Break SCADA Rows** (`data/paper_mill_scada_sample.csv.gz`, ProcessMiner benchmark `arXiv:1809.10717`, 124 real `y=1` sheet breaks analyzed in `kilnpilot/multi_vertical.py`).
3. **35,040 Real 15-Minute Heavy-Industry Substation Smart-Meter Records** (`data/industrial_substation_15m_scada.csv.gz`, UCI #851 DAEWOO Steel active/reactive power, power factor, and load classes, CC BY 4.0).
3. **52 Real German Cement Plants** (`data/german_cement_plants_sfi.json`, Oxford Spatial Finance Initiative Zenodo `8408245`, CC0 — including `GACTDEU0012` CEMEX Rüdersdorf & `GACTDEU0013` Eisenhüttenstadt).
4. **Registered Bundesnetzagentur MaStR Assets** (`data/ruedersdorf_mastr_assets.json` + live `/home/martin/de-energy-live/data/mastr/mastr.db` read-only query for `ABR909052687248` CEMEX Zement GmbH: 6 × 200 kW = `1.20 MW` waste-heat ORC generators).
5. **Live DE-LU EPEX Spot Prices & Carbon** (`de-energy-live` / Fraunhofer ISE SMARD), **Live CEMEX Rüdersdorf eFÜ CEMS Legacy Servlet PNG Probe** (`efue.de`, official 17. BImSchV daily limits incl. `NOx <= 200 mg/Nm³`), and **Live Open-Meteo Weather** at `52.4904°N, 13.8393°E`.

## Key Non-Obvious Engineering Details & Quirk Notes
- **Sample-and-hold vs. frozen continuous sensors**: In the real 80,882-row kiln CSV, XRF lab tags (`f_CaO`, `铝氧率平均值`) and EMS totalizers (`窑系统单位电耗`, `吨熟料标煤耗`) are sample-and-hold (`is_sampled_hold=True`), whereas thermocouples (`二次风温平均值`) and fan/drive currents (`窑头排风机工频电流`) update every minute. Only flag `FROZEN` (`σ_8 == 0`) on continuous tags during active feed (`>= 280 t/h`).
- **eFÜ legacy OT servlet quirk**: `https://www.efue.de/dhtml/table.htm?docroot=/efue.www/deu/cemex/ruedersdorf&servletname=line1_tag` returns raw `\x89PNG` binary image bytes while declaring `Content-Type: text/html` in HTTP headers. Inspect magic bytes rather than `Content-Type`.
- **Zero Python third-party packages**: Pure Python 3.11+ stdlib (`array('f')`, Gauss-Jordan Ridge normal-equation solver, `sqlite3`, `ThreadingHTTPServer`) keeps Docker runtime inside the cached `python:3.13-slim` image with 0 MB extra layers.
- **Frontend build**: Always run `./deploy/build_web.sh` so `node_modules` and `/tmp/npm-cache` are cleaned inside the ephemeral `node:22-slim` container.
