# Operations & Runbook — KilnPilot

## Current Infrastructure State
- **Container**: `kilnpilot` (`docker-compose.yml`, image `python:3.13-slim`, `mem_limit: 256m`, `network_mode: host`, user `1000:1000`).
- **Endpoint**: `http://127.0.0.1:8098` (`GET /api/healthz` verifies `real_scada_rows: 80882`, `substation_15m_rows: 35040`, `german_cement_plants: 52`, `market_live`, `weather_live`, `efue_cems_live`).
- **Bundled Real Datasets (`data/`, ~6.5 MB total)**:
  - `data/cement_kiln_scada_2024.csv.gz` (5.96 MB, 80,882 × 20 real 1-min rotary kiln SCADA rows)
  - `data/industrial_substation_15m_scada.csv.gz` (470 KB, 35,040 real 15-min substation meter rows)
  - `data/german_cement_plants_sfi.json` (52 real German cement plants, Oxford SFI CC0)
  - `data/ruedersdorf_mastr_assets.json` (CEMEX Rüdersdorf MaStR ORC & HV consumer extract)
- **Runtime SQLite**: `data/runtime.db` (gitignored; stores shift handover logs and EU AI Act / ISO 27001 audit events).

## Common Commands
```bash
# Run real-data unit & integration tests (6 tests)
cd /home/martin/kilnpilot && python3 -m unittest discover -s tests -v

# Rebuild React/TypeScript Control Room bundle into web/dist/
/home/martin/kilnpilot/deploy/build_web.sh

# Restart container & verify health
cd /home/martin/kilnpilot && docker compose restart && sleep 4 && curl -s http://127.0.0.1:8098/api/healthz
```

## Open Items
- [ ] **GitHub Showcase Publish**: Ready to publish `kilnpilot` to `https://github.com/martinmeyer489/kilnpilot` via `~/publish_showcase.py` when user approves.
- [ ] **Optional Public Subdomain (`kiln.martin-agent.win`)**: Service is running on `127.0.0.1:8098` and ready for Cloudflare Tunnel routing upon explicit user confirmation.
