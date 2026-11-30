"""Local archive of completed insight reports."""
import json
import os
import sqlite3
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path

HISTORY_PATH = Path(os.environ.get(
    "NOTE_REVIEW_HISTORY_PATH",
    str(Path(__file__).resolve().parent / ".data" / "insight-history.sqlite3"),
))
PAGE_SIZE = 25


@contextmanager
def database():
    HISTORY_PATH.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(HISTORY_PATH, timeout=10)) as connection, connection:
        connection.row_factory = sqlite3.Row
        connection.execute("""
            CREATE TABLE IF NOT EXISTS reports (
                id INTEGER PRIMARY KEY,
                created_at TEXT NOT NULL,
                note_id TEXT NOT NULL,
                note_title TEXT NOT NULL,
                perspective_name TEXT NOT NULL,
                conclusion TEXT NOT NULL,
                report TEXT NOT NULL
            )
        """)
        yield connection


def save_report(note, perspective_name, report):
    with database() as connection:
        cursor = connection.execute("""
            INSERT INTO reports (created_at, note_id, note_title, perspective_name, conclusion, report)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (
            datetime.now(timezone.utc).isoformat(), note["id"], note["title"], perspective_name,
            report["conclusion"], json.dumps(report, ensure_ascii=False),
        ))
        return cursor.lastrowid


def list_reports(before=None):
    fields = "id, created_at, note_title, perspective_name, conclusion"
    where = "" if before is None else " WHERE id < ?"
    params = () if before is None else (before,)
    with database() as connection:
        rows = connection.execute(
            f"SELECT {fields} FROM reports{where} ORDER BY id DESC LIMIT ?",
            (*params, PAGE_SIZE + 1),
        ).fetchall()
    items = [dict(row) for row in rows[:PAGE_SIZE]]
    return {"items": items, "next": items[-1]["id"] if len(rows) > PAGE_SIZE else None}


def get_report(report_id):
    with database() as connection:
        row = connection.execute(
            "SELECT created_at, note_title, perspective_name, report FROM reports WHERE id = ?",
            (report_id,),
        ).fetchone()
    if row is None:
        return None
    return {
        **json.loads(row["report"]),
        "created_at": row["created_at"],
        "note_title": row["note_title"],
        "perspectiveName": row["perspective_name"],
    }
