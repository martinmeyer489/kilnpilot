"""SQLite persistence for EU AI Act / ISO 27001 operator audit logs, shift notes & feedback memory."""
from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import threading
from typing import Any

from .semantic_model import DEFAULT_SHIFT_LOGS


class RuntimeStore:
    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS shift_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp TEXT NOT NULL,
                    author TEXT NOT NULL,
                    area TEXT NOT NULL,
                    note TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS audit_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    scenario_id TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                );
                """
            )
            cur = conn.execute("SELECT COUNT(*) AS n FROM shift_logs").fetchone()
            if cur["n"] == 0:
                for entry in reversed(DEFAULT_SHIFT_LOGS):
                    conn.execute(
                        "INSERT INTO shift_logs (timestamp, author, area, note) VALUES (?, ?, ?, ?)",
                        (entry["timestamp"], entry["author"], entry["area"], entry["note"]),
                    )
                conn.execute(
                    """
                    INSERT INTO audit_events (created_at, event_type, scenario_id, actor, summary, payload_json)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
                        "SYSTEM_BOOT",
                        "epex_evening_spike",
                        "KilnPilot Edge Harness",
                        "Initialized ISA-95 semantic model (15 OPC-UA tags, 6 SOPs) in OPERATOR-IN-THE-LOOP mode.",
                        json.dumps({"compliance": ["ISO/IEC 27001:2022", "EU AI Act Art. 14 Human Oversight"]}),
                    ),
                )

    def list_shift_logs(self, limit: int = 12) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT id, timestamp, author, area, note FROM shift_logs ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def add_shift_log(self, author: str, area: str, note: str) -> dict[str, Any]:
        ts = datetime.now(timezone.utc).strftime("%H:%M UTC")
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO shift_logs (timestamp, author, area, note) VALUES (?, ?, ?, ?)",
                (ts, author.strip() or "Leitstand Operator", area.strip() or "Pyroprocessing", note.strip()),
            )
            row_id = cur.lastrowid
        return {"id": row_id, "timestamp": ts, "author": author, "area": area, "note": note}

    def record_audit(
        self,
        event_type: str,
        scenario_id: str,
        actor: str,
        summary: str,
        payload: dict[str, Any] | None = None,
    ) -> None:
        ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO audit_events (created_at, event_type, scenario_id, actor, summary, payload_json)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (ts, event_type, scenario_id, actor, summary, json.dumps(payload or {})),
            )

    def list_audit_events(self, limit: int = 25) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, created_at, event_type, scenario_id, actor, summary, payload_json
                FROM audit_events ORDER BY id DESC LIMIT ?
                """,
                (limit,),
            ).fetchall()
        out: list[dict[str, Any]] = []
        for r in rows:
            item = dict(r)
            item["payload"] = json.loads(item.pop("payload_json") or "{}")
            out.append(item)
        return out

    def list_operator_feedback_memory(self, limit: int = 5) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT created_at, event_type, summary
                FROM audit_events
                WHERE event_type IN ('PROPOSAL_REJECTED', 'PROPOSAL_APPROVED')
                ORDER BY id DESC LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]
