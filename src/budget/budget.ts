import { randomUUID } from 'node:crypto';
import type { TaskStore } from '../tasks/taskStore.ts';

export type BudgetCheck = { ok: true; maxBudgetUsd: number } | { ok: false; reason: 'task_cap' | 'daily_cap' };

const pad = (n: number): string => String(n).padStart(2, '0');

/** A granted reservation: `release` is idempotent; call it once the run's cost is recorded (or the run never started). */
export type Reservation = { ok: true; maxBudgetUsd: number; id: string; release: () => void };
export type ReserveResult = Reservation | { ok: false; reason: 'task_cap' | 'daily_cap' };

export type Caps = { taskUsd: number; dailyUsd: number };

export class Budget {
  private store: TaskStore;
  private getCaps: () => Caps;
  private now: () => Date;
  /** Budget granted to runs that are still going. Counted against the daily and per-task headroom. In memory only. */
  private reservations = new Map<string, { taskId: string; usd: number }>();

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

  /** Headroom right now: recorded spend and open reservations already subtracted. */
  private headroom(taskId: string): { taskLeft: number; dayLeft: number } {
    const now = this.now();
    const caps = this.getCaps();
    let reserved = 0;
    let taskReserved = 0;
    for (const r of this.reservations.values()) {
      reserved += r.usd;
      if (r.taskId === taskId) taskReserved += r.usd;
    }
    return {
      taskLeft: caps.taskUsd + this.store.getTaskExtra(taskId) - this.store.taskSpend(taskId) - taskReserved,
      dayLeft: caps.dailyUsd + this.store.getDailyExtra(this.dayKey(now)) - this.store.spendSince(this.startOfDayIso(now)) - reserved,
    };
  }

  /** Read-only preview of what `reserve` would answer. Grants nothing: a run must use `reserve`. */
  check(taskId: string): BudgetCheck {
    const { taskLeft, dayLeft } = this.headroom(taskId);
    if (taskLeft <= 0) return { ok: false, reason: 'task_cap' };
    if (dayLeft <= 0) return { ok: false, reason: 'daily_cap' };
    return { ok: true, maxBudgetUsd: Math.min(taskLeft, dayLeft) };
  }

  /**
   * Grant a run its budget out of the shared headroom and hold it until released. Synchronous on purpose:
   * the headroom is read and the reservation recorded with nothing in between, so runs starting at the
   * same time can never be granted more than the headroom in total.
   */
  reserve(taskId: string): ReserveResult {
    const c = this.check(taskId);
    if (!c.ok) return c;
    const id = randomUUID();
    this.reservations.set(id, { taskId, usd: c.maxBudgetUsd });
    return { ok: true, maxBudgetUsd: c.maxBudgetUsd, id, release: () => this.release(id) };
  }

  /** Give a reservation back. Releasing twice, or an unknown id, does nothing. */
  release(id: string): void {
    this.reservations.delete(id);
  }

  raiseTask(taskId: string, extraUsd: number): void {
    this.store.addTaskExtra(taskId, extraUsd);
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
