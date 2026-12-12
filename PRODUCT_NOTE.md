# Product Note: ClaimDesk

## 1. Who I'm building for
- Customer: A car owner whose car was damaged in a collision or parking incident and needs clear guidance on required documents, expected payout, and NCB impact without chasing calls.
- Ops person: A claims executive processing hundreds of claims daily who needs instant visibility into missing documents, risk flags, and exact rule reasons (R1-R8) instead of manual triage.

## 2. My bet
- Bet: Show transparent payout calculations, NCB trade-offs, and exact missing documents immediately to customers, while surfacing matched rules, flags, and an auditable action trail to ops.
- Where you'll see it: In the Customer app's claim submission & status timeline card, and in the Ops app's queue badges and claim detail decision breakdown panel.

## 3. My two screens
- Customer screen (file & track claim):
  [Policy + vehicle lookup] -> [Claim type, date, garage, docs checklist, estimate lines] -> [Live status timeline + next step / missing docs / NCB advisory]
  Most important thing: Clear next step for the customer and upfront payout/NCB clarity.
- Ops screen (triage queue & detail):
  [Filterable/sortable claims queue with flags & SLA status] | [Claim detail: policy, vehicle, docs, estimate, rule breakdown, audit trail, status/note actions]
  Most important thing: Why the engine routed the claim (rule + flags) and fast, auditable status updates.

## 4. My assumptions
- Duplicates: DUPLICATE_SUSPECTED checks claims on the same policy (excluding REJECTED and AUTO_CLOSED) whose incident_date is within 3 days.
- Zero-dep limit: Only prior claims already in the DB with status FAST_TRACK_APPROVED, APPROVED, or SETTLED count toward the 2-claim zero-dep cap in the policy year.
- Reset: POST /api/admin/reset restores seed_claims.json and clears post-seed test mutations/outbox entries.
