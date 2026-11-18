"""SQLite persistence: investigation sessions and their workflow events.

One file, two tables. Events are append-only and are the single source for
both the live feed and replay.
"""
from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path

from .. import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    scenario TEXT NOT NULL,
    scenario_title TEXT NOT NULL,
    seed INTEGER NOT NULL,
    phase TEXT NOT NULL,
    engine TEXT NOT NULL,
    headline TEXT NOT NULL,
    revealed INTEGER NOT NULL DEFAULT 0,
    incident TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
);
"""


class Store:
    def __init__(self, path: str | Path | None = None):
        self.path = str(path) if path is not None else str(config.DB_PATH)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._db = sqlite3.connect(self.path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        with self._lock:
            self._db.executescript(SCHEMA)
            self._db.commit()

    # -------------------------------------------------------------- sessions
    def save_session(self, summary: dict, incident: dict) -> None:
        with self._lock:
            self._db.execute(
                """INSERT INTO sessions (id, started_at, ended_at, scenario, scenario_title, seed, phase, engine,
                                         headline, revealed, incident)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(id) DO UPDATE SET ended_at=excluded.ended_at, phase=excluded.phase,
                       engine=excluded.engine, headline=excluded.headline, revealed=excluded.revealed,
                       incident=excluded.incident""",
                (summary["id"], summary["started_at"], summary["ended_at"], summary["scenario"],
                 summary["scenario_title"], summary["seed"], summary["phase"], json.dumps(summary["engine"]),
                 summary["headline"], int(summary["revealed"]), json.dumps(incident)))
            self._db.commit()

    def _summary(self, row: sqlite3.Row) -> dict:
        count = self._db.execute("SELECT COUNT(*) FROM events WHERE session_id = ?", (row["id"],)).fetchone()[0]
        return {"id": row["id"], "scenario": row["scenario"], "scenario_title": row["scenario_title"],
                "started_at": row["started_at"], "ended_at": row["ended_at"], "phase": row["phase"],
                "engine": json.loads(row["engine"]), "seed": row["seed"], "headline": row["headline"],
                "event_count": int(count), "revealed": bool(row["revealed"])}

    def list_sessions(self, limit: int = 50) -> list:
        with self._lock:
            rows = self._db.execute("SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?", (limit,)).fetchall()
            return [self._summary(r) for r in rows]

    def get_session(self, session_id: str) -> dict | None:
        with self._lock:
            row = self._db.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
            if row is None:
                return None
            out = self._summary(row)
            out["incident"] = json.loads(row["incident"])
            return out

    # ---------------------------------------------------------------- events
    def append_event(self, event: dict) -> None:
        with self._lock:
            self._db.execute("INSERT OR REPLACE INTO events (session_id, seq, body) VALUES (?, ?, ?)",
                             (event["session_id"], event["seq"], json.dumps(event)))
            self._db.commit()

    def events(self, session_id: str) -> list:
        with self._lock:
            rows = self._db.execute("SELECT body FROM events WHERE session_id = ? ORDER BY seq",
                                    (session_id,)).fetchall()
            return [json.loads(r["body"]) for r in rows]

    def close(self) -> None:
        with self._lock:
            self._db.close()
