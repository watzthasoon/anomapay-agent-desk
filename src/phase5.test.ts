import { describe, it, expect } from "vitest";
import { FleetDesk } from "./fleet";
import { forecastBudget, dayStartMs } from "./forecast";
import { buildBundle, verifyBundle, bundleToPrintableHtml, canonical } from "./bundle";
import { createReceipt } from "./receipt";
import { DEFAULT_POLICY, type PaymentIntent } from "./policy";

const valid = (a: string) => a.length >= 10;
let n = 0;
const intent = (agentId: string, over: Partial<PaymentIntent> = {}): PaymentIntent => ({
  id: `f${++n}`, agentId, payAddress: "GoodPayAddress123", amountUsdCents: 500,
  token: "USDT", purpose: "pay for API credits", nonce: `fn-${n}`, createdAt: Date.now(), ...over,
});
const fleet = (shared = 30000) => new FleetDesk([
  { id: "research", name: "Research", role: "data", policy: { ...DEFAULT_POLICY, dailyCapCents: 8000 } },
  { id: "ops", name: "Ops", role: "infra", policy: { ...DEFAULT_POLICY, dailyCapCents: 20000, approvalThresholdCents: 2500 } },
], shared, valid);

describe("multi-agent fleet", () => {
  it("routes by agentId and blocks unknown agents", () => {
    const f = fleet();
    expect(f.submit(intent("research")).decision).toBe("approved");
    const r = f.submit(intent("rogue"));
    expect(r.decision).toBe("blocked"); expect(r.reasons).toContain("unknown_agent");
  });
  it("enforces shared fleet cap across agents without burning the nonce", () => {
    const f = fleet(1000);
    expect(f.submit(intent("research", { amountUsdCents: 900 })).decision).toBe("approved");
    const blocked = intent("ops", { amountUsdCents: 500 });
    expect(f.submit(blocked).reasons).toContain("shared_daily_cap_exceeded");
    f.setSharedDailyCap(5000);
    expect(f.submit(blocked).decision).toBe("approved"); // same id+nonce retries fine
  });
  it("isolates per-agent budgets: one exhausted agent does not block another", () => {
    const f = fleet(999999);
    f.updateAgentPolicy("research", { approvalThresholdCents: 999999 });
    expect(f.submit(intent("research", { amountUsdCents: 5000 })).decision).toBe("approved");
    expect(f.submit(intent("research", { amountUsdCents: 3000 })).decision).toBe("approved");
    expect(f.submit(intent("research", { amountUsdCents: 100 })).reasons).toContain("daily_cap_exceeded");
    expect(f.submit(intent("ops", { amountUsdCents: 500 })).decision).toBe("approved");
  });
  it("aggregates queue, audit and status across agents", () => {
    const f = fleet();
    f.submit(intent("research", { amountUsdCents: 2500 })); // queued (>$10)
    f.submit(intent("ops", { amountUsdCents: 500 }));       // approved
    expect(f.pendingQueue()).toHaveLength(1);
    expect(f.auditLog().length).toBeGreaterThanOrEqual(2);
    const st = f.status();
    expect(st.map(s => s.profile.id)).toEqual(["research", "ops"]);
    expect(st[0].pendingApprovals).toBe(1);
    expect(f.spentTodayCents()).toBe(3000);
  });
  it("decide() routes to the owning agent and frees shared headroom on reject", () => {
    const f = fleet(3000);
    const q = intent("research", { amountUsdCents: 2500 });
    f.submit(q);
    expect(f.sharedRemainingCents()).toBe(500);
    expect(f.decide(q.id, false, "operator")?.status).toBe("rejected");
    expect(f.sharedRemainingCents()).toBe(3000);
    expect(f.decide(q.id, true, "operator")).toBeNull(); // double-decide safe
  });
});

describe("budget forecasting", () => {
  const noon = dayStartMs(Date.now()) + 12 * 3600_000;
  it("idle budget reports no burn", () => {
    const fc = forecastBudget([], 20000, noon);
    expect(fc.alert).toBe("idle"); expect(fc.burnRateCentsPerHour).toBe(0);
    expect(fc.projectedExhaustionAt).toBeNull();
  });
  it("projects exhaustion from burn rate and warns", () => {
    // $90 spent in the last hour of a $100 budget at noon.
    const fc = forecastBudget([{ at: noon - 1800_000, amountCents: 9000 }], 10000, noon);
    expect(fc.spentCents).toBe(9000); expect(fc.remainingCents).toBe(1000);
    expect(fc.projectedExhaustionAt).not.toBeNull();
    expect(["warning", "critical"]).toContain(fc.alert);
  });
  it("exhausted budget alerts exhausted", () => {
    const fc = forecastBudget([{ at: noon - 60_000, amountCents: 10000 }], 10000, noon);
    expect(fc.alert).toBe("exhausted"); expect(fc.remainingCents).toBe(0);
  });
  it("slow steady spend stays ok with end-of-day projection under budget", () => {
    const fc = forecastBudget([{ at: noon - 3600_000, amountCents: 600 }], 20000, noon);
    expect(fc.alert).toBe("ok");
    expect(fc.projectedEndOfDayCents).toBeLessThan(20000);
  });
  it("ignores yesterday's spend", () => {
    const fc = forecastBudget([{ at: noon - 25 * 3600_000, amountCents: 9999 }], 20000, noon);
    expect(fc.spentCents).toBe(0); expect(fc.alert).toBe("idle");
  });
});

describe("audit bundle export", () => {
  async function sample(mode: "owner" | "public") {
    const i = intent("research", { amountUsdCents: 1234, purpose: "secret vendor" });
    const { receipt, salt } = await createReceipt({
      intentId: i.id, amountUsdCents: i.amountUsdCents, token: i.token, payAddress: i.payAddress });
    return buildBundle([{ intent: i, receipt, salt }],
      [{ at: Date.now(), actor: "policy", action: "intent_approved", intentId: i.id, detail: "$12.34 USDT" }], mode);
  }
  it("owner bundle verifies chain + receipt disclosures", async () => {
    const b = await sample("owner");
    const v = await verifyBundle(b);
    expect(v.ok).toBe(true); expect(v.receiptsVerified).toBe(1);
    expect(v.entriesChecked).toBe(2);
  });
  it("public bundle hides amount/recipient/purpose/salt but chain verifies", async () => {
    const b = await sample("public");
    const text = JSON.stringify(b);
    expect(text).not.toContain("1234"); expect(text).not.toContain("GoodPayAddress123");
    expect(text).not.toContain("secret vendor");
    expect((await verifyBundle(b)).ok).toBe(true);
  });
  it("tampering with an entry breaks the chain at that index", async () => {
    const b = await sample("owner");
    const copy = JSON.parse(JSON.stringify(b));
    copy.entries[0].data.amountUsdCents = 999999;
    const v = await verifyBundle(copy);
    expect(v.ok).toBe(false); expect(v.firstBrokenIndex).toBe(0);
  });
  it("removing an entry breaks verification", async () => {
    const b = await sample("owner");
    const copy = JSON.parse(JSON.stringify(b));
    copy.entries.splice(0, 1);
    expect((await verifyBundle(copy)).ok).toBe(false);
  });
  it("printable HTML summary contains head hash and verification result", async () => {
    const b = await sample("owner");
    const html = bundleToPrintableHtml(b, await verifyBundle(b));
    expect(html).toContain(b.headHash); expect(html).toContain("chain intact");
    expect(html).toContain("pending_backend_credentials");
  });
  it("canonical JSON is key-order independent", () => {
    expect(canonical({ b: 1, a: { d: 2, c: 3 } })).toBe(canonical({ a: { c: 3, d: 2 }, b: 1 }));
  });
});
