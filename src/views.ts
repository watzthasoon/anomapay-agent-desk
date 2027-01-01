// Public-vs-owner views of the spend graph. The public (what an explorer or
// competitor sees) gets commitments only: no amounts, no recipients, no
// purposes, no agent ids. The owner sees the full record, and can selectively
// disclose any single receipt to an auditor (see receipt.ts).
import type { PaymentIntent } from "./policy";
import type { Receipt } from "./receipt";

export interface ReceiptRecord { intent: PaymentIntent; receipt: Receipt }
export interface PublicRow {
  commitment: string;      // truncated, unlinkable without the salt
  settlement: string;
  amount: "hidden";
  recipient: "hidden";
  purpose: "hidden";
}
export interface OwnerRow {
  intentId: string;
  amountUsdCents: number;
  token: string;
  recipient: string;
  purpose: string;
  commitment: string;
  settlement: string;
}

export function publicView(records: ReceiptRecord[]): PublicRow[] {
  return records.map(r => ({
    commitment: `${r.receipt.commitment.slice(0, 10)}…${r.receipt.commitment.slice(-6)}`,
    settlement: r.receipt.settlement,
    amount: "hidden", recipient: "hidden", purpose: "hidden",
  }));
}

export function ownerView(records: ReceiptRecord[]): OwnerRow[] {
  return records.map(r => ({
    intentId: r.intent.id,
    amountUsdCents: r.intent.amountUsdCents,
    token: r.intent.token,
    recipient: r.intent.payAddress,
    purpose: r.intent.purpose,
    commitment: r.receipt.commitment,
    settlement: r.receipt.settlement,
  }));
}

/** True if the public rendering leaks any owner-only field value. */
export function publicViewLeaks(records: ReceiptRecord[]): boolean {
  const rendered = JSON.stringify(publicView(records));
  return records.some(r =>
    rendered.includes(r.intent.payAddress) ||
    rendered.includes(r.intent.purpose) ||
    rendered.includes(String(r.intent.amountUsdCents)) ||
    rendered.includes(r.intent.id));
}
