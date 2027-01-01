import { describe, it, expect } from "vitest";
import { PolicyEngine, sanitizePolicy, DEFAULT_POLICY, type PaymentIntent, type PolicyConfig } from "./policy";
import { Desk } from "./desk";
import { createReceipt, verifyDisclosure } from "./receipt";

const cfg: PolicyConfig = { ...DEFAULT_POLICY, denylist: ["BADADDR"] };
const valid = (a: string) => a.length >= 10 && a !== "invalid";
let n = 0;
const intent = (over: Partial<PaymentIntent> = {}): PaymentIntent => ({
  id: `d${++n}`, agentId: "agent-1", payAddress: "GoodPayAddress123", amountUsdCents: 500,
  token: "USDT", purpose: "api credits", nonce: `dnonce-${n}`, createdAt: Date.now(), ...over });
const desk = (over: Partial<PolicyConfig> = {}) => new Desk(new PolicyEngine({ ...cfg, ...over }, valid));

describe("approval queue flow", () => {
  it("queues above-threshold intent, human approves, audit logs both steps", () => {
    const d = desk();
    const i = intent({ amountUsdCents: 2500 });
    const out = d.submit(i);
    expect(out.decision).toBe("needs_approval");
    expect(out.queued).toBe(true);
    expect(d.pendingQueue()).toHaveLength(1);

    const resolved = d.decide(i.id, true, "moken", "looks legit");
    expect(resolved?.status).toBe("approved");
    expect(resolved?.decidedBy).toBe("moken");
    expect(d.pendingQueue()).toHaveLength(0);
    expect(d.engine.history().find(e => e.intent.id === i.id)?.decision).toBe("approved");
    expect(d.auditLog().map(a => a.action)).toEqual(["intent_queued", "queue_approved"]);
  });

  it("human rejection frees daily-cap reservation but nonce stays burned", () => {
    const d = desk({ dailyCapCents: 3000, approvalThresholdCents: 1000 });
    const big = intent({ amountUsdCents: 2500 });
    d.submit(big);
    // While queued, the reservation counts against the daily cap.
    expect(d.submit(intent({ amountUsdCents: 600 })).reasons).toContain("daily_cap_exceeded");
    d.decide(big.id, false, "moken", "too much");
    // After rejection the cap is free again...
    expect(d.submit(intent({ amountUsdCents: 600 })).decision).toBe("approved");
    // ...but replaying the rejected intent's nonce is still blocked.
    expect(d.submit(intent({ nonce: big.nonce, amountUsdCents: 100 })).reasons).toContain("nonce_replay");
    expect(d.auditLog().map(a => a.action)).toContain("queue_rejected");
  });

  it("double decision and unknown intent are safe no-ops", () => {
    const d = desk();
    const i = intent({ amountUsdCents: 2000 });
    d.submit(i);
    expect(d.decide(i.id, true, "moken")).not.toBeNull();
    expect(d.decide(i.id, false, "moken")).toBeNull();
    expect(d.decide("nope", true, "moken")).toBeNull();
    expect(d.queueHistory()[0].status).toBe("approved");
  });

  it("small intents skip the queue; blocked intents never queue", () => {
    const d = desk();
    expect(d.submit(intent({ amountUsdCents: 500 })).queued).toBe(false);
    expect(d.submit(intent({ payAddress: "BADADDR", amountUsdCents: 5000 })).queued).toBe(false);
    expect(d.pendingQueue()).toHaveLength(0);
    expect(d.auditLog().map(a => a.action)).toEqual(["intent_approved", "intent_blocked"]);
  });
});

describe("policy edge cases", () => {
  it("threshold boundary: exactly at threshold approves, one cent over queues", () => {
    const e = new PolicyEngine(cfg, valid);
    expect(e.evaluate(intent({ amountUsdCents: 1000 })).decision).toBe("approved");
    expect(e.evaluate(intent({ amountUsdCents: 1001 })).decision).toBe("needs_approval");
  });
  it("per-tx cap boundary: exactly at cap passes cap check", () => {
    const e = new PolicyEngine({ ...cfg, approvalThresholdCents: 999999 }, valid);
    expect(e.evaluate(intent({ amountUsdCents: 5000 })).decision).toBe("approved");
    expect(e.evaluate(intent({ amountUsdCents: 5001 })).reasons).toContain("per_tx_cap_exceeded");
  });
  it("rejects zero, negative and fractional amounts", () => {
    const e = new PolicyEngine(cfg, valid);
    for (const amountUsdCents of [0, -100, 10.5, NaN]) {
      expect(e.evaluate(intent({ amountUsdCents })).reasons).toContain("invalid_amount");
    }
  });
  it("allowlist: empty allows any valid, non-empty restricts", () => {
    const open = new PolicyEngine(cfg, valid);
    expect(open.evaluate(intent()).decision).toBe("approved");
    const closed = new PolicyEngine({ ...cfg, allowlist: ["OnlyThisAddress1"] }, valid);
    expect(closed.evaluate(intent()).reasons).toContain("recipient_not_allowlisted");
    expect(closed.evaluate(intent({ payAddress: "OnlyThisAddress1" })).decision).toBe("approved");
  });
  it("token allowlist is case-insensitive on the intent side", () => {
    const e = new PolicyEngine(cfg, valid);
    expect(e.evaluate(intent({ token: "usdt" })).decision).toBe("approved");
    expect(e.evaluate(intent({ token: "DOGE" })).reasons).toContain("token_not_allowed");
  });
  it("velocity limit blocks bursts within the hour", () => {
    const e = new PolicyEngine({ ...cfg, maxIntentsPerHour: 3 }, valid);
    const now = Date.now();
    for (let k = 0; k < 3; k++) e.evaluate(intent(), now);
    expect(e.evaluate(intent(), now).reasons).toContain("velocity_limit_exceeded");
    // Two hours later the window has passed (fresh intent, within TTL).
    expect(e.evaluate(intent({ createdAt: now + 2 * 3600_000 }), now + 2 * 3600_000).decision).toBe("approved");
  });
  it("blocked intent does not burn its nonce (agent can fix and retry)", () => {
    const e = new PolicyEngine(cfg, valid);
    const bad = intent({ amountUsdCents: 99999 });
    expect(e.evaluate(bad).decision).toBe("blocked");
    expect(e.evaluate(intent({ nonce: bad.nonce, amountUsdCents: 100 })).decision).toBe("approved");
  });
  it("live policy update applies to later intents and is audit-logged", () => {
    const d = desk();
    expect(d.submit(intent({ amountUsdCents: 2000 })).decision).toBe("needs_approval");
    d.updatePolicy({ approvalThresholdCents: 5000, allowedTokens: ["USDT", "USDC"] });
    expect(d.submit(intent({ amountUsdCents: 2000, token: "USDC" })).decision).toBe("approved");
    expect(d.auditLog().map(a => a.action)).toContain("policy_updated");
  });
  it("sanitizePolicy clamps garbage from storage/UI", () => {
    const s = sanitizePolicy({
      perTxCapCents: -5, dailyCapCents: 123.9, approvalThresholdCents: NaN,
      allowlist: [" a ", "a", "", 42] as unknown as string[],
      allowedTokens: ["usdt", "USDT", " usdc "], maxIntentsPerHour: 0,
    });
    expect(s.perTxCapCents).toBe(DEFAULT_POLICY.perTxCapCents);
    expect(s.dailyCapCents).toBe(123);
    expect(s.approvalThresholdCents).toBe(DEFAULT_POLICY.approvalThresholdCents);
    expect(s.allowlist).toEqual(["a"]);
    expect(s.allowedTokens).toEqual(["USDT", "USDC"]);
    expect(s.maxIntentsPerHour).toBe(1);
  });
});

describe("audit disclosure", () => {
  it("tampering any disclosed field or the salt fails verification", async () => {
    const f = { intentId: "x1", amountUsdCents: 2500, token: "USDT", payAddress: "GoodPayAddress123" };
    const { receipt, salt } = await createReceipt(f);
    expect(await verifyDisclosure(f, salt, receipt.commitment)).toBe(true);
    expect(await verifyDisclosure({ ...f, payAddress: "OtherPayAddress99" }, salt, receipt.commitment)).toBe(false);
    expect(await verifyDisclosure({ ...f, token: "USDC" }, salt, receipt.commitment)).toBe(false);
    expect(await verifyDisclosure({ ...f, intentId: "x2" }, salt, receipt.commitment)).toBe(false);
    expect(await verifyDisclosure(f, "0".repeat(32), receipt.commitment)).toBe(false);
    expect(await verifyDisclosure(f, salt, "0".repeat(64))).toBe(false);
  });
  it("same fields mint different commitments (random salt)", async () => {
    const f = { intentId: "x1", amountUsdCents: 500, token: "USDT", payAddress: "GoodPayAddress123" };
    const a = await createReceipt(f);
    const b = await createReceipt(f);
    expect(a.receipt.commitment).not.toBe(b.receipt.commitment);
    expect(await verifyDisclosure(f, a.salt, a.receipt.commitment)).toBe(true);
    expect(await verifyDisclosure(f, b.salt, a.receipt.commitment)).toBe(false);
  });
});
