// Selective-disclosure receipt: public commitment hides amount/recipient;
// the owner can reveal fields + salt to an auditor, who re-derives the hash.
const enc = new TextEncoder();
async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
export interface ReceiptFields { intentId: string; amountUsdCents: number; token: string; payAddress: string; }
export interface Receipt { commitment: string; createdAt: number; settlement: "pending_backend_credentials"; }
export async function createReceipt(f: ReceiptFields): Promise<{ receipt: Receipt; salt: string }> {
  const salt = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("");
  const commitment = await sha256Hex(`agent-desk/v1|${salt}|${f.intentId}|${f.amountUsdCents}|${f.token}|${f.payAddress}`);
  return { receipt: { commitment, createdAt: Date.now(), settlement: "pending_backend_credentials" }, salt };
}
export async function verifyDisclosure(f: ReceiptFields, salt: string, commitment: string): Promise<boolean> {
  return (await sha256Hex(`agent-desk/v1|${salt}|${f.intentId}|${f.amountUsdCents}|${f.token}|${f.payAddress}`)) === commitment;
}
