import { describe, it, expect } from "vitest";
import { PolicyEngine, type PaymentIntent, type PolicyConfig } from "./policy";
import { createReceipt, verifyDisclosure } from "./receipt";

const cfg: PolicyConfig = { perTxCapCents: 5000, dailyCapCents: 20000, approvalThresholdCents: 1000,
  allowlist: [], denylist: ["BADADDR"], allowedTokens: ["USDT"], maxIntentsPerHour: 20 };
const valid = (a: string) => a.length >= 10 && a !== "invalid";
let n = 0;
const intent = (over: Partial<PaymentIntent> = {}): PaymentIntent => ({
  id: `i${++n}`, agentId: "agent-1", payAddress: "GoodPayAddress123", amountUsdCents: 500,
  token: "USDT", purpose: "api credits", nonce: `nonce-${n}`, createdAt: Date.now(), ...over });

describe("policy engine", () => {
  it("approves within policy", () => {
    expect(new PolicyEngine(cfg, valid).evaluate(intent()).decision).toBe("approved");
  });
  it("blocks over per-tx cap and denylisted recipient", () => {
    const e = new PolicyEngine(cfg, valid);
    expect(e.evaluate(intent({ amountUsdCents: 5001 })).reasons).toContain("per_tx_cap_exceeded");
    expect(e.evaluate(intent({ payAddress: "BADADDR" })).decision).toBe("blocked");
  });
  it("needs human approval above threshold", () => {
    expect(new PolicyEngine(cfg, valid).evaluate(intent({ amountUsdCents: 2000 })).decision).toBe("needs_approval");
  });
  it("blocks replay of intent id and nonce (double-spend guard)", () => {
    const e = new PolicyEngine(cfg, valid); const i = intent();
    e.evaluate(i);
    expect(e.evaluate({ ...i }).reasons).toContain("duplicate_intent_id_replay");
    expect(e.evaluate(intent({ nonce: i.nonce })).reasons).toContain("nonce_replay");
  });
  it("blocks when daily cap would be exceeded", () => {
    const e = new PolicyEngine({ ...cfg, approvalThresholdCents: 999999 }, valid);
    for (let k = 0; k < 4; k++) e.evaluate(intent({ amountUsdCents: 5000 }));
    expect(e.evaluate(intent({ amountUsdCents: 100 })).reasons).toContain("daily_cap_exceeded");
  });
});
describe("selective disclosure receipt", () => {
  it("verifies true disclosure, rejects tampered amount", async () => {
    const f = { intentId: "i1", amountUsdCents: 500, token: "USDT", payAddress: "GoodPayAddress123" };
    const { receipt, salt } = await createReceipt(f);
    expect(receipt.settlement).toBe("pending_backend_credentials");
    expect(await verifyDisclosure(f, salt, receipt.commitment)).toBe(true);
    expect(await verifyDisclosure({ ...f, amountUsdCents: 501 }, salt, receipt.commitment)).toBe(false);
  });
});
