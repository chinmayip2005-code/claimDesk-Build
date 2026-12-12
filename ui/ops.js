/* SureDrive · Ops UI */
"use strict";

const STATUSES = ["DOCS_PENDING", "MANUAL_REVIEW", "SENIOR_REVIEW",
  "CUSTOMER_CONFIRMATION_PENDING", "FAST_TRACK_APPROVED", "APPROVED",
  "SETTLED", "REJECTED", "AUTO_CLOSED"];
const FLAGS = ["EARLY_CLAIM", "LATE_INTIMATION", "DUPLICATE_SUSPECTED",
  "TOTAL_LOSS_CANDIDATE", "HIGH_VALUE", "ZERO_DEP_EXHAUSTED",
  "POLICY_INACTIVE", "EXCLUSION", "NCB_ADVISORY"];
const REQUIRED = {
  accident: ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
  theft: ["RC", "DRIVING_LICENCE", "FIR", "BOTH_KEYS"],
  flood: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
  glass: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
};

const $ = (id) => document.getElementById(id);
const inr = (n) => (n === null || n === undefined) ? "—" : "₹" + Number(n).toLocaleString("en-IN");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let SELECTED = null;

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

const badge = (s) => `<span class="badge st-${esc(s)}">${esc(s)}</span>`;
const slaChip = (s) => `<span class="badge sla-${esc(s)}">${esc(s)}</span>`;
const chips = (f) => (f || []).map((x) => `<span class="chip">${esc(x)}</span>`).join("") ||
  '<span class="muted small">—</span>';

/* ------------------------------------------------- risk pill (Ops Intel) */
function riskPill(r) {
  if (!r || r.score == null) return '<span class="muted small">—</span>';
  const tip = `Triage risk ${r.score}/100\n` +
    (r.factors || []).map((f) => `${f.axis}: ${f.points}/${f.max} — ${f.detail}`).join("\n") +
    ((r.attention || []).length ? `\nRulebook triggers: ${r.attention.join("; ")}` : "");
  return `<span class="badge risk-${esc(r.level)}" title="${esc(tip)}">${esc(r.level)} ${r.score}</span>` +
    `<div class="scorebar ${esc(r.level)}"><i style="width:${Number(r.score) || 0}%"></i></div>`;
}

/* ---------------------------------------------------------------- queue */
function listQuery() {
  const p = new URLSearchParams();
  if ($("fQ").value.trim()) p.set("q", $("fQ").value.trim());
  if ($("fStatus").value) p.set("status", $("fStatus").value);
  if ($("fFlag").value) p.set("flag", $("fFlag").value);
  p.set("sort", $("fSort").value);
  p.set("order", $("fOrder").value);
  const now = $("slaNow").value;
  if (now) p.set("now", now.length === 16 ? now + ":00" : now);
  return p.toString();
}

async function loadQueue() {
  const data = await api("/api/claims?" + listQuery());
  $("queue").innerHTML = data.claims.map((c) => `
    <tr class="click ${SELECTED === c.claim_id ? "sel" : ""}" data-id="${esc(c.claim_id)}">
      <td><b>${esc(c.claim_id)}</b><div class="small muted">${esc(c.reported_at || "")}</div></td>
      <td>${esc(c.policy_no)}<div class="small muted">${esc(c.holder_first_name || "")} · ${esc(c.reg_no || "")}</div></td>
      <td>${esc(c.claim_type)}</td>
      <td>${esc(c.incident_date)}</td>
      <td>${badge(c.status)}<div class="small muted">upd ${esc(c.status_updated_at || "—")}</div></td>
      <td>${riskPill(c.risk)}</td>
      <td>${chips(c.flags)}</td>
      <td class="num money">${inr(c.estimated_payable_inr)}</td>
      <td>${slaChip(c.sla_state)}<div class="small muted">rem ${c.reminders_sent ?? 0}</div></td>
      <td class="small">${(c.missing_documents || []).map(esc).join(", ") || "—"}</td>
    </tr>`).join("") ||
    '<tr><td colspan="10" class="muted">No claims match the filters.</td></tr>';
  $("queueCount").textContent = `${data.count} claim(s)`;
  [...$("queue").querySelectorAll("tr.click")].forEach((tr) => {
    tr.onclick = () => openDetail(tr.dataset.id);
  });
}

/* ---------------------------------------------------------------- detail */
function docsBlock(detail) {
  const req = REQUIRED[detail.claim_type] || [];
  const have = new Set(detail.documents_submitted || []);
  const missing = detail.missing_documents || [];
  return `<table><thead><tr><th>Required</th><th>Submitted</th></tr></thead><tbody>${
    req.map((d) => `<tr><td>${esc(d)}</td><td>${
      have.has(d) ? '<span class="chip ok">yes</span>'
        : (missing.includes(d) ? '<span class="chip bad">missing</span>'
                               : '<span class="chip neutral">no</span>')}</td></tr>`).join("")
    || '<tr><td colspan="2" class="muted">unknown claim type</td></tr>'}</tbody></table>`;
}

function breakdownBlock(detail) {
  const b = detail.breakdown;
  if (!b) return '<div class="muted small">Engine breakdown exists only for claims filed through the API.</div>';
  const lines = (b.lines || []).map((l) => `
    <tr><td>${esc(l.item)}</td><td>${esc(l.part_type)}</td>
    <td class="num">${inr(l.amount_inr)}</td><td class="num">${Math.round((l.dep_rate || 0) * 100)}%</td>
    <td class="num">${inr(l.after_dep_inr)}</td></tr>`).join("");
  return `
    <div class="kv" style="margin-bottom:8px">
      <div class="k">Matched rule</div><div><b>${esc(b.matched_rule || "—")}</b> → ${badge(detail.status)}</div>
      <div class="k">Policy active</div><div>${b.policy_active_on_incident ? "yes" : "<b>no</b>"}</div>
      <div class="k">Exclusions</div><div>${(b.exclusions || []).map(esc).join("; ") || "none"}</div>
      <div class="k">IDV</div><div>${inr(b.idv_inr)}</div>
      <div class="k">Gross estimate</div><div>${inr(b.gross_estimate_inr)}</div>
      <div class="k">Zero-dep</div><div>${b.zero_dep_addon ?
        (b.zero_dep_waived ? `applied (${b.approved_zero_dep_claims}/2 approved claims used)` :
         `exhausted (${b.approved_zero_dep_claims}/2 used → depreciation applies)`) : "not on policy"}</div>
      <div class="k">Car age</div><div>${b.car_age_months ?? "—"} full months at incident</div>
      <div class="k">NCB at stake</div><div>${inr(b.ncb_stake_inr)}</div>
      <div class="k">Raw payout</div><div>${inr(b.raw_payout_inr)}</div>
      <div class="k">Final payout</div><div><b>${inr(b.final_payout_inr)}</b>${b.clamped_to_idv ? " (clamped to IDV)" : ""}</div>
    </div>
    ${lines ? `<table><thead><tr><th>Item</th><th>Part</th><th class="num">Amount</th>
      <th class="num">Dep.</th><th class="num">After</th></tr></thead><tbody>${lines}</tbody></table>` : ""}`;
}

function auditBlock(rows) {
  return `<ul class="timeline">${(rows || []).map((a) => `
    <li><div class="t-what">${esc(a.event)}</div>
      <div class="t-when">${esc(a.at || "")}</div>
      ${a.detail ? `<div class="small muted">${esc(JSON.stringify(a.detail))}</div>` : ""}</li>`).join("")
    || '<li class="muted">No audit entries.</li>'}</ul>`;
}

function outboxBlock(rows) {
  return `<ul class="timeline">${(rows || []).map((m) => `
    <li><div class="t-what">${esc(m.template)} <span class="muted">→ ${esc(m.to_role)}</span></div>
      <div class="t-when">${esc(m.created_at || "")}</div>
      ${m.detail ? `<div class="small muted">${esc(JSON.stringify(m.detail))}</div>` : ""}</li>`).join("")
    || '<li class="muted">Outbox is empty.</li>'}</ul>`;
}

/* --------------------------------------------------- Ops Intel: triage brief */
function grossEstimate(d) {
  const b = d.breakdown || {};
  if (b.gross_estimate_inr != null) return b.gross_estimate_inr;
  return (d.estimate || []).reduce((s, l) => s + (parseInt(l.amount_inr, 10) || 0), 0);
}

function decisionStory(d) {
  const b = d.breakdown || {};
  const rule = b.matched_rule;
  const gross = grossEstimate(d);
  const idv = b.idv_inr ?? (d.policy || {}).idv_inr;
  const miss = d.missing_documents || [];
  const fl = d.flags || [];
  if (rule === "R1") {
    return `Policy <b>${esc(d.policy_no)}</b> was <b>not active</b> on the incident date
      ${esc(d.incident_date)} (policy window ${esc((d.policy || {}).start_date || "?")} →
      ${esc((d.policy || {}).end_date || "?")}). Nothing is payable under M-7; payout is set to 0.`;
  }
  if (rule === "R2") {
    return `An <b>exclusion</b> under M-6 applies: ${esc((b.exclusions || []).join("; "))}.
      Nothing is payable; payout is set to 0.`;
  }
  if (rule === "R3") {
    return `Required documents are missing (<b>${miss.map(esc).join(", ") || "—"}).</b>
      The claim is parked at DOCS_PENDING until the customer supplies them (B1 checklist).`;
  }
  if (rule === "R4") {
    const why = d.claim_type === "theft" ? "the claim is a <b>theft</b>"
      : fl.includes("TOTAL_LOSS_CANDIDATE")
        ? `the gross estimate ${inr(gross)} exceeds 75% of the IDV (${inr(idv)}) — <b>total-loss candidate</b>`
        : `the estimated payout exceeds ₹1,00,000 — <b>high value</b>`;
    return `Senior review is required because ${why}. A senior adjuster must sign off (B3/R4).`;
  }
  if (rule === "R5") {
    const marks = [];
    if (fl.includes("EARLY_CLAIM")) marks.push("incident is within 15 days of policy start (EARLY_CLAIM)");
    if (fl.includes("LATE_INTIMATION")) marks.push("reported more than 7 days after the incident (LATE_INTIMATION)");
    if (fl.includes("DUPLICATE_SUSPECTED")) marks.push("another claim on this policy has an incident date within 3 days (DUPLICATE_SUSPECTED)");
    return `Manual review is required: ${marks.map(esc).join("; ")}. Verify these markers before approving (B3/R5).`;
  }
  if (rule === "R6") {
    return `The estimated payout (<b>${inr(d.estimated_payable_inr)}</b>) is <b>less than the no-claim
      bonus at stake</b> (<b>${inr(b.ncb_stake_inr)}</b>). The customer should decide whether claiming
      is worth it — if paid, their NCB drops to 0% at renewal (M-9).`;
  }
  if (rule === "R7") {
    return `Straight-through approval: payout ${inr(d.estimated_payable_inr)} is ≤ ₹25,000 and the
      garage is in network, so the claim fast-tracks (B3/R7).`;
  }
  if (rule === "R8") {
    return `No special rule matched and the claim does not qualify for fast-track
      (payout ${inr(d.estimated_payable_inr)} is above ₹25,000 or the garage is out of network),
      so it goes to manual review (B3/R8).`;
  }
  // Seed claims and anything without an engine breakdown.
  const fallback = {
    DOCS_PENDING: `Parked at DOCS_PENDING — documents are outstanding. (Filed before this
      system was live, so no engine rule breakdown was recorded.)`,
    SENIOR_REVIEW: `Awaiting senior adjuster review. (Filed before this system was live.)`,
    MANUAL_REVIEW: `Awaiting manual review. (Filed before this system was live.)`,
    FAST_TRACK_APPROVED: `Fast-track approved for ${inr(d.approved_amount_inr)}. (Filed before
      this system was live.)`,
    SETTLED: `Settled — ${inr(d.approved_amount_inr)} paid. (Filed before this system was live.)`,
    REJECTED: `Rejected. (Filed before this system was live.)`,
  };
  return esc(fallback[d.status] || `Status ${d.status}; no engine breakdown recorded.`);
}

function nextAction(d) {
  const miss = d.missing_documents || [];
  const rem = d.reminders_sent ?? 0;
  const b = d.breakdown || {};
  const map = {
    DOCS_PENDING: ["REQUEST DOCS",
      `Ask the customer for ${miss.map(esc).join(", ") || "the outstanding documents"}.
       ${rem}/3 reminders sent — after the 3rd reminder and 15 days the SLA job auto-closes the claim (S2).`],
    SENIOR_REVIEW: ["ESCALATE",
      `Route to a senior adjuster${d.claim_type === "theft" ? " — verify the FIR and both keys"
        : fl2txt(d.flags).includes("total loss") ? " — order a total-loss survey"
        : " — validate the high exposure before approving"}.`],
    MANUAL_REVIEW: ["VERIFY & DECIDE",
      `Check the flagged markers (${(d.flags || []).map(esc).join(", ") || "none"}) and either
       approve, request documents, or recommend rejection.`],
    CUSTOMER_CONFIRMATION_PENDING: ["CALL CUSTOMER",
      `Confirm with the customer that a payout of ${inr(d.estimated_payable_inr)} is worth losing
       the no-claim bonus (${inr(b.ncb_stake_inr)} at stake). Record their go/no-go in the notes.`],
    FAST_TRACK_APPROVED: ["NO ACTION",
      `Straight-through approved for ${inr(d.approved_amount_inr ?? d.estimated_payable_inr)};
       cashless applies at the network garage. Monitor only.`],
    APPROVED: ["MONITOR",
      `Approved for ${inr(d.approved_amount_inr)} — track disbursement.`],
    SETTLED: ["CLOSED", `Payment of ${inr(d.approved_amount_inr)} recorded. Nothing pending.`],
    REJECT_RECOMMENDED: ["CONFIRM REJECTION",
      `A human must confirm or overturn this rejection before the customer is told (B4) —
       no automatic message has been sent.`],
    AUTO_CLOSED: ["REOPEN IF NEEDED",
      `Auto-closed after repeated reminders. The customer may refile with complete documents.`],
  };
  const [step, text] = map[d.status] || ["REVIEW", `Status ${esc(d.status)} — decide the next step.`];
  return `<span class="step">${esc(step)}</span><span>${text}</span>`;
}

function fl2txt(flags) {
  return (flags || []).join(" ").toLowerCase();
}

function financialLines(d) {
  const b = d.breakdown || {};
  const gross = grossEstimate(d);
  const net = d.estimated_payable_inr ?? d.approved_amount_inr;
  const idv = b.idv_inr ?? (d.policy || {}).idv_inr;
  const afterDep = b.lines ? b.lines.reduce((s, l) => s + (l.after_dep_inr || 0), 0) : null;
  const depTotal = afterDep != null ? gross - afterDep : null;
  const rows = [];
  rows.push(["Claimed (gross estimate)", inr(gross)]);
  if (b.theft_flat_payout) {
    rows.push(["Theft settlement basis", `IDV ${inr(idv)} − ₹1,000 deductible (M-2)`]);
  } else {
    rows.push(["Depreciation applied", depTotal != null
      ? `− ${inr(depTotal)}${b.zero_dep_waived ? " (zero-dep add-on: none)" : ""}` : "line-level data n/a"]);
    rows.push(["Compulsory deductible", "− ₹1,000 (M-3)"]);
  }
  if (b.raw_payout_inr != null && b.raw_payout_inr !== net) {
    rows.push(["Before clamp / final", `${inr(b.raw_payout_inr)} → ${inr(net)}`]);
  }
  if (idv != null) {
    rows.push(["IDV cap status", `${inr(idv)}${b.clamped_to_idv ? " — <b>clamped to IDV</b>" : " — within cap"}`]);
  }
  if (b.zero_dep_addon) {
    rows.push(["Zero-dep usage", `${b.approved_zero_dep_claims}/2 approved claims used${b.zero_dep_waived ? " — add-on active" : " — exhausted, depreciation applies"}`]);
  }
  if (b.ncb_stake_inr > 0) {
    rows.push(["NCB at stake if paid", inr(b.ncb_stake_inr)]);
  }
  rows.push(["Net estimated payout", inr(net)]);
  return rows.map(([k, v], i) =>
    `<div class="money-line ${i === rows.length - 1 ? "total" : ""}">
       <span class="lbl">${k}</span><span>${v}</span></div>`).join("");
}

function briefBlock(d) {
  const r = d.risk || {};
  const miss = d.missing_documents || [];
  const topFactors = (r.factors || []).map((f) => `
    <div class="fact">
      <span class="lbl">${esc(f.axis)}: <span class="muted">${esc(f.detail)}</span></span>
      <span class="pts ${f.points ? "" : "low"}">${f.points}/${f.max}</span>
    </div>`).join("");
  const blockers = [
    miss.length ? `<span class="chip bad">missing: ${miss.map(esc).join(", ")}</span>` : "",
    (d.flags || []).map((f) => `<span class="chip">${esc(f)}</span>`).join(""),
  ].filter(Boolean).join(" ") || '<span class="muted">nothing blocking straight-through settlement</span>';
  return `
  <div class="brief" id="briefCard">
    <div class="brief-top">
      <h3>Adjuster Triage Brief</h3>
      ${riskPill(r)}
      ${badge(d.status)} ${slaChip(d.sla_state)}
      <span class="small muted">human-in-the-loop assist · read-only</span>
    </div>
    <h4>Decision &amp; trigger</h4>
    <div class="story">${decisionStory(d)}</div>
    <h4>Financial breakdown</h4>
    ${financialLines(d)}
    <h4>Risk &amp; completeness</h4>
    ${topFactors || '<div class="muted small">no risk factors recorded</div>'}
    <div style="margin-top:6px">${blockers}</div>
    <h4>Recommended next action</h4>
    <div class="action">${nextAction(d)}</div>
    <h4>Customer notice draft</h4>
    <textarea id="nDraft" class="draftbox" rows="7"></textarea>
    <div class="draft-actions">
      <button class="small" id="nCopy">Copy draft</button>
      <button class="small ghost" id="nAppend">Append to claim notes</button>
      <span class="small muted" id="nMsg"></span>
    </div>
  </div>`;
}

/* -------------------------------------------------- Ops Intel: notice draft */
function draftNotice(d) {
  const p = d.policy || {};
  const g = d.garage || {};
  const who = p.holder_first_name || "Customer";
  const vehicle = [p.make_model, p.reg_no].filter(Boolean).join(", ") || "your vehicle";
  const head = `Dear ${who},`

  const ref = `This is an update on your ${d.claim_type} claim ${d.claim_id} (policy ${d.policy_no}, ${vehicle}, incident ${d.incident_date}).`;
  const miss = d.missing_documents || [];
  const b = d.breakdown || {};
  const body = [];
  if (d.status === "DOCS_PENDING") {
    body.push(`${ref}`);
    body.push(`To assess your claim, we still need the following document(s): ${miss.join(", ") || "—"}.`);
    body.push(`Please share these with our claims team at the earliest so we can proceed with your claim.`);
  } else if (d.status === "FAST_TRACK_APPROVED") {
    body.push(`${ref}`);
    body.push(`Good news — your claim has been approved for ${inr(d.approved_amount_inr ?? d.estimated_payable_inr)}.`);
    body.push(g?.network ? `As ${g.name} is a network garage, the repair can be settled cashless.`
                         : `The amount will be reimbursed after the repair invoice is shared.`);
  } else if (d.status === "CUSTOMER_CONFIRMATION_PENDING") {
    body.push(`${ref}`);
    body.push(`Based on the estimate, the claim would pay about ${inr(d.estimated_payable_inr)}.`);
    body.push(`Please note: if this claim is paid, your no-claim bonus (currently worth about ${inr(b.ncb_stake_inr)} at renewal) drops to 0%.`);
    body.push(`Kindly confirm whether you would like to proceed with this claim, or withdraw it to preserve your no-claim bonus.`);
  } else if (d.status === "SENIOR_REVIEW") {
    body.push(`${ref}`);
    body.push(`Your claim is with our senior claims team for detailed review${d.claim_type === "theft" ? " (we will contact you about the FIR and vehicle keys)" : ""}.`);
    body.push(`We will keep you posted on the next steps.`);
  } else if (d.status === "MANUAL_REVIEW") {
    body.push(`${ref}`);
    body.push(`Your claim is under review. We may reach out if any additional information is needed.`);
  } else if (d.status === "REJECT_RECOMMENDED") {
    body.push(`${ref}`);
    body.push(`We are unable to proceed with this claim at this stage because ${(b.exclusions || []).join(", ") || "the incident falls outside the policy cover"}${(d.flags || []).includes("POLICY_INACTIVE") ? " (the policy was not active on the incident date)" : ""}.`);
    body.push(`If you believe this decision is incorrect, please contact our claims team.`);
  } else if (d.status === "AUTO_CLOSED") {
    body.push(`${ref}`);
    body.push(`As the pending documents were not received despite reminders, the claim has been closed.`);
    body.push(`If you still wish to claim, please contact us and share the pending documents.`);
  } else {
    body.push(`${ref}`);
    body.push(`Current status: ${d.status}.`);
  }
  body.push(`— SureDrive Claims Team`);
  return [head, "", ...body].join("\n");
}

async function copyDraft() {
  const text = $("nDraft").value;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    $("nDraft").focus();
    $("nDraft").select();
    try { ok = document.execCommand("copy"); } catch { ok = false; }
  }
  $("nMsg").textContent = ok ? "Copied to clipboard ✓ (nothing is sent automatically)"
                             : "Select the text and press Ctrl+C";
}

async function appendDraft(cid) {
  $("nMsg").textContent = "";
  try {
    const body = { note: "DRAFT CUSTOMER NOTICE (reviewed by ops, not auto-sent):\n" + $("nDraft").value };
    if ($("slaNow").value) body.now = $("slaNow").value.length === 16 ? $("slaNow").value + ":00" : $("slaNow").value;
    const detail = await api(`/api/claims/${encodeURIComponent(cid)}/status`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    renderDetail(detail);
    await loadQueue();
    $("nMsg").textContent = "Draft appended to claim notes ✓";
  } catch (err) {
    $("nMsg").textContent = err.message;
  }
}

function renderDetail(detail) {
  $("dTitle").textContent = `— ${detail.claim_id}`;
  const p = detail.policy || {};
  const g = detail.garage || {};
  const d = detail.declarations || {};
  $("detailBody").innerHTML = `
    ${briefBlock(detail)}
    <div class="grid2">
      <div>
        <section class="block"><h2 style="font-size:13px">Summary</h2>
          <div class="kv">
            <div class="k">Status</div><div>${badge(detail.status)} ${slaChip(detail.sla_state)}</div>
            <div class="k">Flags</div><div>${chips(detail.flags)}</div>
            <div class="k">Payout</div><div><b>${inr(detail.estimated_payable_inr)}</b>
              ${detail.approved_amount_inr != null ? `(approved ${inr(detail.approved_amount_inr)})` : ""}</div>
            <div class="k">Policy</div><div>${esc(p.policy_no || detail.policy_no)} — ${esc(p.holder_first_name || "")}</div>
            <div class="k">Vehicle</div><div>${esc(p.make_model || "")} · ${esc(p.reg_no || "")}</div>
            <div class="k">Policy window</div><div>${esc(p.start_date || "?")} → ${esc(p.end_date || "?")}</div>
            <div class="k">Incident / report</div><div>${esc(detail.incident_date)} / ${esc(detail.reported_at)}</div>
            <div class="k">Garage</div><div>${esc(g.name || detail.garage_id || "")}
              (${esc(g.city || "")}, ${g.network ? "network" : "non-network"})</div>
            <div class="k">Declarations</div><div>licence ${d.driver_had_valid_licence ? "valid" : "<b>invalid/unknown</b>"} ·
              alcohol ${d.alcohol_involved ? "<b>yes</b>" : "no"} ·
              commercial ${d.commercial_use ? "<b>yes</b>" : "no"} ·
              cause ${esc(d.cause || "—")}</div>
            <div class="k">Description</div><div>${esc(detail.description || "")}</div>
            <div class="k">Reminders</div><div>${detail.reminders_sent ?? 0} sent ·
              last ${esc(detail.last_reminder_at || "—")}</div>
          </div>
        </section>
        <section class="block"><h2 style="font-size:13px">Documents</h2>${docsBlock(detail)}</section>
        <section class="block"><h2 style="font-size:13px">Decision breakdown</h2>${breakdownBlock(detail)}</section>
      </div>
      <div>
        <section class="block"><h2 style="font-size:13px">Update status / note</h2>
          <div class="row">
            <div><label>Status</label><select id="uStatus">
              <option value="">(keep)</option>
              ${STATUSES.map((s) => `<option ${s === detail.status ? "selected" : ""}>${s}</option>`).join("")}
            </select></div>
            <div><label>Approved amount (optional)</label><input id="uAmount" type="number" min="0"
              value="${detail.approved_amount_inr ?? ""}"></div>
          </div>
          <label>Note</label><textarea id="uNote" rows="2" placeholder="Ops note for the audit trail"></textarea>
          <div style="margin-top:8px"><button id="uSave">Save update</button>
            <span class="small muted" id="uMsg" style="margin-left:8px"></span></div>
        </section>
        <section class="block"><h2 style="font-size:13px">Audit trail</h2>${auditBlock(detail.audit)}</section>
        <section class="block"><h2 style="font-size:13px">Outbox (notifications)</h2>${outboxBlock(detail.outbox)}</section>
      </div>
    </div>`;
  $("uSave").onclick = () => saveUpdate(detail.claim_id);
  $("nDraft").value = draftNotice(detail);
  $("nCopy").onclick = copyDraft;
  $("nAppend").onclick = () => appendDraft(detail.claim_id);
  $("detailCard").classList.remove("hidden");
}

async function openDetail(cid) {
  SELECTED = cid;
  await loadQueue();
  try {
    const detail = await api(`/api/claims/${encodeURIComponent(cid)}` +
      ($("slaNow").value ? `?now=${encodeURIComponent($("slaNow").value)}` : ""));
    renderDetail(detail);
  } catch (err) {
    $("dTitle").textContent = "";
    $("detailBody").innerHTML = `<div class="callout bad">${esc(err.message)}</div>`;
    $("detailCard").classList.remove("hidden");
  }
}

async function saveUpdate(cid) {
  $("uMsg").textContent = "";
  const body = {};
  const status = $("uStatus").value;
  const note = $("uNote").value.trim();
  const amount = $("uAmount").value;
  if (status) body.status = status;
  if (note) body.note = note;
  if (amount !== "") body.approved_amount_inr = parseInt(amount, 10);
  if ($("slaNow").value) body.now = $("slaNow").value.length === 16 ? $("slaNow").value + ":00" : $("slaNow").value;
  if (!Object.keys(body).length) { $("uMsg").textContent = "Nothing to update."; return; }
  try {
    const detail = await api(`/api/claims/${encodeURIComponent(cid)}/status`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    renderDetail(detail);
    await loadQueue();
  } catch (err) {
    $("uMsg").textContent = err.message;
  }
}

/* ---------------------------------------------------------------- actions */
async function runSla() {
  const now = $("slaNow").value ? ($("slaNow").value.length === 16 ? $("slaNow").value + ":00" : $("slaNow").value)
                                : new Date().toISOString().slice(0, 19);
  try {
    const data = await api("/api/admin/run-sla", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ now }),
    });
    const rows = (data.actions || []).map((a) =>
      `<tr><td>${esc(a.claim_id)}</td><td><span class="chip ${a.action === "SLA_BREACH" ? "bad" : "neutral"}">${esc(a.action)}</span></td></tr>`).join("");
    $("slaResult").innerHTML = `<div class="callout info" style="margin-top:10px">
      <b>${(data.actions || []).length} action(s) as of ${esc(now)}</b>
      ${rows ? `<table>${rows}</table>` : " — nothing due."}</div>`;
    $("slaResult").classList.remove("hidden");
    await loadQueue();
    if (SELECTED) await openDetail(SELECTED);
  } catch (err) {
    $("slaResult").innerHTML = `<div class="callout bad" style="margin-top:10px">${esc(err.message)}</div>`;
    $("slaResult").classList.remove("hidden");
  }
}

async function resetDb() {
  if (!confirm("Reset the database to seed data? Post-seed claims, audit trail and outbox are cleared.")) return;
  await api("/api/admin/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  SELECTED = null;
  $("detailCard").classList.add("hidden");
  $("slaResult").classList.add("hidden");
  await loadQueue();
}

/* ---------------------------------------------------------------- wiring */
function localDefaultNow() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  $("slaNow").value = d.toISOString().slice(0, 19);
}

async function boot() {
  for (const s of STATUSES) $("fStatus").insertAdjacentHTML("beforeend", `<option>${s}</option>`);
  for (const f of FLAGS) $("fFlag").insertAdjacentHTML("beforeend", `<option>${f}</option>`);
  localDefaultNow();
  for (const id of ["fQ", "fStatus", "fFlag", "fOrder", "slaNow"]) {
    $(id).addEventListener("change", loadQueue);
  }
  $("fSort").addEventListener("change", () => {
    if ($("fSort").value === "risk") $("fOrder").value = "desc"; // highest risk first
    loadQueue();
  });
  $("fQ").addEventListener("keydown", (e) => { if (e.key === "Enter") loadQueue(); });
  $("refresh").onclick = loadQueue;
  $("runSla").onclick = runSla;
  $("resetDb").onclick = resetDb;
  $("presetNow").onclick = () => {
    $("slaNow").value = "2026-12-12T18:00:00";
    loadQueue();
  };
  await loadQueue();
}

boot().catch((err) => console.error(err));
