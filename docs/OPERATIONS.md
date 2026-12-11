# Operations & Runbook — KilnPilot

## Current Infrastructure State
- **Container**: `kilnpilot` (`docker-compose.yml`, image `python:3.13-slim`, `mem_limit: 256m`, `network_mode: host`, user `1000:1000`).
- **GitHub Repository**: `https://github.com/martinmeyer489/kilnpilot` (public, `main`).
- **Local Endpoint**: `http://127.0.0.1:8098` (`GET /api/healthz` verifies `real_scada_rows: 80882`, `paper_mill_rows: 18398`, `substation_15m_rows: 35040`, `german_cement_plants: 52`, `market_live`, `weather_live`, `efue_cems_live`).
- **Frontend & Lineage Layer**: Interactive Three.js WebGL 3D digital twin (`web/dist/app.js`, ~780 KB bundled via `deploy/build_web.sh` with `three` + React 18) paired with plain-English stories and 8-source lineage in `kilnpilot/lineage.py`.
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
# Run real-data unit & integration tests (14 tests)
cd /home/martin/kilnpilot && python3 -m unittest discover -s tests -v

# Rebuild React/TypeScript Control Room bundle into web/dist/
/home/martin/kilnpilot/deploy/build_web.sh

# Restart container & verify health
cd /home/martin/kilnpilot && docker compose restart && sleep 4 && curl -s http://127.0.0.1:8098/api/healthz
```

## Open Items
- [x] **GitHub Showcase Publish**: Public repository created and pushed at `https://github.com/martinmeyer489/kilnpilot`, registered in `~/publish_showcase.py`, and linked in `martinmeyer489-profile/README.md`.
- [ ] **Cloudflare DNS CNAME for `kiln.martin-agent.win`**: Tunnel ingress (`kiln.martin-agent.win` → `http://127.0.0.1:8098`) is configured and live on `paperclip-cloudflared-1` (v15), but `CLOUDFLARE_API_TOKEN` lacks `Zone:DNS:Edit` (`HTTP 403`). Add one proxied CNAME record in Cloudflare Dashboard (`DNS` → `Records` for `martin-agent.win`): `CNAME kiln -> 66d8cba3-332d-42ae-869d-c50bdd5c40d0.cfargotunnel.com` (Proxied), then add the `[Live App ↗](https://kiln.martin-agent.win)` link in `martinmeyer489-profile/README.md`.
