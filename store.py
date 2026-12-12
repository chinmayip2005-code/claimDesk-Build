"""SQLite persistence for ClaimDesk.

Reference data (policies, garages) is loaded from data/*.json on every boot.
Claims live in a file-backed SQLite database so they survive across requests
and server restarts, until POST /api/admin/reset restores the seed data and
clears post-seed state (outbox entries, audit trail).
"""
import json
import sqlite3
from contextlib import closing
from pathlib import Path

BASE = Path(__file__).resolve().parent
DATA = BASE / "data"
DB_PATH = BASE / "claimdesk.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS policies (
  policy_no               TEXT PRIMARY KEY,
  holder_first_name       TEXT,
  city                    TEXT,
  make_model              TEXT,
  reg_no                  TEXT,
  first_registration_date TEXT,
  idv_inr                 INTEGER,
  start_date              TEXT,
  end_date                TEXT,
  zero_dep_addon          INTEGER,
  ncb_percent             INTEGER,
  base_od_premium_inr     INTEGER
);
CREATE TABLE IF NOT EXISTS garages (
  garage_id TEXT PRIMARY KEY,
  name      TEXT,
  city      TEXT,
  network   INTEGER
);
CREATE TABLE IF NOT EXISTS claims (
  claim_id               TEXT PRIMARY KEY,
  policy_no              TEXT,
  claim_type             TEXT,
  incident_date          TEXT,
  reported_at            TEXT,
  garage_id              TEXT,
  description            TEXT,
  declarations           TEXT,
  documents_submitted    TEXT,
  estimate               TEXT,
  status                 TEXT,
  status_updated_at      TEXT,
  reminders_sent         INTEGER,
  last_reminder_at       TEXT,
  approved_amount_inr    INTEGER,
  flags                  TEXT,
  estimated_payable_inr  INTEGER,
  missing_documents      TEXT,
  notifications          TEXT,
  matched_rule           TEXT,
  breakdown              TEXT
);
CREATE TABLE IF NOT EXISTS audit_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT,
  at       TEXT,
  event    TEXT,
  detail   TEXT
);
CREATE TABLE IF NOT EXISTS outbox (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id  TEXT,
  to_role   TEXT,
  template  TEXT,
  detail    TEXT,
  created_at TEXT
);
"""

CLAIM_COLUMNS = [
    "claim_id", "policy_no", "claim_type", "incident_date", "reported_at",
    "garage_id", "description", "declarations", "documents_submitted",
    "estimate", "status", "status_updated_at", "reminders_sent",
    "last_reminder_at", "approved_amount_inr", "flags",
    "estimated_payable_inr", "missing_documents", "notifications",
    "matched_rule", "breakdown",
]
JSON_COLUMNS = {
    "declarations", "documents_submitted", "estimate", "flags",
    "missing_documents", "notifications", "breakdown",
}


class ApiError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def connect():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def init():
    """Create schema, refresh reference data, seed claims only if empty."""
    with closing(connect()) as conn:
        conn.executescript(SCHEMA)
        policies = json.loads((DATA / "policies.json").read_text(encoding="utf-8"))
        garages = json.loads((DATA / "garages.json").read_text(encoding="utf-8"))
        conn.execute("DELETE FROM policies")
        for p in policies["policies"]:
            v = p["vehicle"]
            conn.execute(
                "INSERT INTO policies VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (p["policy_no"], p["holder_first_name"], p["city"],
                 v["make_model"], v["reg_no"], v["first_registration_date"],
                 p["idv_inr"], p["start_date"], p["end_date"],
                 1 if p["zero_dep_addon"] else 0, p["ncb_percent"],
                 p["base_od_premium_inr"]))
        conn.execute("DELETE FROM garages")
        for g in garages["garages"]:
            conn.execute("INSERT INTO garages VALUES (?,?,?,?)",
                         (g["garage_id"], g["name"], g["city"],
                          1 if g["network"] else 0))
        if conn.execute("SELECT COUNT(*) AS c FROM claims").fetchone()["c"] == 0:
            seed_claims(conn)
        conn.commit()


def seed_claims(conn):
    """Insert seed_claims.json verbatim (with sane defaults for gaps)."""
    seed = json.loads((DATA / "seed_claims.json").read_text(encoding="utf-8"))
    for c in seed["claims"]:
        record = {
            "claim_id": c["claim_id"],
            "policy_no": c["policy_no"],
            "claim_type": c["claim_type"],
            "incident_date": c["incident_date"],
            "reported_at": c["reported_at"],
            "garage_id": c["garage_id"],
            "description": c.get("description"),
            "declarations": c.get("declarations") or {},
            "documents_submitted": c.get("documents_submitted") or [],
            "estimate": c.get("estimate") or [],
            "status": c["status"],
            "status_updated_at": c.get("status_updated_at"),
            "reminders_sent": c.get("reminders_sent", 0),
            "last_reminder_at": c.get("last_reminder_at"),
            "approved_amount_inr": c.get("approved_amount_inr"),
            "flags": None,                # engine results exist only for
            "estimated_payable_inr": None,  # claims filed through the API
            "missing_documents": None,
            "notifications": None,
            "matched_rule": None,
            "breakdown": None,
        }
        upsert_claim(conn, record)


def reset(conn):
    """Restore seed data and clear post-seed state (outbox, audit trail)."""
    conn.execute("DELETE FROM claims")
    conn.execute("DELETE FROM audit_log")
    conn.execute("DELETE FROM outbox")
    seed_claims(conn)
    conn.commit()
    return {"ok": True}


def upsert_claim(conn, rec):
    placeholders = ", ".join("?" for _ in CLAIM_COLUMNS)
    values = []
    for col in CLAIM_COLUMNS:
        val = rec.get(col)
        if col in JSON_COLUMNS and val is not None and not isinstance(val, str):
            val = json.dumps(val)
        values.append(val)
    conn.execute(
        f"INSERT OR REPLACE INTO claims ({', '.join(CLAIM_COLUMNS)}) "
        f"VALUES ({placeholders})", values)
    conn.commit()


def _row_to_claim(row):
    if row is None:
        return None
    claim = dict(row)
    for col in JSON_COLUMNS:
        if claim.get(col) is not None and isinstance(claim[col], str):
            try:
                claim[col] = json.loads(claim[col])
            except json.JSONDecodeError:
                pass
    return claim


def get_claim(conn, claim_id):
    row = conn.execute("SELECT * FROM claims WHERE claim_id = ?",
                       (claim_id,)).fetchone()
    return _row_to_claim(row)


def all_claims(conn):
    rows = conn.execute("SELECT * FROM claims ORDER BY claim_id").fetchall()
    return [_row_to_claim(r) for r in rows]


def get_policy(conn, policy_no):
    row = conn.execute("SELECT * FROM policies WHERE policy_no = ?",
                       (policy_no,)).fetchone()
    return dict(row) if row else None


def get_garage(conn, garage_id):
    row = conn.execute("SELECT * FROM garages WHERE garage_id = ?",
                       (garage_id,)).fetchone()
    return dict(row) if row else None


def has_nearby_duplicate(conn, policy_no, exclude_id, incident_iso):
    """DUPLICATE_SUSPECTED lookup: another claim on the same policy that is
    not REJECTED/AUTO_CLOSED and whose incident_date is within 3 days."""
    rows = conn.execute(
        "SELECT claim_id, incident_date FROM claims "
        "WHERE policy_no = ? AND claim_id != ? "
        "AND status NOT IN ('REJECTED', 'AUTO_CLOSED')",
        (policy_no, exclude_id)).fetchall()
    from datetime import date
    mine = date.fromisoformat(incident_iso[:10])
    for r in rows:
        other = date.fromisoformat(r["incident_date"][:10])
        if abs((mine - other).days) <= 3:
            return True
    return False


def count_approved_in_year(conn, policy_no, exclude_id, start_iso, end_iso):
    """M-5: approved claims (FAST_TRACK_APPROVED / APPROVED / SETTLED) on this
    policy whose incident date falls inside the policy year."""
    row = conn.execute(
        "SELECT COUNT(*) AS c FROM claims "
        "WHERE policy_no = ? AND claim_id != ? "
        "AND status IN ('FAST_TRACK_APPROVED', 'APPROVED', 'SETTLED') "
        "AND incident_date >= ? AND incident_date <= ?",
        (policy_no, exclude_id, start_iso, end_iso)).fetchone()
    return row["c"]


def audit(conn, claim_id, at, event, detail=None):
    conn.execute("INSERT INTO audit_log (claim_id, at, event, detail) "
                 "VALUES (?,?,?,?)",
                 (claim_id, at, event,
                  json.dumps(detail) if detail is not None else None))
    conn.commit()


def get_audit(conn, claim_id):
    rows = conn.execute("SELECT at, event, detail FROM audit_log "
                        "WHERE claim_id = ? ORDER BY id",
                        (claim_id,)).fetchall()
    out = []
    for r in rows:
        entry = {"at": r["at"], "event": r["event"]}
        if r["detail"]:
            try:
                entry["detail"] = json.loads(r["detail"])
            except json.JSONDecodeError:
                entry["detail"] = r["detail"]
        out.append(entry)
    return out


def notify(conn, claim_id, to_role, template, detail, at):
    conn.execute(
        "INSERT INTO outbox (claim_id, to_role, template, detail, created_at) "
        "VALUES (?,?,?,?,?)",
        (claim_id, to_role, template,
         json.dumps(detail) if detail is not None else None, at))
    conn.commit()


def get_outbox(conn, claim_id):
    rows = conn.execute(
        "SELECT created_at, to_role, template, detail FROM outbox "
        "WHERE claim_id = ? ORDER BY id", (claim_id,)).fetchall()
    out = []
    for r in rows:
        entry = {"created_at": r["created_at"], "to_role": r["to_role"],
                 "template": r["template"]}
        if r["detail"]:
            try:
                entry["detail"] = json.loads(r["detail"])
            except json.JSONDecodeError:
                entry["detail"] = r["detail"]
        out.append(entry)
    return out
