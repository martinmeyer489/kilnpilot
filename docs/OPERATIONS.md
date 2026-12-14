# Operations & Runbook — KilnPilot

## Current Infrastructure State
- **Container**: `kilnpilot` (`docker-compose.yml`, image `python:3.13-slim`, `mem_limit: 256m`, `network_mode: host`, user `1000:1000`).
- **GitHub Repository**: `https://github.com/martinmeyer489/kilnpilot` (public, `main`).
- **Local Endpoint**: `http://127.0.0.1:8098` (`GET /api/healthz` verifies `real_scada_rows: 80882`, `paper_mill_rows: 18398`, `substation_15m_rows: 35040`, `german_cement_plants: 52`, `market_live`, `weather_live`, `efue_cems_live`).
- **Frontend & Visual 3D Plant Studio**: Light industrial B2B UI (`web/dist/app.js`, ~848 KB bundled via `deploy/build_web.sh` with React 18 + Three.js), organized into 3 tabs: **`3D Plant Studio`** (interactive 3D kiln centerpiece with severity-colored unit pads, Calciner thermal-excess ring, compact pins, `On-Scene Quick-Adapt` slider dock, `3D View / 2D Synoptic` overlay toggle, 4 visual KPI gauge cards, clickable Anomaly Zone Chips, compact 7-rule guardrail strip, and synchronized 6h + Before/After SVG charts defaulting to SCADA Row `#56,850`), **`Reliability`** (collapsed `TC-01..TC-05` live evaluation runner `GET /api/evaluation` + purged CV MAE comparison bars), and **`Data & Live Feeds`** (provenance, live EU grids, multi-vertical showcase, shift notes & SQLite audit trail). Static assets are served with `Cache-Control: no-store, no-cache, must-revalidate, max-age=0` and `?v=<mtime>` cache-busting query strings injected into `index.html`.
- **Empirical Forecasting, Thermal Investigation & Evaluation (`kilnpilot/real_data.py`, `kilnpilot/energy_investigation.py`, `kilnpilot/evaluation_suite.py`, `kilnpilot/agent.py`, `kilnpilot/safety.py`)**: Pure-Python **`Hist-GBDT` (`thermal_energy_gbdt`)** baseline trained without fuel tags on `58,316` eligible stride-1 (`7,286` stride-8) active rows (`depth=2`, `16` trees, purged 4-fold CV `MAE 0.1692 GJ/t`, `RMSE 0.2324 GJ/t`, unfloored $R^2$ `-0.0501` vs `Train-Mean` `-0.1999`, `±0.2313 GJ/t` PI80 with `62.4%` Fold-4 coverage) plus 7 ARX/soft-sensor models (`fcao_arx60` true assay horizon), deterministic cost/CO₂ economics (`pulv_coal_lhv_gj_t=24.5 GJ/t`, `0.0293076 GJ/kgce`, `€5.50/GJ`, `0.0946 t CO₂/GJ`, `€65/t ETS`, `8,000 h/yr`), `GET /api/investigation`, `GET /api/evaluation` (`TC-01..TC-05`, 5/5 passing), BM25 SOP retrieval, and non-SIL 7-rule software guardrails.
- **HTTP Security & CI (`deploy/github-ci.yml`, `kilnpilot/server.py`)**: Defaults to `KILNPILOT_HOST=127.0.0.1`, enforces a 16 KB POST body limit (`HTTP 413`), finite numeric actuator validation (`HTTP 400`), CSRF `Origin` checks (`HTTP 403`), security response headers (`nosniff`, `DENY`, `same-origin`), and configurable `KILNPILOT_RATE_LIMIT_RPM` (`HTTP 429`), `KILNPILOT_ALLOWED_ORIGINS`, and `KILNPILOT_AUTH_TOKENS` Bearer RBAC (`401`/`403` with server-derived audit `actor`). `deploy/github-ci.yml` provides the GitHub Actions definition for `unittest` (Python `3.11`/`3.13`) and Node `22` `tsc --noEmit` + `esbuild`.
- **Live Real-Time Telemetry Endpoint (`GET /api/live-telemetry`)**: Aggregates UK Elexon Insights BMRS (15s grid frequency, 1m individual plant dispatch `BOALF`, 5m generation mix `FUELINST`), Denmark Energinet `PowerSystemRightNow` (1m SCADA + cross-border flows + CO₂ intensity), and Germany Fraunhofer Energy-Charts (`public_power?country=de`) with thread-safe TTL caches and `KILNPILOT_OFFLINE=1` test bypass (`kilnpilot/realtime_telemetry.py`).
- **Cloudflare Tunnel Ingress**: `kiln.martin-agent.win` → `http://127.0.0.1:8098` configured on tunnel `paperclip` (`66d8cba3-332d-42ae-869d-c50bdd5c40d0`, config version 15).
- **Bundled Real Datasets (`data/`, ~7.1 MB total)**:
  - `data/cement_kiln_scada_2024.csv.gz` (5.7 MB, 80,882 × 20 real 1-min rotary kiln SCADA rows)
  - `data/paper_mill_scada_sample.csv.gz` (916 KB, 18,398 × 12 real 2-min paper-mill sheet-break rows)
  - `data/industrial_substation_15m_scada.csv.gz` (471 KB, 35,040 real 15-min substation meter rows)
  - `data/german_cement_plants_sfi.json` (52 real German cement plants, Oxford SFI CC0)
  - `data/ruedersdorf_mastr_assets.json` (CEMEX Rüdersdorf MaStR ORC & HV consumer extract)
- **Runtime SQLite**: `data/runtime.db` (gitignored; stores shift handover logs and EU AI Act / ISO 27001 audit events).

## Common Commands
```bash
# Run offline unit, guardrail, ML validation, investigation & evaluation test suite (30 tests)
cd /home/martin/kilnpilot && KILNPILOT_OFFLINE=1 KILNPILOT_OFFLINE_MARKET=1 python3 -m unittest discover -s tests -v

# Rebuild React/TypeScript Control Room bundle into web/dist/
/home/martin/kilnpilot/deploy/build_web.sh

# Restart container & verify health
cd /home/martin/kilnpilot && docker compose restart && sleep 4 && curl -s http://127.0.0.1:8098/api/healthz
```

## Open Items
- [x] **GitHub Showcase Publish**: Public repository created and pushed at `https://github.com/martinmeyer489/kilnpilot`, registered in `~/publish_showcase.py`, and linked in `martinmeyer489-profile/README.md`.
- [x] **Cloudflare DNS CNAME for `kiln.martin-agent.win`**: added by the user in the Cloudflare dashboard (2026-12-11). Note: the agent `CLOUDFLARE_API_TOKEN` has no `Zone:DNS:Edit`, so new tunnel hostnames added via API also need a manual CNAME `<name> -> 66d8cba3-332d-42ae-869d-c50bdd5c40d0.cfargotunnel.com` (Proxied).
- [ ] **Activate GitHub Actions CI**: Stored as [`deploy/github-ci.yml`](../deploy/github-ci.yml) because the stored `GITHUB_TOKEN` PAT lacks `workflow` OAuth scope; copy into `.github/workflows/ci.yml` via GitHub web UI or push with a `workflow`-scoped token to enable Actions runs on `push` / `pull_request`.
