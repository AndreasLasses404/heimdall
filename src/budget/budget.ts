import type { TaskStore } from '../tasks/taskStore.ts';

/**
 * Records what runs cost, for display. There is no dollar cap: the subscription's usage windows are the only
 * limit (see UsageLimits).
 */
export class Budget {
  private store: TaskStore;
  private now: () => Date;

  constructor(store: TaskStore, now: () => Date = () => new Date()) {
    this.store = store;
    this.now = now;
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
      todayUsd: this.store.spendSince(new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()),
      monthUsd: this.store.spendSince(new Date(now.getFullYear(), now.getMonth(), 1).toISOString()),
    };
  }
}
