// Desk orchestrator: approval queue + audit log on top of the policy engine.
// Pure logic (no DOM), so the whole human-in-the-loop flow is unit-testable.
// Receipts are minted by the caller only for finally-approved intents.
import { PolicyEngine, type PaymentIntent, type PolicyConfig, type PolicyResult } from "./policy";

export type QueueStatus = "pending" | "approved" | "rejected";
export interface QueuedIntent {
  intent: PaymentIntent;
  reasons: string[];
  queuedAt: number;
  status: QueueStatus;
  decidedAt?: number;
  decidedBy?: string;
  note?: string;
}
export interface AuditEntry {
  at: number;
  actor: string;   // "policy" | "human:<name>" | "agent:<id>" | "operator"
  action: string;  // intent_approved | intent_blocked | intent_queued | queue_approved | queue_rejected | policy_updated
  intentId?: string;
  detail: string;
}
export interface SubmitOutcome extends PolicyResult {
  queued: boolean;
}

export class Desk {
  private queue: QueuedIntent[] = [];
  private audit: AuditEntry[] = [];
  constructor(readonly engine: PolicyEngine) {}

  private log(actor: string, action: string, detail: string, intentId?: string, at = Date.now()) {
    this.audit.push({ at, actor, action, detail, intentId });
  }

  submit(intent: PaymentIntent, now = Date.now()): SubmitOutcome {
    const result = this.engine.evaluate(intent, now);
    if (result.decision === "needs_approval") {
      this.queue.push({ intent, reasons: result.reasons, queuedAt: now, status: "pending" });
      this.log(`agent:${intent.agentId}`, "intent_queued",
        `$${(intent.amountUsdCents / 100).toFixed(2)} ${intent.token} queued: ${result.reasons.join(", ")}`, intent.id, now);
      return { ...result, queued: true };
    }
    this.log("policy", result.decision === "approved" ? "intent_approved" : "intent_blocked",
      `$${(intent.amountUsdCents / 100).toFixed(2)} ${intent.token}: ${result.reasons.join(", ")}`, intent.id, now);
    return { ...result, queued: false };
  }

  pendingQueue(): QueuedIntent[] {
    return this.queue.filter(q => q.status === "pending");
  }
  queueHistory(): QueuedIntent[] {
    return [...this.queue];
  }

  /**
   * Human decision on a queued intent. Returns the resolved queue item, or
   * null if the intent is unknown or already decided (double-click safe).
   */
  decide(intentId: string, approved: boolean, decidedBy: string, note = "", now = Date.now()): QueuedIntent | null {
    const item = this.queue.find(q => q.intent.id === intentId && q.status === "pending");
    if (!item) return null;
    if (!this.engine.resolveApproval(intentId, approved)) return null;
    item.status = approved ? "approved" : "rejected";
    item.decidedAt = now;
    item.decidedBy = decidedBy;
    item.note = note || undefined;
    this.log(`human:${decidedBy}`, approved ? "queue_approved" : "queue_rejected",
      `$${(item.intent.amountUsdCents / 100).toFixed(2)} ${item.intent.token}${note ? ` — ${note}` : ""}`,
      intentId, now);
    return item;
  }

  updatePolicy(patch: Partial<PolicyConfig>, actor = "operator", now = Date.now()): PolicyConfig {
    const cfg = this.engine.updateConfig(patch);
    this.log(actor, "policy_updated",
      `per-tx $${(cfg.perTxCapCents / 100).toFixed(2)}, daily $${(cfg.dailyCapCents / 100).toFixed(2)}, ` +
      `approval above $${(cfg.approvalThresholdCents / 100).toFixed(2)}, tokens ${cfg.allowedTokens.join("/") || "none"}, ` +
      `allowlist ${cfg.allowlist.length}, denylist ${cfg.denylist.length}, velocity ${cfg.maxIntentsPerHour}/h`,
      undefined, now);
    return cfg;
  }

  auditLog(): AuditEntry[] {
    return [...this.audit];
  }
}
