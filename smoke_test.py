"""Edge-case smoke test for ClaimDesk (stdlib only)."""
import json
import urllib.request

BASE = "http://localhost:8000"


def post(path, body=None):
    req = urllib.request.Request(BASE + path, method="POST",
                                 data=json.dumps(body or {}).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read())


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=15) as r:
        return json.loads(r.read())


def claim(cid, policy, ctype, incident, reported, docs, estimate,
          licence=True, alcohol=False, commercial=False, cause="collision",
          garage="G-01"):
    return {"claim_id": cid, "policy_no": policy, "claim_type": ctype,
            "incident_date": incident, "reported_at": reported,
            "garage_id": garage, "description": "edge test",
            "declarations": {"driver_had_valid_licence": licence,
                             "alcohol_involved": alcohol,
                             "commercial_use": commercial, "cause": cause},
            "documents_submitted": docs, "estimate": estimate}


ok = 0
fail = []


def check(name, cond, got=None):
    global ok
    if cond:
        ok += 1
        print(f"  ok   {name}")
    else:
        fail.append(name)
        print(f"  FAIL {name}  got={got!r}")


print("== reset & run-sla actions ==")
post("/api/admin/reset")
sla = post("/api/admin/run-sla", {"now": "2026-12-12T18:00:00"})
acts = {a["claim_id"]: a["action"] for a in sla["actions"]}
check("3 actions", len(sla["actions"]) == 3, sla)
check("CL-0111 REMINDER_SENT", acts.get("CL-0111") == "REMINDER_SENT", acts)
check("CL-0113 AUTO_CLOSED", acts.get("CL-0113") == "AUTO_CLOSED", acts)
check("CL-0115 SLA_BREACH", acts.get("CL-0115") == "SLA_BREACH", acts)
check("action keys exact", all(set(a) == {"claim_id", "action"} for a in sla["actions"]))

print("== reset clears SLA mutations ==")
post("/api/admin/reset")
c = get("/api/claims/CL-0113")
check("CL-0113 back to DOCS_PENDING", c["status"] == "DOCS_PENDING", c["status"])
check("CL-0113 reminders back to 3-seed", c["reminders_sent"] == 3, c["reminders_sent"])
check("audit cleared on reset", get("/api/claims/CL-0113")["audit"] == [])

print("== idempotent SLA run (no reset between runs) ==")
post("/api/admin/reset")
first = post("/api/admin/run-sla", {"now": "2026-12-12T18:00:00"})
check("first run: 3 actions", len(first["actions"]) == 3, first)
sla2 = post("/api/admin/run-sla", {"now": "2026-12-12T18:02:00"})
check("S1/S2 silent on immediate re-run",
      {a["claim_id"] for a in sla2["actions"]} <= {"CL-0115"}, sla2)
sla3 = post("/api/admin/run-sla", {"now": "2026-12-12T23:00:00"})
check("S3 re-alerts while breach persists (literal rule)",
      [a["claim_id"] for a in sla3["actions"]] == ["CL-0115"], sla3)

print("== zero-dep exhausted on MP-1008 (2 approved seeded) ==")
post("/api/admin/reset")
r = post("/api/claims", claim("ZX-1", "MP-1008", "accident", "2026-12-01",
                              "2026-12-01T10:00:00",
                              ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                              [{"item": "Door", "part_type": "metal", "amount_inr": 10000},
                               {"item": "Labour", "part_type": "labour", "amount_inr": 2000}]))
# metal 2024-12-20 -> 2026-12-01 = 23 full months (day 1 < 20 -> 23) -> 13-24 band = 10%
check("ZERO_DEP_EXHAUSTED flagged", r["flags"] == ["ZERO_DEP_EXHAUSTED"], r["flags"])
check("depreciation applied despite addon", r["estimated_payable_inr"] == 10000 * 0.9 + 2000 - 1000,
      r["estimated_payable_inr"])
check("still fast-tracks via R7", r["status"] == "FAST_TRACK_APPROVED", r["status"])
check("notifications APPROVED", r["notifications"] == ["ACK", "APPROVED"], r["notifications"])

print("== zero-dep active on MP-1008 for first-2 rule (fresh year? no) -> MP-1001 control ==")
post("/api/admin/reset")
r = post("/api/claims", claim("ZX-2", "MP-1001", "accident", "2026-12-01",
                              "2026-12-01T10:00:00",
                              ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                              [{"item": "Door", "part_type": "metal", "amount_inr": 10000},
                               {"item": "Labour", "part_type": "labour", "amount_inr": 2000}]))
check("no dep under active zero-dep", r["estimated_payable_inr"] == 11000,
      r["estimated_payable_inr"])
check("no flags", r["flags"] == [], r["flags"])

print("== duplicate window symmetric, 3 days inclusive, excludes REJECTED ==")
post("/api/admin/reset")
r = post("/api/claims", claim("ZX-3", "MP-1008", "accident", "2026-07-25",
                              "2026-07-25T10:00:00",
                              ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                              [{"item": "X", "part_type": "plastic", "amount_inr": 3000}]))
check("dup vs CL-0102 (exactly 3 days) -> MANUAL_REVIEW",
      r["status"] == "MANUAL_REVIEW" and
      set(r["flags"]) == {"DUPLICATE_SUSPECTED", "ZERO_DEP_EXHAUSTED"}, r)
r = post("/api/claims", claim("ZX-4", "MP-1012", "accident", "2026-10-23",
                              "2026-10-23T10:00:00",
                              ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                              [{"item": "X", "part_type": "plastic", "amount_inr": 3000}]))
check("4 days from CL-0105 (REJECTED, excluded) -> no dup", r["flags"] == [], r["flags"])

print("== re-filing same claim_id does not self-duplicate ==")
r = post("/api/claims", claim("ZX-16", "MP-1003", "accident", "2026-12-01",
                              "2026-12-01T10:00:00",
                              ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                              [{"item": "X", "part_type": "plastic", "amount_inr": 3000}]))
check("fresh claim no dup", r["flags"] == [] and r["status"] == "FAST_TRACK_APPROVED", r)
r2 = post("/api/claims", claim("ZX-16", "MP-1003", "accident", "2026-12-01",
                               "2026-12-01T10:00:00",
                               ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                               [{"item": "X", "part_type": "plastic", "amount_inr": 3000}]))
check("refile: no self-dup, same decision",
      r2["flags"] == [] and r2["status"] == "FAST_TRACK_APPROVED", r2)

print("== theft missing FIR -> R3 DOCS_PENDING beats R4 ==")
post("/api/admin/reset")
r = post("/api/claims", claim("ZX-5", "MP-1011", "theft", "2026-11-01",
                              "2026-11-01T10:00:00",
                              ["RC", "DRIVING_LICENCE", "BOTH_KEYS"],
                              [{"item": "Vehicle", "part_type": "total", "amount_inr": 400000}]))
check("DOCS_PENDING", r["status"] == "DOCS_PENDING", r["status"])
check("missing FIR only", r["missing_documents"] == ["FIR"], r["missing_documents"])
check("HIGH_VALUE from computed payout", r["flags"] == ["HIGH_VALUE"], r["flags"])
check("payout still estimated", r["estimated_payable_inr"] == 399000, r["estimated_payable_inr"])
check("ACK+DOCS_MISSING", r["notifications"] == ["ACK", "DOCS_MISSING"], r["notifications"])

print("== exclusion beats docs; flags still computed ==")
r = post("/api/claims", claim("ZX-6", "MP-1004", "accident", "2026-12-01",
                              "2026-12-15T10:00:00", [],  # no docs at all
                              [{"item": "X", "part_type": "plastic", "amount_inr": 5000}],
                              licence=False))
check("REJECT_RECOMMENDED", r["status"] == "REJECT_RECOMMENDED", r["status"])
check("EXCLUSION first-match", "EXCLUSION" in r["flags"] and "POLICY_INACTIVE" not in r["flags"], r["flags"])
check("LATE still computed (15d)", "LATE_INTIMATION" in r["flags"], r["flags"])
check("missing docs listed", sorted(r["missing_documents"]) ==
      ["DRIVING_LICENCE", "PHOTOS", "RC", "REPAIR_ESTIMATE"], r["missing_documents"])
check("no customer msg on reject", r["notifications"] == ["ACK"], r["notifications"])

print("== inactive policy (MP-1005 expired 2026-11-27) ==")
r = post("/api/claims", claim("ZX-7", "MP-1005", "accident", "2026-12-10",
                              "2026-12-10T10:00:00",
                              ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                              [{"item": "X", "part_type": "metal", "amount_inr": 50000}]))
check("POLICY_INACTIVE", r["status"] == "REJECT_RECOMMENDED" and r["flags"] == ["POLICY_INACTIVE"], r)
check("payout 0", r["estimated_payable_inr"] == 0, r["estimated_payable_inr"])
print("   end-date inclusive:", post("/api/claims", claim(
    "ZX-8", "MP-1005", "accident", "2026-11-27", "2026-11-27T10:00:00",
    ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
    [{"item": "X", "part_type": "plastic", "amount_inr": 3000}]))["status"], "(expect not REJECT)")

print("== NCB advisory boundary ==")
post("/api/admin/reset")
# MP-1011 stake 3825; glass pays 100%: 4825 - 1000 = 3825 == stake -> R6 strict < fails -> R7
# incident 2026-11-01 is 33 days from seeded CL-0110 (2026-12-04), so no DUPLICATE flag
r = post("/api/claims", claim("ZX-9", "MP-1011", "glass", "2026-11-01",
                              "2026-11-01T10:00:00", ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
                              [{"item": "Glass", "part_type": "glass", "amount_inr": 4825}]))
check("payout==stake falls through to R7", r["status"] == "FAST_TRACK_APPROVED" and r["flags"] == [], r)

print("== non-network garage blocks R7 ==")
r = post("/api/claims", claim("ZX-10", "MP-1001", "glass", "2026-12-01",
                              "2026-12-01T10:00:00", ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
                              [{"item": "Glass", "part_type": "glass", "amount_inr": 5000}],
                              garage="G-02"))
check("MANUAL_REVIEW via R8", r["status"] == "MANUAL_REVIEW", r["status"])
check("payout unaffected by garage", r["estimated_payable_inr"] == 5000 - 1000, r["estimated_payable_inr"])

print("== EARLY_CLAIM boundary (day 14 flags, day 15 doesn't) ==")
r = post("/api/claims", claim("ZX-11", "MP-1012", "glass", "2026-10-14",  # start 2026-10-01
                              "2026-10-14T10:00:00", ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
                              [{"item": "Glass", "part_type": "glass", "amount_inr": 30000}]))
check("day 13 -> EARLY_CLAIM", "EARLY_CLAIM" in r["flags"], r["flags"])
r = post("/api/claims", claim("ZX-12", "MP-1012", "glass", "2026-10-16",
                              "2026-10-16T10:00:00", ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
                              [{"item": "Glass", "part_type": "glass", "amount_inr": 30000}]))
check("day 15 -> no EARLY_CLAIM", "EARLY_CLAIM" not in r["flags"], r["flags"])
check("30k payout > 25k -> R8 MANUAL_REVIEW", r["status"] == "MANUAL_REVIEW", r["status"])

print("== TOTAL_LOSS_CANDIDATE (non-theft) + IDV clamp ==")
post("/api/admin/reset")
r = post("/api/claims", claim("ZX-13", "MP-1009", "accident", "2026-12-01",
                              "2026-12-01T10:00:00",
                              ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                              [{"item": "Total", "part_type": "total", "amount_inr": 200000}]))
check("TOTAL_LOSS_CANDIDATE", "TOTAL_LOSS_CANDIDATE" in r["flags"], r["flags"])
check("SENIOR_REVIEW", r["status"] == "SENIOR_REVIEW", r["status"])
check("payout clamped to IDV 180000", r["estimated_payable_inr"] == 180000, r["estimated_payable_inr"])

print("== S1 exactly 72h boundary ==")
post("/api/admin/reset")
sla = post("/api/admin/run-sla", {"now": "2026-12-12T09:59:59"})
check("CL-0111 not yet at 71h59m", "CL-0111" not in {a["claim_id"] for a in sla["actions"]}, sla)
post("/api/admin/reset")
sla = post("/api/admin/run-sla", {"now": "2026-12-12T10:00:00"})
check("CL-0111 fires at exactly 72h", "CL-0111" in {a["claim_id"] for a in sla["actions"]}, sla)

print("== extra endpoints ==")
post("/api/admin/reset")
meta = get("/api/meta")
check("meta has 12 policies/11 garages", len(meta["policies"]) == 12 and len(meta["garages"]) == 11)
lst = get("/api/claims?status=DOCS_PENDING&sort=claim_id")
check("filter status=DOCS_PENDING -> 4 seeds",
      lst["count"] == 4 and {c["claim_id"] for c in lst["claims"]} ==
      {"CL-0111", "CL-0112", "CL-0113", "CL-0114"}, lst["count"])
lst = get("/api/claims?flag=ZERO_DEP_EXHAUSTED")
check("flag filter empty on seeds", lst["count"] == 0)
post("/api/claims", claim("ZX-14", "MP-1008", "accident", "2026-12-05",
                          "2026-12-05T10:00:00",
                          ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                          [{"item": "X", "part_type": "plastic", "amount_inr": 4000}]))
# 4000x0.5 (zero-dep exhausted) - 1000 = 1000 < NCB stake 4800 -> R6 fires before R7
lst = get("/api/claims?flag=ZERO_DEP_EXHAUSTED")
check("flag filter finds new claim", lst["count"] == 1, lst["count"])
lst = get("/api/claims?q=Sneha")
check("text search by holder", any(c["claim_id"] == "CL-0103" for c in lst["claims"]), lst["count"])
det = get("/api/claims/ZX-14")
check("detail has breakdown+audit+outbox+policy+garage",
      det["matched_rule"] == "R6" and det["status"] == "CUSTOMER_CONFIRMATION_PENDING"
      and det["estimated_payable_inr"] == 1000
      and det["audit"][0]["event"] == "FILED"
      and [m["template"] for m in det["outbox"]] == ["ACK", "NCB_ADVISORY"]
      and det["policy"]["holder_first_name"] == "Priyanka"
      and det["garage"]["network"] == 1,
      (det.get("matched_rule"), det.get("status"), det.get("estimated_payable_inr")))
upd = post("/api/claims/ZX-14/status",
           {"status": "APPROVED", "approved_amount_inr": 2500,
            "note": "checked with garage", "now": "2026-12-06T09:00:00"})
check("status update with explicit amount",
      upd["status"] == "APPROVED" and upd["approved_amount_inr"] == 2500,
      (upd["status"], upd["approved_amount_inr"]))
check("audit grows", [a["event"] for a in upd["audit"]][-2:] == ["FILED", "STATUS_UPDATED"],
      [a["event"] for a in upd["audit"]])
upd = post("/api/claims/ZX-14/status", {"note": "customer called", "now": "2026-12-06T10:00:00"})
check("note-only update", upd["audit"][-1]["event"] == "NOTE", upd["audit"][-1])
# ops approval feeds zero-dep count: MP-1008 now has 3 approved -> next claim flagged
r = post("/api/claims", claim("ZX-15", "MP-1008", "accident", "2026-12-06",
                              "2026-12-06T10:00:00",
                              ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
                              [{"item": "X", "part_type": "plastic", "amount_inr": 4000}]))
check("ops APPROVED feeds zero-dep count", "ZERO_DEP_EXHAUSTED" in r["flags"], r["flags"])

print(f"\n{ok} passed, {len(fail)} failed")
if fail:
    print("FAILED:", fail)
    raise SystemExit(1)
