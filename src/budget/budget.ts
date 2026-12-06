import type { TaskStore } from '../tasks/taskStore.ts';

export type BudgetCheck = { ok: true; maxBudgetUsd: number } | { ok: false; reason: 'daily_cap' };

const pad = (n: number): string => String(n).padStart(2, '0');

export type Caps = { dailyUsd: number };

/**
 * The daily spending brake. There is no per-task cap: the subscription's own usage windows already limit
 * how much one task can use. Runs are not reserved against each other, so runs going at the same time may
 * together pass the daily cap by what they spend while running.
 */
export class Budget {
  private store: TaskStore;
  private getCaps: () => Caps;
  private now: () => Date;

  /** Pass a getter (e.g. `() => cfg.budgets`) so caps changed in Settings are enforced on the next check. */
  constructor(store: TaskStore, caps: Caps | (() => Caps), now: () => Date = () => new Date()) {
    this.store = store;
    this.getCaps = typeof caps === 'function' ? caps : () => caps;
    this.now = now;
  }

  private dayKey(d: Date): string {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  private startOfDayIso(d: Date): string {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
  }

  /** Whether a run may start now, and the most it may spend: what is left of today's cap after recorded spend. */
  check(): BudgetCheck {
    const now = this.now();
    const dayLeft = this.getCaps().dailyUsd + this.store.getDailyExtra(this.dayKey(now)) - this.store.spendSince(this.startOfDayIso(now));
    return dayLeft > 0 ? { ok: true, maxBudgetUsd: dayLeft } : { ok: false, reason: 'daily_cap' };
  }

  raiseDaily(extraUsd: number): void {
    this.store.addDailyExtra(this.dayKey(this.now()), extraUsd);
  }

  recordRun(args: { taskId: string; runId: string; agent: string; sessionId: string; totalCostUsd: number }): number {
    const delta = Math.max(0, args.totalCostUsd - this.store.lastSessionCost(args.sessionId));
    this.store.recordCost({ taskId: args.taskId, runId: args.runId, agent: args.agent, usd: delta, ts: this.now().toISOString() });
    this.store.setSessionCost(args.sessionId, Math.max(args.totalCostUsd, this.store.lastSessionCost(args.sessionId)));
    return delta;
  }

  /**
   * Record Heimdall's own estimate for a run whose cost the SDK never reported. The session's
   * running total moves up by the estimate, so a later resume (whose reported total includes
   * this run) only adds what the estimate did not already cover.
   */
  recordEstimate(args: { taskId: string; runId: string; agent: string; sessionId: string; usd: number }): void {
    const usd = Math.max(0, args.usd);
    this.store.recordCost({ taskId: args.taskId, runId: args.runId, agent: args.agent, usd, ts: this.now().toISOString(), estimated: true });
    this.store.setSessionCost(args.sessionId, this.store.lastSessionCost(args.sessionId) + usd);
  }

  summary(): { todayUsd: number; monthUsd: number } {
    const now = this.now();
    return {
      todayUsd: this.store.spendSince(this.startOfDayIso(now)),
      monthUsd: this.store.spendSince(new Date(now.getFullYear(), now.getMonth(), 1).toISOString()),
    };
  }
}
