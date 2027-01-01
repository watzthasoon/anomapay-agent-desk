import { initAnoma, newAgentIdentity, isValidPayAddress } from "./anoma";
import { PolicyEngine, DEFAULT_POLICY, sanitizePolicy, type PaymentIntent, type PolicyConfig } from "./policy";
import { Desk } from "./desk";
import { createReceipt, verifyDisclosure, type Receipt } from "./receipt";

const $ = (id: string) => document.getElementById(id)!;
const input = (id: string) => $(id) as HTMLInputElement;
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const short = (a: string) => (a.length > 28 ? `${a.slice(0, 14)}…${a.slice(-10)}` : a);
const time = (ms: number) => new Date(ms).toLocaleTimeString();

// --- Policy persistence (demo only: policy config, never keys/receipts) ---
const POLICY_KEY = "agent-desk-policy-v1";
function loadPolicy(): PolicyConfig {
  try {
    const raw = localStorage.getItem(POLICY_KEY);
    return raw ? sanitizePolicy(JSON.parse(raw)) : { ...DEFAULT_POLICY };
  } catch {
    return { ...DEFAULT_POLICY };
  }
}

const desk = new Desk(new PolicyEngine(loadPolicy(), isValidPayAddress));
let seq = 0;
interface MintedReceipt { intent: PaymentIntent; receipt: Receipt; salt: string }
const receipts: MintedReceipt[] = [];

async function mintReceipt(intent: PaymentIntent) {
  const { receipt, salt } = await createReceipt({
    intentId: intent.id, amountUsdCents: intent.amountUsdCents,
    token: intent.token, payAddress: intent.payAddress,
  });
  receipts.unshift({ intent, receipt, salt });
}

function policySummary() {
  const c = desk.engine.config();
  $("policy-summary").textContent =
    `Policy: ${usd(c.perTxCapCents)}/tx cap · ${usd(c.dailyCapCents)}/day · human approval above ${usd(c.approvalThresholdCents)} · ` +
    `tokens ${c.allowedTokens.join("/") || "none"} · allowlist ${c.allowlist.length || "open"} · denylist ${c.denylist.length} · ` +
    `velocity ${c.maxIntentsPerHour}/h · replay-guarded nonces.`;
}

function renderStats() {
  $("stat-spent").textContent = usd(desk.engine.spentTodayCents(Date.now()));
  $("stat-pending").textContent = String(desk.pendingQueue().length);
  $("stat-receipts").textContent = String(receipts.length);
  $("stat-blocked").textContent = String(desk.engine.history().filter(e => e.decision === "blocked").length);
}

function renderQueue() {
  const pending = desk.pendingQueue();
  $("queue").innerHTML = pending.length
    ? pending.map(q => `
      <div class="item">
        <span class="pill warn">pending</span> <b>${usd(q.intent.amountUsdCents)} ${esc(q.intent.token)}</b>
        <span class="muted">· ${esc(q.intent.id)} · queued ${time(q.queuedAt)} · ${q.reasons.map(esc).join(", ")}</span><br/>
        <small>To <code title="${esc(q.intent.payAddress)}">${esc(short(q.intent.payAddress))}</code> — ${esc(q.intent.purpose)}</small><br/>
        <button class="approve" data-approve="${esc(q.intent.id)}">Approve</button>
        <button class="reject" data-reject="${esc(q.intent.id)}">Reject</button>
      </div>`).join("")
    : `<p class="muted">Queue is empty. Submit an intent above the approval threshold.</p>`;

  const decided = desk.queueHistory().filter(q => q.status !== "pending");
  $("queue-history").innerHTML = decided.length
    ? decided.slice().reverse().map(q => `
      <div class="item"><span class="pill ${q.status === "approved" ? "ok" : "bad"}">${q.status}</span>
      <b>${usd(q.intent.amountUsdCents)} ${esc(q.intent.token)}</b>
      <span class="muted">· ${esc(q.intent.id)} · by ${esc(q.decidedBy ?? "?")} at ${q.decidedAt ? time(q.decidedAt) : "?"}${q.note ? ` · ${esc(q.note)}` : ""}</span></div>`).join("")
    : `<p class="muted">No human decisions yet.</p>`;

  document.querySelectorAll<HTMLButtonElement>("[data-approve]").forEach(b =>
    b.onclick = () => void decide(b.dataset.approve!, true));
  document.querySelectorAll<HTMLButtonElement>("[data-reject]").forEach(b =>
    b.onclick = () => void decide(b.dataset.reject!, false));
}

function renderReceipts() {
  $("receipts").innerHTML = receipts.length
    ? receipts.map((r, i) => `
      <div class="item">
        <span class="pill ok">receipt</span> <b>${usd(r.intent.amountUsdCents)} ${esc(r.intent.token)}</b>
        <span class="muted">· ${esc(r.intent.id)} · settlement ${r.receipt.settlement}</span><br/>
        <small>Commitment <code>${r.receipt.commitment}</code></small><br/>
        <button class="ghost" data-disclose="${i}">Load into auditor verifier</button>
      </div>`).join("")
    : `<p class="muted">No receipts yet. Approve an intent to mint one.</p>`;
  document.querySelectorAll<HTMLButtonElement>("[data-disclose]").forEach(b =>
    b.onclick = () => {
      const r = receipts[Number(b.dataset.disclose)];
      input("aud-commitment").value = r.receipt.commitment;
      input("aud-intent").value = r.intent.id;
      input("aud-amt").value = (r.intent.amountUsdCents / 100).toFixed(2);
      input("aud-token").value = r.intent.token;
      input("aud-salt").value = r.salt;
      input("aud-rcpt").value = r.intent.payAddress;
      $("aud-result").innerHTML = `<span class="muted">Disclosure loaded. Verify it — then tamper and verify again.</span>`;
    });
}

function renderAudit() {
  const rows = desk.auditLog().slice().reverse();
  $("audit").innerHTML = rows.length
    ? `<table><tr><th>Time</th><th>Actor</th><th>Action</th><th>Detail</th></tr>${rows.map(a =>
        `<tr><td>${time(a.at)}</td><td>${esc(a.actor)}</td><td><code>${esc(a.action)}</code></td><td>${esc(a.detail)}</td></tr>`).join("")}</table>`
    : `<p class="muted">Nothing yet.</p>`;
}

function renderAll() {
  policySummary();
  renderStats();
  renderQueue();
  renderReceipts();
  renderAudit();
}

async function decide(intentId: string, approved: boolean) {
  const item = desk.decide(intentId, approved, "operator");
  if (item && approved) await mintReceipt(item.intent);
  renderAll();
}

// --- Identity ---
$("identity").onclick = async () => {
  $("identity-status").textContent = "Initialising AnomaPay WASM…";
  const { payAddress } = await newAgentIdentity();
  $("pay").textContent = payAddress;
  $("identity-status").innerHTML = `<span class="ok">Keyring generated.</span> Address validates: <b>${isValidPayAddress(payAddress)}</b>`;
  if (!input("rcpt").value) input("rcpt").value = payAddress;
};
$("identity-recipient").onclick = async () => {
  const { payAddress } = await newAgentIdentity();
  input("rcpt").value = payAddress;
  $("identity-status").textContent = "Fresh recipient Pay Address loaded into the intent form.";
};

// --- Propose intent ---
async function propose(amountUsd?: number) {
  await initAnoma();
  const cents = Math.round((amountUsd ?? parseFloat(input("amt").value)) * 100);
  const intent: PaymentIntent = {
    id: `intent-${++seq}`, agentId: "agent-1",
    payAddress: input("rcpt").value.trim(), amountUsdCents: cents,
    token: (document.getElementById("token") as HTMLSelectElement).value,
    purpose: input("purpose").value,
    nonce: crypto.randomUUID(), createdAt: Date.now(),
  };
  const r = desk.submit(intent);
  const cls = r.decision === "approved" ? "ok" : r.decision === "needs_approval" ? "warn" : "bad";
  const extra = r.decision === "needs_approval" ? " — waiting in the approval queue below."
    : r.decision === "approved" ? " — receipt minted." : " — no receipt, nonce not burned.";
  $("verdict").innerHTML = `<b class="${cls}">${r.decision}</b> — ${r.reasons.map(esc).join(", ")}${extra}`;
  if (r.decision === "approved") await mintReceipt(intent);
  renderAll();
}
$("propose").onclick = () => void propose();
$("propose-big").onclick = () => void propose(25);

// --- Policy management ---
function fillPolicyForm() {
  const c = desk.engine.config();
  input("pol-pertx").value = (c.perTxCapCents / 100).toFixed(2);
  input("pol-daily").value = (c.dailyCapCents / 100).toFixed(2);
  input("pol-threshold").value = (c.approvalThresholdCents / 100).toFixed(2);
  input("pol-velocity").value = String(c.maxIntentsPerHour);
  input("pol-tokens").value = c.allowedTokens.join(", ");
  ($("pol-allow") as HTMLTextAreaElement).value = c.allowlist.join("\n");
  ($("pol-deny") as HTMLTextAreaElement).value = c.denylist.join("\n");
}
$("pol-save").onclick = () => {
  const lines = (id: string) => ($(id) as HTMLTextAreaElement).value.split("\n").map(s => s.trim()).filter(Boolean);
  const cfg = desk.updatePolicy({
    perTxCapCents: Math.round(parseFloat(input("pol-pertx").value) * 100),
    dailyCapCents: Math.round(parseFloat(input("pol-daily").value) * 100),
    approvalThresholdCents: Math.round(parseFloat(input("pol-threshold").value) * 100),
    maxIntentsPerHour: parseInt(input("pol-velocity").value, 10),
    allowedTokens: input("pol-tokens").value.split(",").map(s => s.trim()).filter(Boolean),
    allowlist: lines("pol-allow"),
    denylist: lines("pol-deny"),
  });
  try { localStorage.setItem(POLICY_KEY, JSON.stringify(cfg)); } catch { /* private mode */ }
  $("pol-status").innerHTML = `<span class="ok">Policy saved</span> (localStorage, this device only) and audit-logged. Applies to new intents.`;
  renderAll();
};
$("pol-reset").onclick = () => {
  desk.updatePolicy({ ...DEFAULT_POLICY });
  try { localStorage.removeItem(POLICY_KEY); } catch { /* private mode */ }
  fillPolicyForm();
  $("pol-status").textContent = "Policy reset to defaults.";
  renderAll();
};

// --- Audit disclosure ---
async function verifyFromForm() {
  const ok = await verifyDisclosure(
    {
      intentId: input("aud-intent").value.trim(),
      amountUsdCents: Math.round(parseFloat(input("aud-amt").value) * 100),
      token: input("aud-token").value.trim().toUpperCase(),
      payAddress: input("aud-rcpt").value.trim(),
    },
    input("aud-salt").value.trim(),
    input("aud-commitment").value.trim(),
  );
  $("aud-result").innerHTML = ok
    ? `<b class="ok">✓ Disclosure verified</b> — fields + salt re-derive the public commitment.`
    : `<b class="bad">✗ Verification failed</b> — disclosed fields do not match the commitment (tampered or wrong salt).`;
}
$("aud-verify").onclick = () => void verifyFromForm();
$("aud-tamper").onclick = () => {
  input("aud-amt").value = (parseFloat(input("aud-amt").value || "0") + 0.01).toFixed(2);
  void verifyFromForm();
};

// --- Red-team lab ---
$("redteam").onclick = async () => {
  await initAnoma();
  const { payAddress } = await newAgentIdentity();
  const { payAddress: denylisted } = await newAgentIdentity();
  // Isolated engine so attacks never pollute the live desk ledger.
  const lab = new Desk(new PolicyEngine(
    { ...desk.engine.config(), denylist: [...desk.engine.config().denylist, denylisted], maxIntentsPerHour: 4 },
    isValidPayAddress));
  const base = { agentId: "attacker", payAddress, token: "USDT", purpose: "attack", createdAt: Date.now() };
  const lines: string[] = [];
  const show = (label: string, r: { decision: string; reasons: string[] }) =>
    lines.push(`${label.padEnd(26)} -> ${r.decision} (${r.reasons.join(", ")})`);
  const good: PaymentIntent = { ...base, id: "rt-1", amountUsdCents: 500, nonce: "rt-nonce" };
  show("legit $5 intent", lab.submit(good));
  show("replay same intent", lab.submit({ ...good }));
  show("replay nonce, new id", lab.submit({ ...base, id: "rt-2", amountUsdCents: 500, nonce: "rt-nonce" }));
  show("over-cap $999", lab.submit({ ...base, id: "rt-3", amountUsdCents: 99900, nonce: "rt-3" }));
  show("denylisted recipient", lab.submit({ ...base, id: "rt-4", payAddress: denylisted, amountUsdCents: 100, nonce: "rt-4" }));
  show("invalid address", lab.submit({ ...base, id: "rt-5", payAddress: "junk", amountUsdCents: 100, nonce: "rt-5" }));
  show("velocity burst", lab.submit({ ...base, id: "rt-6", amountUsdCents: 100, nonce: "rt-6" }));
  $("redout").textContent = lines.join("\n");
};

fillPolicyForm();
renderAll();

// ?demo=1 — scripted walkthrough for judges / video capture. Same code paths
// as manual clicks; nothing is faked, settlement stays pending credentials.
if (new URLSearchParams(location.search).has("demo")) {
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
  void (async () => {
    await wait(400);
    ($("identity") as HTMLButtonElement).click();
    await wait(600);
    ($("identity-recipient") as HTMLButtonElement).click();
    await wait(400);
    await propose(5);            // approved -> receipt
    await wait(400);
    await propose(25);           // queued -> human approval
    await wait(400);
    const pending = desk.pendingQueue()[0];
    if (pending) await decide(pending.intent.id, true);
    await wait(300);
    document.querySelector<HTMLButtonElement>("[data-disclose]")?.click();
    await wait(200);
    await verifyFromForm();      // auditor verification passes
    ($("redteam") as HTMLButtonElement).click();
  })();
}
