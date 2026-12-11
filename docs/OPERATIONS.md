# Operations & Runbook — KilnPilot

## Current Infrastructure State
- **Container**: `kilnpilot` (`docker-compose.yml`, image `python:3.13-slim`, `mem_limit: 256m`, `network_mode: host`, user `1000:1000`).
- **GitHub Repository**: `https://github.com/martinmeyer489/kilnpilot` (public, `main`).
- **Local Endpoint**: `http://127.0.0.1:8098` (`GET /api/healthz` verifies `real_scada_rows: 80882`, `paper_mill_rows: 18398`, `substation_15m_rows: 35040`, `german_cement_plants: 52`, `market_live`, `weather_live`, `efue_cems_live`).
- **Frontend & Lineage Layer**: Interactive Three.js WebGL 3D digital twin (`web/dist/app.js`, ~800 KB bundled via `deploy/build_web.sh` with `three` + React 18), live European grid/plant panel (`LiveTelemetryPanel.tsx`), plain-English UI & 10-source lineage (`kilnpilot/lineage.py`). Static assets are served with `Cache-Control: no-store, no-cache, must-revalidate, max-age=0` and `?v=<mtime>` cache-busting query strings injected into `index.html`.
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
# Run real-data unit & integration tests (18 tests)
cd /home/martin/kilnpilot && KILNPILOT_OFFLINE=1 python3 -m unittest discover -s tests -v

# Rebuild React/TypeScript Control Room bundle into web/dist/
/home/martin/kilnpilot/deploy/build_web.sh

# Restart container & verify health
cd /home/martin/kilnpilot && docker compose restart && sleep 4 && curl -s http://127.0.0.1:8098/api/healthz
```

## Open Items
- [x] **GitHub Showcase Publish**: Public repository created and pushed at `https://github.com/martinmeyer489/kilnpilot`, registered in `~/publish_showcase.py`, and linked in `martinmeyer489-profile/README.md`.
- [x] **Cloudflare DNS CNAME for `kiln.martin-agent.win`**: added by the user in the Cloudflare dashboard (2026-12-11). Note: the agent `CLOUDFLARE_API_TOKEN` has no `Zone:DNS:Edit`, so new tunnel hostnames added via API also need a manual CNAME `<name> -> 66d8cba3-332d-42ae-869d-c50bdd5c40d0.cfargotunnel.com` (Proxied).
