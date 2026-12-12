"""Verify the Ops Intelligence layer: risk scores, sort=risk, detail payload,
brief/draft preconditions, and contract-endpoint isolation. Stdlib only."""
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


post("/api/admin/reset")
NOW = "2026-12-12T18:00:00"

print("== risk present on list & detail, absent on contract endpoints ==")
lst = get(f"/api/claims?now={NOW}")
check("queue returns 13 seeds", lst["count"] == 13, lst["count"])
check("every row has risk {score, level, factors}",
      all(isinstance(c.get("risk", {}).get("score"), int)
          and c["risk"]["level"] in ("HIGH", "MEDIUM", "LOW")
          and len(c["risk"]["factors"]) == 4 for c in lst["claims"]))
r0 = get("/api/claims/CL-0116")
check("detail carries risk + policy (seed: no engine breakdown, by design)",
      r0["risk"]["level"] in ("HIGH", "MEDIUM", "LOW")
      and r0.get("breakdown") is None and r0["policy"], r0.get("risk"))
check("factor points sum to the score",
      all(sum(f["points"] for f in c["risk"]["factors"]) == c["risk"]["score"]
          for c in lst["claims"]))
post("/api/claims", {
    "claim_id": "OI-0", "policy_no": "MP-1004", "claim_type": "accident",
    "incident_date": "2026-11-20", "reported_at": "2026-11-20T17:45:00",
    "garage_id": "G-05", "description": "PC-4 twin for detail check",
    "declarations": {"driver_had_valid_licence": True, "alcohol_involved": False,
                     "commercial_use": False, "cause": "collision"},
    "documents_submitted": ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
    "estimate": [{"item": "Front left door", "part_type": "metal", "amount_inr": 18000},
                 {"item": "Fender", "part_type": "metal", "amount_inr": 9000},
                 {"item": "Front bumper", "part_type": "plastic", "amount_inr": 8000},
                 {"item": "Paint", "part_type": "paint", "amount_inr": 7000},
                 {"item": "Labour", "part_type": "labour", "amount_inr": 6000}]})
r0b = get("/api/claims/OI-0")
check("API-filed detail: matched_rule + exclusions present for the brief",
      r0b["breakdown"]["matched_rule"] == "R8"
      and "exclusions" in r0b["breakdown"] and r0b["risk"]["factors"], r0b["breakdown"])

print("== determinism: same now -> identical scores ==")
lstA = get(f"/api/claims?now={NOW}")
lst2 = get(f"/api/claims?now={NOW}")
same = {c["claim_id"]: c["risk"]["score"] for c in lstA["claims"]} == \
       {c["claim_id"]: c["risk"]["score"] for c in lst2["claims"]}
check("scores identical across two runs", same)

print("== expected score bands for known seeds ==")
by_id = {c["claim_id"]: c for c in lst["claims"]}
check("CL-0115 (SLA breach) is HIGH via rulebook trigger",
      by_id["CL-0115"]["risk"]["level"] == "HIGH"
      and "SLA breach" in by_id["CL-0115"]["risk"]["attention"], by_id["CL-0115"]["risk"])
check("CL-0116 (theft, full-IDV estimate) is HIGH via exposure trigger",
      by_id["CL-0116"]["risk"]["level"] == "HIGH"
      and any("75%" in r for r in by_id["CL-0116"]["risk"]["attention"]),
      by_id["CL-0116"]["risk"])
check("CL-0101 (SETTLED, complete) is LOW",
      by_id["CL-0101"]["risk"]["level"] == "LOW", by_id["CL-0101"]["risk"])
check("CL-0111 (REMINDER_DUE) > CL-0101",
      by_id["CL-0111"]["risk"]["score"] > by_id["CL-0101"]["risk"]["score"])

print("== breach proximity: IN_REVIEW hours raise the score ==")
s18 = by_id["CL-0116"]["risk"]["score"]
lst3 = get("/api/claims?now=2026-12-13T12:00:00")  # +18h later
by_id3 = {c["claim_id"]: c for c in lst3["claims"]}
check("CL-0116 score grows as 48h window elapses",
      by_id3["CL-0116"]["risk"]["score"] > s18, (s18, by_id3["CL-0116"]["risk"]["score"]))

print("== sort=risk ranks highest first (default desc) ==")
lst4 = get(f"/api/claims?sort=risk&order=desc&now={NOW}")
scores = [c["risk"]["score"] for c in lst4["claims"]]
check("descending by score", scores == sorted(scores, reverse=True), scores)
check("ties broken by claim_id",
      all(not (a["risk"]["score"] == b["risk"]["score"]
               and a["claim_id"] > b["claim_id"])
          for a, b in zip(lst4["claims"], lst4["claims"][1:])))
lst5 = get(f"/api/claims?sort=risk&order=asc&now={NOW}")
scores5 = [c["risk"]["score"] for c in lst5["claims"]]
check("ascending works too", scores5 == sorted(scores5), scores5)
lst6 = get(f"/api/claims?sort=risk&status=DOCS_PENDING&now={NOW}")
check("sort=risk respects filters", lst6["count"] == 4
      and all(c["status"] == "DOCS_PENDING" for c in lst6["claims"]), lst6["count"])

print("== risk does not mutate anything ==")
before = get("/api/claims/CL-0115")
post(f"/api/claims?x=1", {}) if False else None
after = get("/api/claims/CL-0115")
check("status/reminders unchanged by risk calls",
      (before["status"], before["reminders_sent"], before["status_updated_at"]) ==
      (after["status"], after["reminders_sent"], after["status_updated_at"]))
check("no risk-derived audit entries",
      all(a["event"] not in ("RISK", "RISK_SCORED") for a in after["audit"]))

print("== contract endpoints untouched by the layer ==")
post("/api/admin/reset")  # drop OI-0 so its incident date can't duplicate-flag OI-1
resp = post("/api/claims", {
    "claim_id": "OI-1", "policy_no": "MP-1004", "claim_type": "accident",
    "incident_date": "2026-11-20", "reported_at": "2026-11-20T17:45:00",
    "garage_id": "G-05", "description": "exact PC-4 twin",
    "declarations": {"driver_had_valid_licence": True, "alcohol_involved": False,
                     "commercial_use": False, "cause": "collision"},
    "documents_submitted": ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
    "estimate": [{"item": "Front left door", "part_type": "metal", "amount_inr": 18000},
                 {"item": "Fender", "part_type": "metal", "amount_inr": 9000},
                 {"item": "Front bumper", "part_type": "plastic", "amount_inr": 8000},
                 {"item": "Paint", "part_type": "paint", "amount_inr": 7000},
                 {"item": "Labour", "part_type": "labour", "amount_inr": 6000}]})
check("POST /api/claims still returns exactly 6 fields",
      set(resp) == {"claim_id", "status", "flags", "estimated_payable_inr",
                    "missing_documents", "notifications"}, set(resp))
check("decision unchanged (exact PC-4 twin -> MANUAL_REVIEW 34500)",
      resp["status"] == "MANUAL_REVIEW" and resp["estimated_payable_inr"] == 34500
      and resp["flags"] == [], resp)
post("/api/admin/reset")
lst7 = get(f"/api/claims?now={NOW}")
check("reset leaves 13 seeds, none flagged by risk layer",
      lst7["count"] == 13 and all("OI-1" != c["claim_id"] for c in lst7["claims"]))
sla = post("/api/admin/run-sla", {"now": NOW})
check("run-sla unchanged (3 actions)",
      [a["action"] for a in sla["actions"]] == ["REMINDER_SENT", "AUTO_CLOSED", "SLA_BREACH"],
      sla)

print("== UI assets serve with the new pieces ==")
html = urllib.request.urlopen(BASE + "/ops", timeout=15).read().decode()
check("ops.html has Risk column + risk sort option",
      "<th>Risk</th>" in html and 'value="risk"' in html)
js = urllib.request.urlopen(BASE + "/ops.js", timeout=15).read().decode()
check("ops.js ships brief + draft + risk pill",
      all(s in js for s in ["Adjuster Triage Brief", "draftNotice",
                            "riskPill", "Copy draft", "Append to claim notes"]))
css = urllib.request.urlopen(BASE + "/styles.css", timeout=15).read().decode()
check("styles.css ships risk/brief styles",
      all(s in css for s in [".risk-HIGH", ".risk-MEDIUM", ".risk-LOW",
                             ".brief", ".draftbox", ".scorebar"]))

print(f"\n{ok} passed, {len(fail)} failed")
if fail:
    print("FAILED:", fail)
    raise SystemExit(1)
