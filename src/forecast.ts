// Budget forecasting: burn rate + projected exhaustion from ledger history.
// Pure logic. Conservative: the projection uses the faster of today's average
// rate and the last hour's rate, so a sudden burst moves the alert early.
import type { LedgerEntry } from "./policy";

export type ForecastAlert = "ok" | "warning" | "critical" | "exhausted" | "idle";
export interface BudgetForecast {
  budgetCents: number;
  spentCents: number;          // approved + queued today (reservations count)
  remainingCents: number;
  utilization: number;         // 0..1+ spent / budget
  burnRateCentsPerHour: number;
  projectedExhaustionAt: number | null; // epoch ms, null = not projected today
  projectedEndOfDayCents: number;
  alert: ForecastAlert;
  message: string;
}

const HOUR = 3600_000;
export function dayStartMs(now: number): number {
  const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime();
}
export function dayEndMs(now: number): number { return dayStartMs(now) + 24 * HOUR; }

/** Spend events that reserve budget: approved and queued-for-approval. */
export function spendEvents(entries: LedgerEntry[]): { at: number; amountCents: number }[] {
  return entries
    .filter(e => e.decision === "approved" || e.decision === "needs_approval")
    .map(e => ({ at: e.at, amountCents: e.intent.amountUsdCents }));
}

export function forecastBudget(
  events: { at: number; amountCents: number }[],
  budgetCents: number,
  now = Date.now(),
): BudgetForecast {
  const start = dayStartMs(now), end = dayEndMs(now);
  const today = events.filter(e => e.at >= start && e.at <= now);
  const spent = today.reduce((s, e) => s + e.amountCents, 0);
  const remaining = Math.max(0, budgetCents - spent);
  const utilization = budgetCents > 0 ? spent / budgetCents : (spent > 0 ? Infinity : 0);
  const elapsedHours = Math.max((now - start) / HOUR, 1 / 60);
  const avgRate = spent / elapsedHours;
  const lastHour = today.filter(e => e.at > now - HOUR).reduce((s, e) => s + e.amountCents, 0);
  const burn = Math.max(avgRate, lastHour); // cents/hour, conservative
  const hoursLeftToday = Math.max(0, (end - now) / HOUR);
  const projectedEod = Math.round(spent + burn * hoursLeftToday);
  let exhaustion: number | null = null;
  if (remaining <= 0 && budgetCents >= 0 && spent >= budgetCents && budgetCents > 0) exhaustion = now;
  else if (burn > 0 && remaining > 0) {
    const at = now + (remaining / burn) * HOUR;
    exhaustion = at <= end ? Math.round(at) : null;
  }
  let alert: ForecastAlert; let message: string;
  const usd = (c: number) => `$${(c / 100).toFixed(2)}`;
  if (budgetCents > 0 && spent >= budgetCents) {
    alert = "exhausted"; message = `Budget exhausted: ${usd(spent)} of ${usd(budgetCents)} spent today.`;
  } else if (spent === 0) {
    alert = "idle"; message = `No spend yet today. Full ${usd(budgetCents)} budget available.`;
  } else if (exhaustion !== null && exhaustion - now < 2 * HOUR) {
    alert = "critical";
    message = `Burning ${usd(Math.round(burn))}/h — budget projected to run out at ${new Date(exhaustion).toLocaleTimeString()} today.`;
  } else if (utilization >= 0.75 || exhaustion !== null) {
    alert = "warning";
    message = exhaustion !== null
      ? `Burning ${usd(Math.round(burn))}/h — projected exhaustion ${new Date(exhaustion).toLocaleTimeString()} today (${Math.round(utilization * 100)}% used).`
      : `${Math.round(utilization * 100)}% of budget used; projected end-of-day ${usd(projectedEod)} of ${usd(budgetCents)}.`;
  } else {
    alert = "ok";
    message = `Burning ${usd(Math.round(burn))}/h; projected end-of-day ${usd(projectedEod)} of ${usd(budgetCents)} — within budget.`;
  }
  return {
    budgetCents, spentCents: spent, remainingCents: remaining,
    utilization, burnRateCentsPerHour: Math.round(burn),
    projectedExhaustionAt: exhaustion, projectedEndOfDayCents: projectedEod,
    alert, message,
  };
}
