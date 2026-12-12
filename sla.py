"""B5 SLA job: reminders (S1), auto-close (S2) and breach alerts (S3).

Evaluation order per claim is S1 -> S2 -> S3 with at most one action per claim
per run: each rule is tested against the claim's pre-run state, so a third
reminder sent by S1 in this run cannot also trigger S2 in the same run.
All time math is driven by the `now` passed in the request body, never the
wall clock.
"""
from datetime import datetime, timedelta

import store

REMINDER_LIMIT = 3
REMINDER_MIN_HOURS = 72
AUTO_CLOSE_MIN_DAYS = 15
BREACH_AFTER_HOURS = 48
REVIEW_STATUSES = ("MANUAL_REVIEW", "SENIOR_REVIEW")


def _parse(ts):
    if not ts:
        return None
    try:
        return datetime.fromisoformat(str(ts).replace("Z", ""))
    except ValueError:
        return None


def sla_state(claim, now: datetime) -> str:
    """Non-mutating SLA posture for queue/detail views (same thresholds)."""
    status = claim.get("status")
    updated = _parse(claim.get("status_updated_at"))
    if status == "DOCS_PENDING":
        reminders = claim.get("reminders_sent") or 0
        if reminders < REMINDER_LIMIT:
            base = _parse(claim.get("last_reminder_at")) or updated
            if base and now - base >= timedelta(hours=REMINDER_MIN_HOURS):
                return "REMINDER_DUE"
        elif updated and now - updated >= timedelta(days=AUTO_CLOSE_MIN_DAYS):
            return "AUTO_CLOSE_DUE"
        return "WAITING_DOCS"
    if status in REVIEW_STATUSES:
        if updated and now - updated > timedelta(hours=BREACH_AFTER_HOURS):
            return "SLA_BREACH"
        return "IN_REVIEW"
    return "CLOSED"


def run_sla(conn, now: datetime):
    """Apply S1..S3 as of `now`; returns contract actions and persists
    reminders, auto-closes, audit entries and outbox messages."""
    actions = []
    for claim in store.all_claims(conn):
        status = claim["status"]
        updated = _parse(claim.get("status_updated_at"))
        action = None

        if status == "DOCS_PENDING":
            reminders = claim.get("reminders_sent") or 0
            if reminders < REMINDER_LIMIT:
                base = _parse(claim.get("last_reminder_at")) or updated
                if base and now - base >= timedelta(hours=REMINDER_MIN_HOURS):  # S1
                    action = "REMINDER_SENT"
                    claim["reminders_sent"] = reminders + 1
                    claim["last_reminder_at"] = now.isoformat()
                    store.upsert_claim(conn, claim)
                    store.audit(conn, claim["claim_id"], now.isoformat(),
                                "REMINDER_SENT",
                                {"reminders_sent": claim["reminders_sent"]})
                    store.notify(conn, claim["claim_id"], "customer", "REMINDER",
                                 {"reminders_sent": claim["reminders_sent"],
                                  "missing_documents": claim.get("missing_documents") or []},
                                 now.isoformat())
            elif updated and now - updated >= timedelta(days=AUTO_CLOSE_MIN_DAYS):  # S2
                action = "AUTO_CLOSED"
                claim["status"] = "AUTO_CLOSED"
                claim["status_updated_at"] = now.isoformat()
                store.upsert_claim(conn, claim)
                store.audit(conn, claim["claim_id"], now.isoformat(),
                            "AUTO_CLOSED", {})
                store.notify(conn, claim["claim_id"], "customer", "AUTO_CLOSED",
                             {}, now.isoformat())
        elif status in REVIEW_STATUSES:
            if updated and now - updated > timedelta(hours=BREACH_AFTER_HOURS):  # S3
                action = "SLA_BREACH"
                store.audit(conn, claim["claim_id"], now.isoformat(),
                            "SLA_BREACH", {"status_updated_at": updated.isoformat()})
                store.notify(conn, claim["claim_id"], "ops_lead", "SLA_BREACH",
                             {"pending_since": updated.isoformat()}, now.isoformat())

        if action:
            actions.append({"claim_id": claim["claim_id"], "action": action})
    return actions
