"""ClaimDesk API server (Python stdlib + SQLite).

Contract endpoints (judged):
  POST /api/admin/reset            -> {"ok": true}
  POST /api/claims                 -> decision for one filed claim
  POST /api/admin/run-sla          -> {"actions": [{"claim_id", "action"}]}

Extra endpoints used by the Customer/Ops UIs:
  GET  /api/meta                   -> policies + garages for form dropdowns
  GET  /api/claims                 -> filterable/sortable queue (?status=&policy_no=&flag=&q=&sort=&order=&limit=&offset=&now=)
  GET  /api/claims/{claim_id}      -> full detail incl. breakdown, audit, outbox, SLA state
  POST /api/claims/{claim_id}/status -> {"status"?, "note"?, "approved_amount_inr"?, "now"?}

Run:  python server.py  (serves http://127.0.0.1:8000)
"""
import json
import math
import sys
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import engine
import sla
import store

BASE = Path(__file__).resolve().parent
UI = BASE / "ui"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
HOST = sys.argv[2] if len(sys.argv) > 2 else "127.0.0.1"

MIME = {".html": "text/html; charset=utf-8", ".js": "application/javascript",
        ".css": "text/css; charset=utf-8", ".json": "application/json",
        ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon"}

SORTABLE = {
    "claim_id": "c.claim_id", "policy_no": "c.policy_no", "status": "c.status",
    "incident_date": "c.incident_date", "reported_at": "c.reported_at",
    "estimated_payable_inr": "c.estimated_payable_inr",
    "garage_id": "c.garage_id", "claim_type": "c.claim_type",
}

# --------------------------------------------------------------------- #
# Ops Intelligence (read-only helper): deterministic triage risk score.  #
# Pure function of stored claim fields + `now`. Never mutates state,     #
# never participates in rule evaluation (R1-R8) or the SLA job (S1-S3);  #
# it only *ranks* claims for the human adjuster. 0-100 across four axes: #
#   A SLA posture & breach proximity (0-34)                              #
#   B flags & inherent claim sensitivity (0-30, capped)                  #
#   C missing-document load (0-20)                                       #
#   D financial exposure vs IDV (0-15)                                   #
# The HIGH pill is also forced when the rulebook itself demands          #
# attention regardless of arithmetic: S3 breach, estimate >= 75% of IDV, #
# or payout above the HIGH_VALUE threshold (mirrors B2/B5 semantics).    #
# --------------------------------------------------------------------- #
SLA_BASE_POINTS = {"SLA_BREACH": 34, "AUTO_CLOSE_DUE": 26, "REMINDER_DUE": 20}
FLAG_WEIGHTS = {
    "EXCLUSION": 12, "POLICY_INACTIVE": 10, "DUPLICATE_SUSPECTED": 8,
    "ZERO_DEP_EXHAUSTED": 5, "TOTAL_LOSS_CANDIDATE": 5, "EARLY_CLAIM": 4,
    "LATE_INTIMATION": 4, "HIGH_VALUE": 3, "NCB_ADVISORY": 2,
}


def _half(x: float) -> int:
    """Deterministic round-half-up (Python's round() is banker's rounding)."""
    return int(math.floor(x + 0.5))


def risk_assessment(claim, now: datetime) -> dict:
    flags = claim.get("flags") or []
    missing = claim.get("missing_documents") or []
    state = claim.get("sla_state") or "CLOSED"

    # Axis A: SLA posture & breach proximity (0-34)
    if state in SLA_BASE_POINTS:
        a = SLA_BASE_POINTS[state]
        detail_a = f"SLA state {state}"
    elif state == "WAITING_DOCS":
        rem = claim.get("reminders_sent") or 0
        a = min(14, 8 + 2 * rem)
        detail_a = f"waiting for documents, {rem}/3 reminders sent"
    elif state == "IN_REVIEW":
        try:
            upd = datetime.fromisoformat(
                str(claim.get("status_updated_at")).replace("Z", ""))
            hours = max(0.0, (now - upd).total_seconds() / 3600.0)
        except (TypeError, ValueError):
            hours = 0.0
        a = _half(min(15.0, 6 + 9 * (hours / 48.0)))
        detail_a = f"in review {int(hours)}h into the 48h SLA window"
    else:
        a, detail_a = 0, f"closed ({claim.get('status')})"

    # Axis B: flags & anomalies (0-30, capped; theft is inherently R4-sensitive)
    detail_b = ", ".join(flags) if flags else "no flags"
    b = sum(FLAG_WEIGHTS.get(f, 2) for f in flags)
    if claim.get("claim_type") == "theft":
        b += 6
        detail_b = "theft claim" + (f" + {detail_b}" if flags else "")
    if claim.get("flags") is None:
        # Seed claim: the engine never evaluated it, so unknowns remain.
        b += 5
        detail_b += "; no engine evaluation recorded (filed before go-live)"
    b = min(30, b)

    # Axis C: documentation completeness (0-20)
    c = min(20, 6 * len(missing))
    detail_c = (f"{len(missing)} missing: " + ", ".join(missing)
                if missing else "all required documents present")

    # Axis D: financial exposure vs IDV (0-15); uses the engine payout when
    # present, else the approved amount, and never ignores a large estimate.
    idv = claim.get("idv_inr") or (claim.get("policy") or {}).get("idv_inr")
    payout = claim.get("estimated_payable_inr")
    if payout is None:
        payout = claim.get("approved_amount_inr") or 0
    gross = sum(int(l.get("amount_inr") or 0) for l in (claim.get("estimate") or []))
    ratio = max(payout / idv, gross / idv) if idv else 0.0
    d = _half(min(15, 15 * ratio)) if idv else 0
    detail_d = (f"exposure {round(ratio * 100)}% of IDV"
                if idv else "IDV unknown")

    score = min(100, a + b + c + d)
    # Level: score bands, overridden by conditions the rulebook itself treats
    # as attention-worthy (S3 breach, total-loss exposure, high-value payout).
    # Purely presentational ranking — never feeds back into R1-R8 or S1-S3.
    reasons = []
    if state == "SLA_BREACH":
        reasons.append("SLA breach")
    if idv and gross >= 0.75 * idv:
        reasons.append("estimate ≥ 75% of IDV (total-loss territory)")
    if payout > engine.HIGH_VALUE_INR:
        reasons.append("payout above ₹1,00,000 (high value)")
    if score >= 55 or reasons:
        level = "HIGH"
    elif score >= 28 or state in ("REMINDER_DUE", "AUTO_CLOSE_DUE"):
        level = "MEDIUM"
    else:
        level = "LOW"
    return {
        "score": score,
        "level": level,
        "attention": reasons,
        "factors": [
            {"axis": "SLA urgency", "points": a, "max": 34, "detail": detail_a},
            {"axis": "Flags & anomalies", "points": b, "max": 30, "detail": detail_b},
            {"axis": "Missing documents", "points": c, "max": 20, "detail": detail_c},
            {"axis": "Exposure vs IDV", "points": d, "max": 15, "detail": detail_d},
        ],
    }


def wall_now() -> datetime:
    """Used only by ops UI endpoints, never by claim intake or run-sla math."""
    return datetime.now().replace(microsecond=0)


def now_from(value, field="now") -> datetime:
    if value:
        return engine.parse_dt(value, field)
    return wall_now()


def claim_detail(conn, claim, now: datetime):
    claim["sla_state"] = sla.sla_state(claim, now)
    claim["audit"] = store.get_audit(conn, claim["claim_id"])
    claim["outbox"] = store.get_outbox(conn, claim["claim_id"])
    if claim.get("policy_no"):
        claim["policy"] = store.get_policy(conn, claim["policy_no"])
    if claim.get("garage_id"):
        claim["garage"] = store.get_garage(conn, claim["garage_id"])
    claim["risk"] = risk_assessment(claim, now)
    return claim


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "ClaimDesk/1.0"

    # ------------------------------------------------------------ plumbing
    def _send(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw or b"{}")
        except json.JSONDecodeError as exc:
            raise store.ApiError(400, f"invalid JSON body: {exc}")
        if not isinstance(body, dict):
            raise store.ApiError(400, "JSON object body required")
        return body

    def _static(self, path):
        if path in ("/", "/index.html"):
            path = "/index.html"
        elif path == "/ops":
            path = "/ops.html"
        file = (UI / path.lstrip("/")).resolve()
        if not str(file).startswith(str(UI.resolve())) or not file.is_file():
            return self._send(404, {"error": "not found"})
        data = file.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(file.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):  # quieter console
        pass

    # ------------------------------------------------------------ GET
    def do_GET(self):
        try:
            url = urlparse(self.path)
            path = unquote(url.path).rstrip("/") or "/"
            query = parse_qs(url.query)
            with store.connect() as conn:
                if path == "/api/meta":
                    return self._send(200, {
                        "today": json.loads((store.DATA / "policies.json")
                                            .read_text(encoding="utf-8"))["today"],
                        "policies": [dict(r) for r in conn.execute(
                            "SELECT * FROM policies ORDER BY policy_no")],
                        "garages": [dict(r) for r in conn.execute(
                            "SELECT * FROM garages ORDER BY garage_id")],
                    })
                if path == "/api/claims":
                    return self._send(200, self._list_claims(conn, query))
                if path.startswith("/api/claims/"):
                    cid = path[len("/api/claims/"):]
                    claim = store.get_claim(conn, cid)
                    if claim is None:
                        return self._send(404, {"error": f"unknown claim {cid}"})
                    return self._send(200, claim_detail(conn, claim, now_from(
                        (query.get("now") or [None])[0])))
                if path.startswith("/api/"):
                    return self._send(404, {"error": "not found"})
            return self._static(path)
        except store.ApiError as exc:
            return self._send(exc.code, {"error": exc.message})
        except Exception as exc:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            return self._send(500, {"error": str(exc)})

    def _list_claims(self, conn, query):
        where, params = [], []

        def eq(field, col):
            val = (query.get(field) or [None])[0]
            if val:
                where.append(f"{col} = ?")
                params.append(val)

        eq("status", "c.status")
        eq("policy_no", "c.policy_no")
        eq("claim_type", "c.claim_type")
        eq("garage_id", "c.garage_id")
        flag = (query.get("flag") or [None])[0]
        if flag:
            where.append("c.flags LIKE ?")
            params.append(f'%"{flag}"%')
        q = (query.get("q") or [None])[0]
        if q:
            where.append("(c.claim_id LIKE ? OR c.policy_no LIKE ? OR "
                         "c.description LIKE ? OR p.holder_first_name LIKE ? OR "
                         "p.reg_no LIKE ?)")
            params.extend([f"%{q}%"] * 5)
        clause = f"WHERE {' AND '.join(where)}" if where else ""
        sort_key = (query.get("sort") or ["claim_id"])[0]
        order = "DESC" if (query.get("order") or ["asc"])[0].lower() == "desc" else "ASC"
        limit = min(int((query.get("limit") or ["500"])[0]), 2000)
        offset = int((query.get("offset") or ["0"])[0])
        now = now_from((query.get("now") or [None])[0])
        base_sql = ("SELECT c.*, p.holder_first_name, p.city, p.reg_no, "
                    "p.make_model, p.idv_inr "
                    "FROM claims c LEFT JOIN policies p ON p.policy_no = c.policy_no "
                    f"{clause}")

        def decorate(row):
            claim = store._row_to_claim(row)
            claim["sla_state"] = sla.sla_state(claim, now)
            claim["risk"] = risk_assessment(claim, now)
            return claim

        if sort_key == "risk":
            # Risk is computed in Python, so rank all matches first, then page.
            rows = conn.execute(base_sql, params).fetchall()
            claims = [decorate(r) for r in rows]
            claims.sort(key=lambda c: ((c["risk"]["score"], c["claim_id"])
                                       if order == "ASC" else
                                       (-c["risk"]["score"], c["claim_id"])))
            claims = claims[offset:offset + limit]
        else:
            col = SORTABLE.get(sort_key, "c.claim_id")
            rows = conn.execute(
                base_sql + f" ORDER BY {col} {order} LIMIT ? OFFSET ?",
                params + [limit, offset]).fetchall()
            claims = [decorate(r) for r in rows]
        return {"claims": claims, "count": len(claims)}

    # ------------------------------------------------------------ POST
    def do_POST(self):
        try:
            path = unquote(urlparse(self.path).path).rstrip("/")
            body = self._body()
            with store.connect() as conn:
                if path == "/api/admin/reset":
                    return self._send(200, store.reset(conn))
                if path == "/api/claims":
                    resp = engine.evaluate(conn, body)
                    conn.commit()
                    return self._send(200, resp)
                if path == "/api/admin/run-sla":
                    now = now_from(body.get("now"))
                    actions = sla.run_sla(conn, now)
                    conn.commit()
                    return self._send(200, {"actions": actions})
                if path.startswith("/api/claims/") and path.endswith("/status"):
                    cid = path[len("/api/claims/"):-len("/status")]
                    return self._send(200, self._update_status(conn, cid, body))
                return self._send(404, {"error": "not found"})
        except store.ApiError as exc:
            return self._send(exc.code, {"error": exc.message})
        except Exception as exc:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            return self._send(500, {"error": str(exc)})

    def _update_status(self, conn, cid, body):
        claim = store.get_claim(conn, cid)
        if claim is None:
            raise store.ApiError(404, f"unknown claim {cid}")
        now = now_from(body.get("now"))
        now_iso = now.isoformat()
        new_status = body.get("status")
        note = body.get("note")
        if new_status is not None:
            new_status = str(new_status).strip().upper()
            if new_status not in engine.STATUSES:
                raise store.ApiError(400, f"invalid status {new_status!r}; "
                                          f"one of {engine.STATUSES}")
        amount = body.get("approved_amount_inr")
        if amount is not None:
            try:
                amount = int(amount)
            except (TypeError, ValueError):
                raise store.ApiError(400, "approved_amount_inr must be an integer")

        if not new_status and not note and amount is None:
            raise store.ApiError(400, "nothing to update: send status, note or approved_amount_inr")

        if new_status and new_status != claim["status"]:
            old = claim["status"]
            claim["status"] = new_status
            claim["status_updated_at"] = now_iso
            # Ops approvals feed back into zero-dep counting; seed the paid
            # amount from the engine estimate when ops does not supply one.
            if (amount is None and new_status in engine.APPROVED_STATUSES
                    and claim.get("approved_amount_inr") is None):
                amount = claim.get("estimated_payable_inr")
            if amount is not None:
                claim["approved_amount_inr"] = amount
            store.upsert_claim(conn, claim)
            store.audit(conn, cid, now_iso, "STATUS_UPDATED",
                        {"from": old, "to": new_status, "note": note})
        else:
            if amount is not None and amount != claim.get("approved_amount_inr"):
                claim["approved_amount_inr"] = amount
                store.upsert_claim(conn, claim)
                store.audit(conn, cid, now_iso, "AMOUNT_UPDATED",
                            {"approved_amount_inr": amount})
            if note:
                store.audit(conn, cid, now_iso, "NOTE", {"note": note})
        return claim_detail(conn, store.get_claim(conn, cid), now)


def main():
    store.init()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.allow_reuse_address = True
    print(f"ClaimDesk listening on http://{HOST}:{PORT}  (UI: / and /ops)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
