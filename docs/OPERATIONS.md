# Operations & Runbook — KilnPilot

## Current Infrastructure State
- **Service Container**: `kilnpilot` (`docker-compose.yml`, image `python:3.13-slim`, `mem_limit: 256m`, `network_mode: host`, non-root user `1000:1000`).
- **Local Bind**: `http://127.0.0.1:8098` (health check: `GET http://127.0.0.1:8098/api/healthz`).
- **Live Upstream Market Feed**: Connects locally to `de-energy-live` at `http://127.0.0.1:8090/price/data/data.json` (`market_source: "de-energy-live"`), with automatic fallback to `https://api.energy-charts.info/price?bzn=DE-LU` and an air-gapped 96-slot curve.
- **Persistent State**: `data/runtime.db` (SQLite, gitignored) stores operator shift handover notes and the EU AI Act / ISO 27001 audit trail.

## Common Commands
```bash
# Run Python unit & integration tests (6 tests, <0.2s)
cd /home/martin/kilnpilot && python3 -m unittest discover -s tests -v

# Rebuild React/TypeScript Control Room bundle into web/dist/ (cleans node_modules automatically)
/home/martin/kilnpilot/deploy/build_web.sh

# Restart service container
cd /home/martin/kilnpilot && docker compose up -d && docker compose restart

# Visual & console check in shared Playwright
playwright python ~/.agent-toolkit/skills/browser-check/scripts/page_check.py http://127.0.0.1:8098 --selector ".control-grid"
```

## Host Constraints
- Shared VPS (~3.8 GB RAM, no swap, ~1.9 GB free disk). Always use `deploy/build_web.sh` so `node_modules` is cleaned up inside the ephemeral build container. Do not change Cloudflare tunnel routes or Paperclip containers without explicit user approval.

## Open Items
- [ ] **GitHub Showcase Publish**: Ready to add `kilnpilot` to `~/publish_showcase.py` (or push to `https://github.com/martinmeyer489/kilnpilot`) and link from `martinmeyer489-profile` / `martin-portfolio` when user approves.
- [ ] **Optional Public Subdomain (`kiln.martin-agent.win`)**: Service is running cleanly on `127.0.0.1:8098`; can be exposed via Cloudflare Tunnel (`paperclip-cloudflared-1`) upon explicit user confirmation.
