// Policy engine: the control desk between an AI agent and a private payment.
// Pure, deterministic, no network. Every decision carries machine-readable reasons.
export interface PaymentIntent {
  id: string;
  agentId: string;
  payAddress: string;      // recipient AnomaPay Pay Address (shielded)
  amountUsdCents: number;  // integer cents, avoids float money bugs
  token: string;           // e.g. "USDT"
  purpose: string;
  nonce: string;           // agent-supplied, single-use (replay guard)
  createdAt: number;       // epoch ms
}
export interface PolicyConfig {
  perTxCapCents: number;
  dailyCapCents: number;
  approvalThresholdCents: number; // above this, a human must approve
  allowlist: string[];            // Pay Addresses; empty = allow any valid
  denylist: string[];             // sanctioned / blocked Pay Addresses
  allowedTokens: string[];
  maxIntentsPerHour: number;
}
export type Decision = "approved" | "needs_approval" | "blocked";
/** Ledger outcome after a human resolves a queued intent. */
export type LedgerDecision = Decision | "rejected_by_human";
export interface PolicyResult { decision: Decision; reasons: string[]; }
export interface LedgerEntry { intent: PaymentIntent; decision: LedgerDecision; at: number; }

export const DEFAULT_POLICY: PolicyConfig = {
  perTxCapCents: 5000,          // $50.00
  dailyCapCents: 20000,         // $200.00
  approvalThresholdCents: 1000, // $10.00
  allowlist: [],
  denylist: [],
  allowedTokens: ["USDT"],
  maxIntentsPerHour: 20,
};

/** Defensive copy + sanity clamp for config coming from UI / localStorage. */
export function sanitizePolicy(raw: Partial<PolicyConfig>): PolicyConfig {
  const posInt = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
  const strList = (v: unknown, fallback: string[]) =>
    Array.isArray(v)
      ? [...new Set(v.filter((x): x is string => typeof x === "string").map(s => s.trim()).filter(Boolean))]
      : [...fallback];
  return {
    perTxCapCents: posInt(raw.perTxCapCents, DEFAULT_POLICY.perTxCapCents),
    dailyCapCents: posInt(raw.dailyCapCents, DEFAULT_POLICY.dailyCapCents),
    approvalThresholdCents: posInt(raw.approvalThresholdCents, DEFAULT_POLICY.approvalThresholdCents),
    allowlist: strList(raw.allowlist, DEFAULT_POLICY.allowlist),
    denylist: strList(raw.denylist, DEFAULT_POLICY.denylist),
    allowedTokens: [...new Set(strList(raw.allowedTokens, DEFAULT_POLICY.allowedTokens).map(t => t.toUpperCase()))],
    maxIntentsPerHour: Math.max(1, posInt(raw.maxIntentsPerHour, DEFAULT_POLICY.maxIntentsPerHour)),
  };
}

export class PolicyEngine {
  private ledger: LedgerEntry[] = [];
  private seenNonces = new Set<string>();
  private seenIds = new Set<string>();
  private cfg: PolicyConfig;
  constructor(cfg: PolicyConfig, private validatePayAddress: (a: string) => boolean) {
    this.cfg = sanitizePolicy(cfg);
  }

  config(): PolicyConfig {
    return {
      ...this.cfg,
      allowlist: [...this.cfg.allowlist],
      denylist: [...this.cfg.denylist],
      allowedTokens: [...this.cfg.allowedTokens],
    };
  }
  /** Live policy edit: applies to intents evaluated after this call. Ledger/nonces are kept. */
  updateConfig(patch: Partial<PolicyConfig>): PolicyConfig {
    this.cfg = sanitizePolicy({ ...this.cfg, ...patch });
    return this.config();
  }

  spentTodayCents(now: number): number {
    const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
    return this.ledger
      .filter(e => e.at >= dayStart.getTime() && e.decision !== "blocked" && e.decision !== "rejected_by_human")
      .reduce((s, e) => s + e.intent.amountUsdCents, 0);
  }

  evaluate(intent: PaymentIntent, now = Date.now()): PolicyResult {
    const reasons: string[] = [];
    let blocked = false, needsApproval = false;
    const block = (r: string) => { blocked = true; reasons.push(r); };

    if (!this.validatePayAddress(intent.payAddress)) block("invalid_pay_address");
    if (this.cfg.denylist.includes(intent.payAddress)) block("denylisted_recipient");
    if (this.cfg.allowlist.length && !this.cfg.allowlist.includes(intent.payAddress)) block("recipient_not_allowlisted");
    if (!this.cfg.allowedTokens.includes(intent.token.toUpperCase())) block("token_not_allowed");
    if (!Number.isInteger(intent.amountUsdCents) || intent.amountUsdCents <= 0) block("invalid_amount");
    if (intent.amountUsdCents > this.cfg.perTxCapCents) block("per_tx_cap_exceeded");
    if (this.spentTodayCents(now) + intent.amountUsdCents > this.cfg.dailyCapCents) block("daily_cap_exceeded");
    // Replay / double-spend guards: an intent id or nonce may be used exactly once.
    if (this.seenIds.has(intent.id)) block("duplicate_intent_id_replay");
    if (this.seenNonces.has(intent.nonce)) block("nonce_replay");
    const hourAgo = now - 3600_000;
    if (this.ledger.filter(e => e.at > hourAgo).length >= this.cfg.maxIntentsPerHour) block("velocity_limit_exceeded");
    if (!blocked && intent.amountUsdCents > this.cfg.approvalThresholdCents) {
      needsApproval = true; reasons.push("above_approval_threshold");
    }
    const decision: Decision = blocked ? "blocked" : needsApproval ? "needs_approval" : "approved";
    if (!blocked) { this.seenIds.add(intent.id); this.seenNonces.add(intent.nonce); }
    this.ledger.push({ intent, decision, at: now });
    if (!reasons.length) reasons.push("within_policy");
    return { decision, reasons };
  }

  /**
   * Human resolution of a queued intent. Approving finalises it as approved;
   * rejecting frees its daily-cap reservation. The nonce stays burned either
   * way, so a rejected intent can never be replayed under a new id.
   */
  resolveApproval(intentId: string, approved: boolean): boolean {
    const entry = this.ledger.find(e => e.intent.id === intentId && e.decision === "needs_approval");
    if (!entry) return false;
    entry.decision = approved ? "approved" : "rejected_by_human";
    return true;
  }

  history(): LedgerEntry[] { return [...this.ledger]; }
}
