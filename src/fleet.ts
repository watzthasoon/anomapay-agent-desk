// Multi-agent fleet: many agents, each with its own policy + daily budget
// (its own Desk/PolicyEngine, so caps, velocity, allow/deny, structuring and
// nonce scopes are isolated per agent), under one shared fleet daily cap.
// A compromised agent can burn only its own budget, and the fleet cap bounds
// the whole organisation even if every agent spends at once.
import { Desk, type AuditEntry, type QueuedIntent, type SubmitOutcome } from "./desk";
import { PolicyEngine, sanitizePolicy, type PaymentIntent, type PolicyConfig } from "./policy";
import { forecastBudget, spendEvents, type BudgetForecast } from "./forecast";

export interface AgentProfile {
  id: string;
  name: string;
  role: string;
  policy: PolicyConfig; // dailyCapCents = this agent's own budget
}
export interface AgentStatus {
  profile: AgentProfile;
  spentTodayCents: number;
  remainingCents: number;
  pendingApprovals: number;
  blockedToday: number;
  forecast: BudgetForecast;
}

export class FleetDesk {
  private agents = new Map<string, { profile: AgentProfile; desk: Desk }>();
  private fleetAudit: AuditEntry[] = [];
  sharedDailyCapCents: number;
  constructor(
    profiles: AgentProfile[],
    sharedDailyCapCents: number,
    private validatePayAddress: (a: string) => boolean,
  ) {
    this.sharedDailyCapCents = Math.max(0, Math.floor(sharedDailyCapCents));
    for (const p of profiles) this.addAgent(p);
  }

  addAgent(profile: AgentProfile): Desk {
    const clean = { ...profile, policy: sanitizePolicy(profile.policy) };
    const desk = new Desk(new PolicyEngine(clean.policy, this.validatePayAddress));
    this.agents.set(clean.id, { profile: clean, desk });
    return desk;
  }
  agentIds(): string[] { return [...this.agents.keys()]; }
  profile(id: string): AgentProfile | undefined { return this.agents.get(id)?.profile; }
  desk(id: string): Desk | undefined { return this.agents.get(id)?.desk; }

  spentTodayCents(now = Date.now()): number {
    let total = 0;
    for (const { desk } of this.agents.values()) total += desk.engine.spentTodayCents(now);
    return total;
  }
  sharedRemainingCents(now = Date.now()): number {
    return Math.max(0, this.sharedDailyCapCents - this.spentTodayCents(now));
  }

  submit(intent: PaymentIntent, now = Date.now()): SubmitOutcome {
    const slot = this.agents.get(intent.agentId);
    if (!slot) {
      this.fleetAudit.push({ at: now, actor: `agent:${intent.agentId}`, action: "intent_blocked",
        intentId: intent.id, detail: "unknown_agent: no policy profile for this agent id" });
      return { decision: "blocked", reasons: ["unknown_agent"], queued: false };
    }
    // Shared fleet cap is checked before the agent engine so a fleet-blocked
    // intent burns no nonce and can be retried when headroom returns.
    if (Number.isInteger(intent.amountUsdCents) && intent.amountUsdCents > 0 &&
        this.spentTodayCents(now) + intent.amountUsdCents > this.sharedDailyCapCents) {
      this.fleetAudit.push({ at: now, actor: "policy", action: "intent_blocked", intentId: intent.id,
        detail: `$${(intent.amountUsdCents / 100).toFixed(2)} ${intent.token}: shared_daily_cap_exceeded (fleet)` });
      return { decision: "blocked", reasons: ["shared_daily_cap_exceeded"], queued: false };
    }
    return slot.desk.submit(intent, now);
  }

  decide(intentId: string, approved: boolean, decidedBy: string, note = "", now = Date.now()): QueuedIntent | null {
    for (const { desk } of this.agents.values()) {
      const item = desk.decide(intentId, approved, decidedBy, note, now);
      if (item) return item;
    }
    return null;
  }
  pendingQueue(): QueuedIntent[] {
    return [...this.agents.values()].flatMap(({ desk }) => desk.pendingQueue())
      .sort((a, b) => a.queuedAt - b.queuedAt);
  }
  queueHistory(): QueuedIntent[] {
    return [...this.agents.values()].flatMap(({ desk }) => desk.queueHistory())
      .sort((a, b) => a.queuedAt - b.queuedAt);
  }
  auditLog(): AuditEntry[] {
    return [...this.fleetAudit, ...[...this.agents.values()].flatMap(({ desk }) => desk.auditLog())]
      .sort((a, b) => a.at - b.at);
  }
  updateAgentPolicy(id: string, patch: Partial<PolicyConfig>, actor = "operator", now = Date.now()): PolicyConfig | null {
    const slot = this.agents.get(id);
    if (!slot) return null;
    const cfg = slot.desk.updatePolicy(patch, actor, now);
    slot.profile = { ...slot.profile, policy: cfg };
    return cfg;
  }
  setSharedDailyCap(cents: number, actor = "operator", now = Date.now()): number {
    this.sharedDailyCapCents = Math.max(0, Math.floor(cents));
    this.fleetAudit.push({ at: now, actor, action: "policy_updated",
      detail: `shared fleet daily cap $${(this.sharedDailyCapCents / 100).toFixed(2)}` });
    return this.sharedDailyCapCents;
  }

  status(now = Date.now()): AgentStatus[] {
    return [...this.agents.values()].map(({ profile, desk }) => {
      const spent = desk.engine.spentTodayCents(now);
      const budget = desk.engine.config().dailyCapCents;
      return {
        profile: { ...profile, policy: desk.engine.config() },
        spentTodayCents: spent,
        remainingCents: Math.max(0, budget - spent),
        pendingApprovals: desk.pendingQueue().length,
        blockedToday: desk.engine.history().filter(e => e.decision === "blocked").length,
        forecast: forecastBudget(spendEvents(desk.engine.history()), budget, now),
      };
    });
  }
  fleetForecast(now = Date.now()): BudgetForecast {
    const events = [...this.agents.values()]
      .flatMap(({ desk }) => spendEvents(desk.engine.history()));
    return forecastBudget(events, this.sharedDailyCapCents, now);
  }
}
