#!/usr/bin/env python3
"""Entrypoint for KilnPilot — Agentic Cement Plant Process & Energy Copilot."""
from __future__ import annotations

import os

from kilnpilot.server import run_server


if __name__ == "__main__":
    host = os.environ.get("KILNPILOT_HOST", "127.0.0.1")
    port = int(os.environ.get("KILNPILOT_PORT", "8098"))
    run_server(host=host, port=port)
