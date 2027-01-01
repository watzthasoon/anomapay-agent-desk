// Audit bundle export: a hash-chained, tamper-evident record of receipts +
// audit log that an auditor can verify offline. Two modes:
//  - owner bundle: full disclosure fields + salts (verify every commitment)
//  - public bundle: commitments only (amount/recipient/purpose/salt hidden),
//    chain still proves nothing was inserted, removed or reordered.
// Each entry links to the previous entry's hash; the bundle head commits to
// the whole history. Editing any field breaks the chain at that entry.
import { verifyDisclosure, type Receipt } from "./receipt";
import type { AuditEntry } from "./desk";
import type { PaymentIntent } from "./policy";

export interface BundleReceiptInput { intent: PaymentIntent; receipt: Receipt; salt: string }
export interface BundleEntry {
  index: number;
  kind: "receipt" | "audit";
  at: number;
  data: Record<string, unknown>;
  prevHash: string;
  hash: string;
}
export interface AuditBundle {
  format: "agent-spend-desk/audit-bundle";
  version: 1;
  mode: "owner" | "public";
  exportedAt: number;
  settlement: "pending_backend_credentials";
  entries: BundleEntry[];
  headHash: string;
}
export interface BundleVerification {
  ok: boolean;
  entriesChecked: number;
  receiptsVerified: number;
  firstBrokenIndex: number | null;
  problems: string[];
}

const GENESIS = "agent-desk/genesis/v1";
const enc = new TextEncoder();
async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
/** Deterministic JSON: sorted keys at every level. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}
async function entryHash(prevHash: string, kind: string, at: number, data: Record<string, unknown>): Promise<string> {
  return sha256Hex(`agent-desk/bundle/v1|${prevHash}|${kind}|${at}|${canonical(data)}`);
}

export async function buildBundle(
  receipts: BundleReceiptInput[],
  audit: AuditEntry[],
  mode: "owner" | "public",
  exportedAt = Date.now(),
): Promise<AuditBundle> {
  const raw: { kind: "receipt" | "audit"; at: number; data: Record<string, unknown> }[] = [];
  for (const r of receipts) {
    raw.push({
      kind: "receipt", at: r.receipt.createdAt,
      data: mode === "owner"
        ? { intentId: r.intent.id, agentId: r.intent.agentId, amountUsdCents: r.intent.amountUsdCents,
            token: r.intent.token, payAddress: r.intent.payAddress, purpose: r.intent.purpose,
            commitment: r.receipt.commitment, salt: r.salt, settlement: r.receipt.settlement }
        : { commitment: r.receipt.commitment, settlement: r.receipt.settlement,
            amount: "hidden", recipient: "hidden", purpose: "hidden" },
    });
  }
  for (const a of audit) {
    raw.push({ kind: "audit", at: a.at, data: mode === "owner"
      ? { actor: a.actor, action: a.action, intentId: a.intentId ?? null, detail: a.detail }
      : { action: a.action } });
  }
  raw.sort((x, y) => x.at - y.at);
  const entries: BundleEntry[] = [];
  let prevHash = await sha256Hex(GENESIS);
  for (let i = 0; i < raw.length; i++) {
    const hash = await entryHash(prevHash, raw[i].kind, raw[i].at, raw[i].data);
    entries.push({ index: i, kind: raw[i].kind, at: raw[i].at, data: raw[i].data, prevHash, hash });
    prevHash = hash;
  }
  return { format: "agent-spend-desk/audit-bundle", version: 1, mode, exportedAt,
    settlement: "pending_backend_credentials", entries, headHash: prevHash };
}

export async function verifyBundle(bundle: AuditBundle): Promise<BundleVerification> {
  const problems: string[] = [];
  let firstBroken: number | null = null;
  let receiptsVerified = 0;
  if (bundle.format !== "agent-spend-desk/audit-bundle" || bundle.version !== 1) {
    return { ok: false, entriesChecked: 0, receiptsVerified: 0, firstBrokenIndex: null,
      problems: ["unrecognised bundle format/version"] };
  }
  let prevHash = await sha256Hex(GENESIS);
  for (let i = 0; i < bundle.entries.length; i++) {
    const e = bundle.entries[i];
    const expect = await entryHash(prevHash, e.kind, e.at, e.data);
    if (e.index !== i || e.prevHash !== prevHash || e.hash !== expect) {
      problems.push(`entry ${i}: hash chain broken (edited, removed or reordered)`);
      if (firstBroken === null) firstBroken = i;
      break;
    }
    if (e.kind === "receipt" && bundle.mode === "owner") {
      const d = e.data as Record<string, unknown>;
      const ok = await verifyDisclosure(
        { intentId: String(d.intentId), amountUsdCents: Number(d.amountUsdCents),
          token: String(d.token), payAddress: String(d.payAddress) },
        String(d.salt), String(d.commitment));
      if (!ok) {
        problems.push(`entry ${i}: receipt disclosure does not re-derive its commitment`);
        if (firstBroken === null) firstBroken = i;
        break;
      }
      receiptsVerified++;
    }
    prevHash = e.hash;
  }
  if (firstBroken === null && bundle.headHash !== prevHash) {
    problems.push("head hash does not match entry chain (truncated or extended bundle)");
    firstBroken = bundle.entries.length;
  }
  return { ok: problems.length === 0, entriesChecked: bundle.entries.length,
    receiptsVerified, firstBrokenIndex: firstBroken, problems };
}

/** Printable HTML summary (browser Print -> Save as PDF). No external assets. */
export function bundleToPrintableHtml(bundle: AuditBundle, verification?: BundleVerification): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  const rows = bundle.entries.map(e => {
    const d = e.data;
    const detail = e.kind === "receipt"
      ? bundle.mode === "owner"
        ? `$${(Number(d.amountUsdCents) / 100).toFixed(2)} ${esc(String(d.token))} · agent ${esc(String(d.agentId))} · ${esc(String(d.purpose))}`
        : "commitment only (amount/recipient hidden)"
      : esc(String(d.detail ?? d.action));
    return `<tr><td>${e.index}</td><td>${new Date(e.at).toLocaleString()}</td><td>${e.kind}</td>` +
      `<td>${detail}</td><td><code>${e.hash.slice(0, 16)}…</code></td></tr>`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Agent Spend Desk — audit bundle (${bundle.mode})</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#111}table{border-collapse:collapse;width:100%}
td,th{border:1px solid #ccc;padding:.4rem;text-align:left;font-size:.9rem}code{font-size:.8rem}</style></head><body>
<h1>Agent Spend Desk — audit bundle</h1>
<p>Mode: <b>${bundle.mode}</b> · Exported: ${new Date(bundle.exportedAt).toLocaleString()} ·
Settlement: <b>${bundle.settlement}</b> (no shielded transfer claimed)</p>
<p>Entries: ${bundle.entries.length} · Head hash: <code>${bundle.headHash}</code></p>
${verification ? `<p>Verification: <b>${verification.ok ? "✓ chain intact" : "✗ FAILED"}</b> — ` +
  `${verification.entriesChecked} entries checked, ${verification.receiptsVerified} receipt disclosures re-derived.` +
  `${verification.problems.length ? " Problems: " + esc(verification.problems.join("; ")) : ""}</p>` : ""}
<table><tr><th>#</th><th>Time</th><th>Kind</th><th>Detail</th><th>Entry hash</th></tr>${rows}</table>
<p>Verify offline: recompute SHA-256 chain agent-desk/bundle/v1|prevHash|kind|at|canonical(data) from the genesis hash; owner receipts also re-derive their commitments from fields + salt.</p>
</body></html>`;
}
