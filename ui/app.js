/* SureDrive · Customer UI */
"use strict";

const DOCS = ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS", "FIR", "BOTH_KEYS"];
const DOC_LABELS = {
  RC: "Registration certificate (RC)",
  DRIVING_LICENCE: "Driving licence",
  REPAIR_ESTIMATE: "Repair estimate",
  PHOTOS: "Photos of damage",
  FIR: "FIR copy (police)",
  BOTH_KEYS: "Both keys",
};
const REQUIRED = {
  accident: ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
  theft: ["RC", "DRIVING_LICENCE", "FIR", "BOTH_KEYS"],
  flood: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
  glass: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
};
const PARTS = ["metal", "plastic", "rubber", "fibreglass", "glass", "paint", "labour", "total"];

const $ = (id) => document.getElementById(id);
const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let META = { policies: [], garages: [] };

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

function badge(status) {
  return `<span class="badge st-${esc(status)}">${esc(status)}</span>`;
}
function chips(flags) {
  return (flags || []).map((f) => `<span class="chip">${esc(f)}</span>`).join("") ||
    '<span class="muted small">no flags</span>';
}

/* ---------------------------------------------------------------- forms */
function policyById(no) { return META.policies.find((p) => p.policy_no === no); }
function garageById(id) { return META.garages.find((g) => g.garage_id === id); }

function renderPolicySummary() {
  const p = policyById($("policy").value);
  if (!p) { $("policySummary").textContent = ""; return; }
  const stake = Math.round(p.ncb_percent / 100 * p.base_od_premium_inr);
  $("policySummary").innerHTML =
    `${esc(p.make_model)} · ${esc(p.reg_no)} · ${esc(p.city)}<br>` +
    `IDV ${inr(p.idv_inr)} · valid ${esc(p.start_date)} → ${esc(p.end_date)}<br>` +
    `Zero-dep: <b>${p.zero_dep_addon ? "yes" : "no"}</b> · NCB ${p.ncb_percent}% ` +
    `(₹${stake.toLocaleString("en-IN")} at stake if a claim is paid)`;
  renderDocs();
}

function renderDocs() {
  const req = new Set(REQUIRED[$("type").value] || []);
  $("docs").innerHTML = DOCS.map((d) => `
    <label class="doc-item ${req.has(d) ? "required" : ""}">
      <input type="checkbox" class="doc" value="${d}" ${d === "RC" || d === "PHOTOS" ? "" : ""}>
      ${DOC_LABELS[d]}${req.has(d) ? " *" : ""}
    </label>`).join("");
}

function estRow(item = "", part = "plastic", amount = "") {
  const div = document.createElement("div");
  div.className = "est-row";
  div.innerHTML = `
    <input class="e-item" placeholder="Item (e.g. Front bumper)" value="${esc(item)}">
    <select class="e-part" title="Part type">${PARTS.map((p) =>
      `<option ${p === part ? "selected" : ""}>${p}</option>`).join("")}</select>
    <input class="e-amt" type="number" min="0" step="1" placeholder="₹ amount"
      title="Amount in rupees" value="${amount}">
    <button class="ghost small e-del" title="remove">✕</button>`;
  div.querySelector(".e-del").onclick = () => { div.remove(); updateGross(); };
  div.querySelector(".e-amt").oninput = updateGross;
  return div;
}

function estimateLines() {
  return [...document.querySelectorAll(".est-row")].map((row) => ({
    item: row.querySelector(".e-item").value.trim(),
    part_type: row.querySelector(".e-part").value,
    amount_inr: parseInt(row.querySelector(".e-amt").value || "0", 10) || 0,
  })).filter((l) => l.item || l.amount_inr > 0);
}

function updateGross() {
  const gross = estimateLines().reduce((s, l) => s + l.amount_inr, 0);
  $("gross").textContent = inr(gross);
}

function filePayload() {
  return {
    claim_id: "CU-" + Date.now().toString().slice(-8),
    policy_no: $("policy").value,
    claim_type: $("type").value,
    incident_date: $("incident").value,
    reported_at: $("reported").value.length === 16 ? $("reported").value + ":00" : $("reported").value,
    garage_id: $("garage").value,
    description: $("desc").value.trim(),
    declarations: {
      driver_had_valid_licence: $("lic").checked,
      alcohol_involved: $("alc").checked,
      commercial_use: $("comm").checked,
      cause: $("cause").value,
    },
    documents_submitted: [...document.querySelectorAll(".doc:checked")].map((d) => d.value),
    estimate: estimateLines(),
  };
}

/* ---------------------------------------------------------------- result */
function ncbAdvisory(detail) {
  const stake = detail?.breakdown?.ncb_stake_inr;
  if (!stake) return "";
  return `<div class="callout warn"><b>NCB advisory:</b> if this claim is paid, your
    no-claim bonus drops to 0% at renewal — about <b>${inr(stake)}</b> at stake versus a
    payout of <b>${inr(detail.estimated_payable_inr)}</b>. Decide whether claiming is worth it.</div>`;
}

function renderResult(detail) {
  const b = detail.breakdown || {};
  const lines = (b.lines || []).map((l) => `
    <tr><td>${esc(l.item)}</td><td>${esc(l.part_type)}</td>
    <td class="num">${inr(l.amount_inr)}</td>
    <td class="num">${Math.round(l.dep_rate * 100)}%</td>
    <td class="num">${inr(l.after_dep_inr)}</td></tr>`).join("");
  const rule = b.matched_rule ? `Rule <b>${esc(b.matched_rule)}</b> matched` : "";
  const extras = [];
  if (b.zero_dep_addon) {
    extras.push(b.zero_dep_waived
      ? `Zero-dep add-on applied (no depreciation) — approved claims used this year: ${b.approved_zero_dep_claims}/2.`
      : `Zero-dep already used ${b.approved_zero_dep_claims}/2 times this policy year — normal depreciation applies.`);
  }
  if (b.car_age_months !== null && b.car_age_months !== undefined && !b.theft_flat_payout) {
    extras.push(`Car age at incident: ${b.car_age_months} full months (drives metal depreciation).`);
  }
  if (b.theft_flat_payout) extras.push("Theft: payout is the IDV minus the ₹1,000 deductible.");

  $("resultBody").innerHTML = `
    ${badge(detail.status)}
    <div class="muted small" style="margin-top:6px">${rule}</div>
    <div class="payout">${inr(detail.estimated_payable_inr)}</div>
    <div class="muted small">estimated payable after depreciation &amp; deductible</div>
    <div style="margin:10px 0">${chips(detail.flags)}</div>
    ${detail.missing_documents?.length
      ? `<div class="callout bad"><b>Missing documents:</b> ${detail.missing_documents.map(esc).join(", ")}</div>`
      : '<div class="callout info">All required documents submitted.</div>'}
    ${detail.status === "CUSTOMER_CONFIRMATION_PENDING" ? ncbAdvisory(detail) : ""}
    ${extras.length ? `<div class="small muted">${extras.map(esc).join("<br>")}</div>` : ""}
    ${lines ? `<table><thead><tr><th>Item</th><th>Part</th><th class="num">Amount</th>
        <th class="num">Dep.</th><th class="num">After dep.</th></tr></thead>
        <tbody>${lines}</tbody></table>` : ""}
    <div class="small muted" style="margin-top:6px">Claim reference:
      <b>${esc(detail.claim_id)}</b> · notifications:
      ${(detail.notifications || []).map((n) => `<span class="notif">${esc(n)}</span>`).join("")}
    </div>`;
  $("resultCard").classList.remove("hidden");
}

function renderTrack(detail) {
  const audit = detail.audit || [];
  const outbox = detail.outbox || [];
  const tl = audit.map((a) => `
    <li><div class="t-what">${esc(a.event)}</div>
        <div class="t-when">${esc(a.at || "")}</div>
        ${a.detail ? `<div class="small muted">${esc(JSON.stringify(a.detail))}</div>` : ""}</li>`).join("");
  const msgs = outbox.map((m) => `
    <li><div class="t-what">${esc(m.template)} <span class="muted">→ ${esc(m.to_role)}</span></div>
        <div class="t-when">${esc(m.created_at || "")}</div></li>`).join("");
  $("trackBody").innerHTML = `
    <div class="kv">
      <div class="k">Status</div><div>${badge(detail.status)}</div>
      <div class="k">Policy</div><div>${esc(detail.policy_no)}</div>
      <div class="k">Incident</div><div>${esc(detail.incident_date)}</div>
      <div class="k">Garage</div><div>${esc(detail.garage?.name || detail.garage_id || "")}
        ${detail.garage ? (detail.garage.network ? '(network — cashless)' : "(reimbursement)") : ""}</div>
    </div>
    <section class="block"><h2 style="font-size:13px">Timeline</h2>
      <ul class="timeline">${tl || '<li class="muted">No events yet.</li>'}</ul></section>
    <section class="block"><h2 style="font-size:13px">Messages sent to you</h2>
      <ul class="timeline">${msgs || '<li class="muted">No messages yet.</li>'}</ul></section>`;
  $("trackCard").classList.remove("hidden");
}

/* ---------------------------------------------------------------- wiring */
async function submit() {
  $("submitMsg").textContent = "";
  const payload = filePayload();
  if (!payload.policy_no) { $("submitMsg").textContent = "Pick a policy."; return; }
  if (!payload.incident_date) { $("submitMsg").textContent = "Pick an incident date."; return; }
  try {
    $("submit").disabled = true;
    const resp = await api("/api/claims", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const detail = await api(`/api/claims/${encodeURIComponent(resp.claim_id)}`);
    $("hintCard").classList.add("hidden");
    renderResult(detail);
    renderTrack(detail);
  } catch (err) {
    $("submitMsg").textContent = err.message;
  } finally {
    $("submit").disabled = false;
  }
}

async function boot() {
  META = await api("/api/meta");
  $("policy").innerHTML = META.policies.map((p) =>
    `<option value="${esc(p.policy_no)}">${esc(p.policy_no)} — ${esc(p.holder_first_name)} (${esc(p.make_model)})</option>`).join("");
  $("garage").innerHTML = META.garages.map((g) =>
    `<option value="${esc(g.garage_id)}">${esc(g.garage_id)} — ${esc(g.name)} (${esc(g.city)})${g.network ? " ★network" : ""}</option>`).join("");
  $("policy").onchange = renderPolicySummary;
  $("type").onchange = renderDocs;
  $("addLine").onclick = () => { $("estRows").appendChild(estRow()); };
  $("submit").onclick = submit;
  renderPolicySummary();
  $("estRows").appendChild(estRow("Rear bumper", "plastic", 7000));
  $("estRows").appendChild(estRow("Paint", "paint", 3000));
  $("estRows").appendChild(estRow("Labour", "labour", 2000));
  updateGross();
}

boot().catch((err) => {
  $("submitMsg").textContent = "Cannot reach the API — is the server running?";
  console.error(err);
});
