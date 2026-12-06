import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../../src/db/db.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import { Budget } from '../../src/budget/budget.ts';

const NOW = new Date(2026, 10, 26, 15, 0, 0);

describe('Budget', () => {
  let store: TaskStore;
  let budget: Budget;
  const spend = (taskId: string, usd: number, ts: Date = NOW) =>
    store.recordCost({ taskId, runId: 'r', agent: 'thor', usd, ts: ts.toISOString() });

  beforeEach(() => {
    store = new TaskStore(openDb(':memory:'));
    budget = new Budget(store, { dailyUsd: 20 }, () => NOW);
  });

  it('reads caps through a getter, so changed caps apply to the next check', () => {
    let caps = { dailyUsd: 20 };
    const live = new Budget(store, () => caps, () => NOW);
    spend('t1', 3);
    expect(live.check()).toEqual({ ok: true, maxBudgetUsd: 17 });
    caps = { dailyUsd: 2 };
    expect(live.check()).toEqual({ ok: false, reason: 'daily_cap' });
  });

  it('check_FreshDay_GrantsTheWholeDailyCap', () => {
    expect(budget.check()).toEqual({ ok: true, maxBudgetUsd: 20 });
  });

  it('check_OneTaskSpentMoreThanTheOldPerTaskCap_StillGrantsTheDailyHeadroom', () => {
    spend('t1', 12);
    expect(budget.check()).toEqual({ ok: true, maxBudgetUsd: 8 });
  });

  it('check_DailyCapExhausted_RefusesTheRun', () => {
    spend('other', 20);
    expect(budget.check()).toEqual({ ok: false, reason: 'daily_cap' });
  });

  it('check_CalledRepeatedly_GrantsTheSameHeadroomBecauseNothingIsReserved', () => {
    spend('other', 17);
    expect(budget.check()).toEqual({ ok: true, maxBudgetUsd: 3 });
    expect(budget.check()).toEqual({ ok: true, maxBudgetUsd: 3 });
  });

  it('recordEstimate_ThenResumedSessionReports_OnlyChargesTheRemainder', () => {
    budget.recordRun({ taskId: 't', runId: 'r1', agent: 'thor', sessionId: 's', totalCostUsd: 1 });
    budget.recordEstimate({ taskId: 't', runId: 'r2', agent: 'thor', sessionId: 's', usd: 0.5 });
    expect(store.taskSpend('t')).toBeCloseTo(1.5);
    expect(store.taskSpendEstimated('t')).toBe(true);
    // The resumed run's reported total covers r1, the aborted r2 and its own spend.
    budget.recordRun({ taskId: 't', runId: 'r3', agent: 'thor', sessionId: 's', totalCostUsd: 2.25 });
    expect(store.taskSpend('t')).toBeCloseTo(2.25);
    expect(budget.check()).toEqual({ ok: true, maxBudgetUsd: expect.closeTo(17.75) });
  });

  it('raiseDaily lifts today only', () => {
    spend('other', 20);
    budget.raiseDaily(4);
    expect(budget.check()).toEqual({ ok: true, maxBudgetUsd: 4 });
    const tomorrow = new Budget(store, { dailyUsd: 20 }, () => new Date(2026, 10, 27, 9, 0, 0));
    expect(tomorrow.check()).toEqual({ ok: true, maxBudgetUsd: 20 });
  });

  it('recordRun records the delta for a resumed session', () => {
    const base = { taskId: 't1', runId: 'r1', agent: 'thor', sessionId: 's1' };
    expect(budget.recordRun({ ...base, totalCostUsd: 1.2 })).toBeCloseTo(1.2);
    expect(budget.recordRun({ ...base, runId: 'r2', totalCostUsd: 2.0 })).toBeCloseTo(0.8);
    expect(store.taskSpend('t1')).toBeCloseTo(2.0);
  });

  it('recordRun floors a lower total at 0 and keeps the higher session total', () => {
    const base = { taskId: 't1', runId: 'r1', agent: 'thor', sessionId: 's1' };
    budget.recordRun({ ...base, totalCostUsd: 2 });
    expect(budget.recordRun({ ...base, totalCostUsd: 1 })).toBe(0);
    expect(store.lastSessionCost('s1')).toBe(2);
  });

  it("yesterday's spend does not count", () => {
    spend('other', 19, new Date(2026, 10, 25, 23, 59, 0));
    expect(budget.check()).toEqual({ ok: true, maxBudgetUsd: 20 });
  });

  it('summary reports today and month-to-date', () => {
    spend('a', 1, NOW);
    spend('a', 2, new Date(2026, 10, 3, 12));
    spend('a', 4, new Date(2026, 9, 31, 12));
    expect(budget.summary()).toEqual({ todayUsd: 1, monthUsd: 3 });
  });
});
