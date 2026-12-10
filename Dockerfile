# Multi-stage build using locally cached images (node:22-slim + python:3.13-slim)
FROM node:22-slim AS web-builder
WORKDIR /build
COPY web/package.json web/tsconfig.json web/index.html ./
COPY web/src ./src
RUN mkdir -p dist \
 && npm install --cache /tmp/npm-cache --no-audit --no-fund \
 && npm run typecheck \
 && npm run build \
 && rm -rf node_modules /tmp/npm-cache

FROM python:3.13-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    KILNPILOT_HOST=0.0.0.0 \
    KILNPILOT_PORT=8098
COPY pyproject.toml main.py ./
COPY kilnpilot ./kilnpilot
COPY data/*.gz data/*.json ./data/
COPY --from=web-builder /build/dist ./web/dist
EXPOSE 8098
CMD ["python3", "main.py"]
