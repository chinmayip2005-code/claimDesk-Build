# ClaimDesk — Decision Log

Companion to `PRODUCT_NOTE.md`. Every choice here maps to `02-rules.docx`
(Part A policy M-1..M-9, Part B ops playbook B1..B5, Part C API contract)
and was validated against `check_practice.py` (7/7) and the seeded SLA state.

## Stack & persistence

- **D1. Python 3 stdlib + SQLite, zero dependencies.** The judges' script uses
  only the standard library; matching that keeps the laptop demo friction-free.
  `ThreadingHTTPServer` serves both the JSON API and the static UI.
- **D2. File-backed SQLite (`claimdesk.db`), not memory.** Claims filed through
  `POST /api/claims` persist across requests (and server restarts) so later
  filings see them for `DUPLICATE_SUSPECTED` and zero-dep counting.
  `POST /api/admin/reset` deletes claims, audit trail and outbox, then
  re-inserts `seed_claims.json` verbatim. Policies/garages are reference data
  reloaded from `data/*.json` at boot; claims are seeded only if the table is
  empty, so a restart does not silently discard judge-filed data.
- **D3. Seed claims carry `flags: null` / `estimated_payable_inr: null`.**
  Engine results exist only for claims that were filed through the API; we do
  not retro-compute decisions for seed claims (their intake-time context is
  unknowable). The Ops UI shows their status/docs/SLA state regardless.

## Determinism

- **D4. No wall clock anywhere in intake or SLA math.** Filing a claim derives
  `status_updated_at` from `reported_at` (with `reminders_sent = 0`,
  `last_reminder_at = null`), so identical payloads always produce identical
  decisions and identical later SLA runs. `run-sla` uses only the `now` from
  the request body. The wall clock is used solely by the Ops UI convenience
  endpoints (`GET /api/claims?now=`, status updates), and every one of those
  accepts an explicit `now` override.

## Part A — payout math

- **D5. Car age counts full months to `incident_date`** (not to today), using
  "a month counts as complete only when the day of the month has been reached":
  `months = Δ(y,m); if incident.day < first_reg.day: months -= 1`.
  Verified: PC-2 → 14 months (10% metal), PC-4 → 46 months (25% metal).
- **D6. Depreciation rates** — plastic/rubber 50%, fibreglass 30%, glass 0%,
  paint 25%, labour 0%, metal banded ≤6/7–12/13–24/25–36/37–48/49–60/>60 →
  0/5/10/15/25/35/40%.
- **D7. Rounding once, half-up, at the end.** Lines are summed in exact
  `Decimal` arithmetic, the ₹1,000 deductible is subtracted, the result is
  clamped to `[0, IDV]` and only then rounded (`ROUND_HALF_UP`). Rounding per
  line first could drift a rupee; the checker's ±1 tolerance would hide it, we
  prefer to be exact. (Python's default `round()` is banker's rounding — avoid.)
- **D8. Theft pays `IDV − 1000` flat**, ignoring estimate lines (M-2 + the
  payout paragraph; PC-5 confirms 399000).
- **D9. Non-theft total loss stays line-by-line.** M-2 mentions "total loss"
  alongside theft, but the payout paragraph says flat-IDV "for theft" only, and
  the flag is literally a *candidate* flag. A non-theft claim with a huge
  estimate is paid line-by-line and clamped to the IDV. A non-theft estimate
  line with `part_type: "total"` is undefined in M-4; we apply 0% depreciation
  to unknown part types rather than invent a rate.

## Part B — flags & triage

- **D10. All six B2 flags are computed on every claim**, including claims that
  R1/R2 reject (B2 says "computed on every new claim"). Verified consequence:
  an inactive policy + late report yields `["POLICY_INACTIVE", "LATE_INTIMATION"]`.
- **D11. `HIGH_VALUE` uses the *returned* payout.** R1/R2 zero the payout, so
  the flag cannot fire on rejected claims; on every other path it uses the
  full computed payout — which is why PC-2 (`DOCS_PENDING`) still shows a real
  estimate, and a docs-missing ₹2L claim would be `DOCS_PENDING` + `HIGH_VALUE`.
  `TOTAL_LOSS_CANDIDATE` is independent (gross vs 75% of IDV) and can fire
  alongside `POLICY_INACTIVE`.
- **D12. `TOTAL_LOSS_CANDIDATE` never fires for theft** (rule wording), even
  when the gross estimate exceeds 75% of IDV — PC-5 (gross 400000 = IDV) expects
  exactly `["HIGH_VALUE"]`.
- **D13. `DUPLICATE_SUSPECTED`**: symmetric absolute window `≤ 3 days`
  (a future-dated incident on the same policy counts), excludes only
  `REJECTED` and `AUTO_CLOSED`, excludes the claim being evaluated itself
  (re-filing the same `claim_id` is an upsert and must not match itself),
  and matches on `incident_date` only — `reported_at` is irrelevant.
  Matches the PRODUCT_NOTE assumption.
- **D14. Zero-dep counting (M-5)**: count = claims on the same policy, excluding
  the claim being filed, with status `FAST_TRACK_APPROVED`/`APPROVED`/`SETTLED`
  and `incident_date` inside the policy year (`start_date..end_date`, inclusive).
  Counted from DB state, not chronology ("2 approved claims already exist").
  Seed data plants exactly two on MP-1008 (CL-0101, CL-0102), so the next
  MP-1008 claim gets M-4 depreciation *and* `ZERO_DEP_EXHAUSTED` — but the flag
  does not force a status; such a claim can still be `FAST_TRACK_APPROVED` via R7.
  Ops approvals via the status endpoint feed back into this count.
- **D15. Triage is strictly first-match (R1..R8)**; consequences we locked in:
  R3 beats R4 (theft without FIR → `DOCS_PENDING`, not `SENIOR_REVIEW`);
  R2 beats R3 (exclusion + missing docs → `REJECT_RECOMMENDED`);
  R5 beats R6 (a late-intimated claim with payout < NCB stake is
  `MANUAL_REVIEW` with **no** `NCB_ADVISORY` — that flag exists only when R6
  fires, i.e. only under `CUSTOMER_CONFIRMATION_PENDING`); R6 with
  payout == stake falls through to R7 (strict `<`); R7 requires a network
  garage and payout ≤ ₹25,000 inclusive; unknown `garage_id` behaves as
  non-network → R8.
- **D16. R1 covers an unknown `policy_no`** (a claim cannot be active on a
  policy that does not exist) → `REJECT_RECOMMENDED`, `POLICY_INACTIVE`, 0.
  Exclusion causes are limited to the four M-6 cases; any other/unknown
  `cause` is treated as covered. A *missing* `driver_had_valid_licence` key is
  "unknown" (lenient); an explicit `false` excludes.
- **D17. `EARLY_CLAIM` uses `< 15` days** from `start_date`, so an incident on
  day 0–14 flags, and an incident *before* `start_date` also flags (negative
  days are `< 15`); it will usually coincide with `POLICY_INACTIVE` (R1 wins).
- **D18. `LATE_INTIMATION` compares the *date part*** of `reported_at` with
  `incident_date`, strict `> 7` (exactly 7 days does not flag).
- **D19. `missing_documents` is always computed** — required set by claim type
  (B1) minus submitted (case-insensitive compare) — even when R1/R2 fire, since
  it is a first-class response field. Theft requires the driving licence too.
- **D20. Notifications exactly per B4.** `ACK` always; one `DOCS_MISSING`
  (not one per document) for `DOCS_PENDING`; `APPROVED` for
  `FAST_TRACK_APPROVED`; `NCB_ADVISORY` for `CUSTOMER_CONFIRMATION_PENDING`;
  `REJECT_RECOMMENDED` gets **no** automatic customer message (a human must
  confirm first); `MANUAL_REVIEW`/`SENIOR_REVIEW` get `ACK` only. Order in the
  response is `[ACK, <event>]` — the checker compares this list exactly.
- **D21. Contract response contains exactly the six fields.** Rich data
  (per-line depreciation, matched rule, audit trail, outbox) is served by
  `GET /api/claims/{id}` so the judged response stays minimal.
- **D22. A `FAST_TRACK_APPROVED` filing stores `approved_amount_inr`** equal to
  the estimate, mirroring how seed claims represent paid claims. Ops status
  updates to a paid status adopt the same default unless ops passes an explicit
  amount.

## SLA job (B5)

- **D23. S1 → S2 → S3, at most one action per claim per run.** Each rule tests
  the claim's *pre-run* state via an elif chain, so the third reminder S1 sends
  in this run cannot also trigger S2 in the same run (idempotent per `now`),
  and `AUTO_CLOSED`/reminded claims are re-evaluated cleanly on the next run.
- **D24. S1 base time** = `last_reminder_at` when present, else
  `status_updated_at` (rule wording). Firing S1 sets
  `last_reminder_at = now` and increments `reminders_sent`.
- **D25. Thresholds**: S1 `≥ 72h` and `reminders_sent < 3`; S2 `≥ 15 days` with
  exactly 3 reminders; S3 strict `> 48h` for `MANUAL_REVIEW`/`SENIOR_REVIEW`
  and sends to the ops lead without changing status.
- **D26. Verified against seed at `now = 2026-12-12T18:00:00`:** exactly
  CL-0111 `REMINDER_SENT` (80h since last reminder), CL-0113 `AUTO_CLOSED`
  (3 reminders, 22 days), CL-0115 `SLA_BREACH` (57h). The seed's near-misses
  (CL-0112 33h, CL-0114 11 days, CL-0116 30h) correctly stay silent — these are
  the boundary traps the hidden claims will probe.
- **D27. Action naming**: the contract action is `REMINDER_SENT` while the
  outbox template is `REMINDER` — both strings appear where appropriate.
- **D31. `SLA_BREACH` re-alerts while the breach persists.** S1 carries its own
  dedupe (`reminders_sent`, `last_reminder_at` → silent for 72h after sending)
  and S2 changes status, so neither refires; S3 defines no state, so we keep it
  a pure function of DB + `now` and re-alert on every run where the condition
  holds (verified: immediate re-run returns only the CL-0115 breach). An
  episode-dedupe would require inventing persistent state the rules don't
  define and would make `run-sla` non-idempotent as a query; if ops noise ever
  matters, a `last_breach_alert_at` column is the natural extension.

## API surface

- **D28. Contract endpoints are byte-faithful.** `POST /api/admin/reset` →
  `{"ok": true}`; `POST /api/claims` → the six-field decision;
  `POST /api/admin/run-sla` → `{"actions": [{"claim_id", "action"}]}`, actions
  in `claim_id` order for determinism. Timestamps are naive IST, no suffix.
- **D29. Extra endpoints for the two screens** (not judged): `GET /api/meta`,
  `GET /api/claims` with `status/policy_no/claim_type/garage_id/flag/q/sort/
  order/limit/offset/now`, `GET /api/claims/{id}` (detail + audit + outbox +
  SLA state), `POST /api/claims/{id}/status` (status/note/approved amount,
  optional `now`). SLA state shown in the queue (`REMINDER_DUE`,
  `AUTO_CLOSE_DUE`, `SLA_BREACH`, `WAITING_DOCS`, `IN_REVIEW`, `CLOSED`) uses
  the same thresholds as the job but never mutates anything.
- **D30. Ops notes & status changes write an audit trail** (`FILED`,
  `STATUS_UPDATED`, `NOTE`, `AMOUNT_UPDATED`, `REMINDER_SENT`, `AUTO_CLOSED`,
  `SLA_BREACH`) shown on both the Ops detail view and the Customer timeline.

## Ops Intelligence layer (human-in-the-loop, additive)

- **D32. The risk score is ranking-only and strictly read-only.** A new pure
  function in `server.py` (`risk_assessment`) computes a 0–100 score from four
  transparent axes — SLA posture/breach proximity (0–34), flags & claim
  sensitivity (0–30, capped), missing-document load (0–20), and financial
  exposure vs IDV (0–15) — and attaches it as an additive `risk` key on the two
  non-contract GET endpoints (`/api/claims`, `/api/claims/{id}`). It never
  mutates state, writes no audit/outbox rows, and never feeds back into
  R1–R8, M1–M9 or S1–S3; the judged endpoints are untouched (verified:
  `POST /api/claims` still returns exactly six fields, PC-4 twin decisions are
  byte-identical, run-sla actions unchanged).
- **D33. Deterministic scoring.** The score is a pure function of stored claim
  fields + the `now` passed in the query (default wall clock, ops-only path —
  same rule as D4). Round-half-up throughout; the same request always yields
  the same score, so two adjusters see identical priorities.
- **D34. Rulebook attention overrides.** Besides the score bands
  (≥55 HIGH, ≥28 MEDIUM, else LOW), the HIGH pill is forced when the rulebook
  itself demands attention regardless of arithmetic: an S3 `SLA_BREACH`, an
  estimate ≥ 75% of IDV (total-loss territory, mirrors B2's
  `TOTAL_LOSS_CANDIDATE` threshold), or a payout above the B2 `HIGH_VALUE`
  threshold. This keeps seed claims (which carry no engine flags by D3) from
  being under-ranked — e.g. CL-0115 (breached) and CL-0116 (full-IDV theft)
  surface as HIGH. Override reasons are returned in `risk.attention`.
- **D35. Seed claims score transparently, not punitively.** A claim with
  `flags: null` (pre-go-live seed, D3) earns a small 5-point "no engine
  evaluation recorded" uncertainty bump rather than fabricated flags, and the
  axis detail says exactly that.
- **D36. `sort=risk` is server-side and paginates safely.** Because the score
  is computed in Python (not SQL), `sort=risk` ranks *all* matching rows first
  and applies LIMIT/OFFSET afterwards; ties break by `claim_id` for stable
  ordering. The Ops UI's sort dropdown gained "risk / urgency (highest first)"
  and auto-sets descending order when chosen.
- **D37. The Adjuster Triage Brief is client-side synthesis of existing
  fields** — matched rule → plain-English story (per R1–R8, with explicit
  fallback text for seed claims that have no engine breakdown), gross →
  depreciation → deductible → clamp financial trail (with theft's flat
  IDV−1000 basis and zero-dep usage), risk factors with per-axis points, and a
  recommended next action keyed off status (request docs / escalate / call
  customer / confirm rejection / no action). No new endpoints, no persistence.
- **D38. The Draft Customer Notice is a draft, never a send.** It renders a
  polite, claim-specific message (claim ID, policy, vehicle, exact missing
  documents or status-appropriate next steps) into an editable textarea with
  clipboard copy (with a select-text fallback since clipboard APIs need
  secure contexts) and an explicit "Append to claim notes" button that writes
  an ops `NOTE` audit entry through the existing status endpoint — clearly
  labelled "(reviewed by ops, not auto-sent)" so the human stays the sender
  of record. B4's rule that rejections are never messaged automatically is
  unaffected: the human composes and chooses everything.
- **D39. Fully offline.** The layer adds zero external calls: the score lives
  in `server.py`, the brief/draft synthesis lives in `ops.js`, and the only
  APIs touched are the existing local ones. Demo-safe on an airplane.

## Known ambiguities (resolution noted)

| # | Ambiguity | Resolution |
|---|---|---|
| A1 | Flags on rejected claims | All six B2 flags still computed (D10); `HIGH_VALUE` can't fire because payout is 0 (D11) |
| A2 | "total loss" payout for non-theft | Line-by-line + IDV clamp; flat IDV−1000 for theft only (D8/D9) |
| A3 | Zero-dep window for counting | Incident date must fall inside the policy year (D14) |
| A4 | Duplicate window direction | Symmetric `abs(Δ) ≤ 3` days (D13) |
| A5 | Non-theft `part_type: "total"` | 0% depreciation (unknown types never inflate payout) (D9) |
| A6 | `now` missing on run-sla | Falls back to wall clock (ops-only path; contract always sends it) |
| A7 | Unknown `claim_type` | Required-docs set is empty → R3 cannot fire (D19) |
| A8 | Repeat `SLA_BREACH` alerts across runs | Re-alert while condition holds; S3 defines no dedupe state (D31) |

## Verification

- `python check_practice.py http://localhost:8000` → **7/7 practice claims
  match**; run-sla returns 3 actions (see D26).
- `python smoke_test.py` (54 assertions, all passing) additionally covers:
  reset clearing SLA mutations + audit; SLA idempotency across back-to-back
  runs; zero-dep exhaustion on MP-1008 (depreciation + flag + still R7);
  symmetric/inclusive duplicate window with REJECTED excluded and no
  self-duplicate on refile; R3-beats-R4 (theft without FIR) with `HIGH_VALUE`
  still computed; R2 beats R3 with all six B2 flags present on a rejected
  claim; policy end-date inclusivity; payout==NCB-stake falling through to R7;
  non-network garage forcing R8 without touching the payout; EARLY_CLAIM
  day-14/day-15 boundary; TOTAL_LOSS_CANDIDATE with IDV clamp; S1 exactly-72h
  boundary; and every extra endpoint (meta, filtered/sorted queue, detail with
  audit+outbox, status/note/amount updates, ops approvals feeding zero-dep
  counting).
- `python ops_intel_test.py` (24 assertions, all passing) covers the Ops
  Intelligence layer: risk present and factor-consistent on list/detail;
  deterministic across repeated runs; seed bands (CL-0115/CL-0116 HIGH via
  rulebook triggers, CL-0101 LOW); breach-proximity score growth; sort=risk
  desc/asc with filters and stable ties; zero mutation of status/reminders/
  audit; contract endpoints byte-identical (six-field response, PC-4 twin
  decision, run-sla actions); and the UI assets shipping the Risk column,
  risk sort option, brief, draft generator and styles.
- Seed-derived cross-checks: every `approved_amount_inr` in `seed_claims.json`
  reproduces exactly from the D5–D7 math (e.g. CL-0103: 6000×0.5 + 2500×0.75 +
  2000 − 1000 = 5875), which is what gave us confidence in the payout rules.
