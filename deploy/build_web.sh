#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

docker run --rm --memory 1g --network host \
  -u "$(id -u):$(id -g)" \
  -v "$PWD/web:/app" -w /app -e HOME=/tmp \
  node:22-slim sh -c \
  "mkdir -p dist && npm install --cache /tmp/npm-cache --no-audit --no-fund && npm run typecheck && npm run build && rm -rf node_modules /tmp/npm-cache"
