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
      <td>${chips(c.flags)}</td>
      <td class="num money">${inr(c.estimated_payable_inr)}</td>
      <td>${slaChip(c.sla_state)}<div class="small muted">rem ${c.reminders_sent ?? 0}</div></td>
      <td class="small">${(c.missing_documents || []).map(esc).join(", ") || "—"}</td>
    </tr>`).join("") ||
    '<tr><td colspan="9" class="muted">No claims match the filters.</td></tr>';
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

function renderDetail(detail) {
  $("dTitle").textContent = `— ${detail.claim_id}`;
  const p = detail.policy || {};
  const g = detail.garage || {};
  const d = detail.declarations || {};
  $("detailBody").innerHTML = `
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
  for (const id of ["fQ", "fStatus", "fFlag", "fSort", "fOrder", "slaNow"]) {
    $(id).addEventListener("change", loadQueue);
  }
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
