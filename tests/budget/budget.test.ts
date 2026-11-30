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
    budget = new Budget(store, { taskUsd: 5, dailyUsd: 20 }, () => NOW);
  });

  it('reads caps through a getter, so changed caps apply to the next check', () => {
    let caps = { taskUsd: 5, dailyUsd: 20 };
    const live = new Budget(store, () => caps, () => NOW);
    spend('t1', 3);
    expect(live.check('t2')).toEqual({ ok: true, maxBudgetUsd: 5 });
    caps = { taskUsd: 5, dailyUsd: 2 };
    expect(live.check('t2')).toEqual({ ok: false, reason: 'daily_cap' });
  });

  it('recordEstimate_ThenResumedSessionReports_OnlyChargesTheRemainder', () => {
    budget.recordRun({ taskId: 't', runId: 'r1', agent: 'thor', sessionId: 's', totalCostUsd: 1 });
    budget.recordEstimate({ taskId: 't', runId: 'r2', agent: 'thor', sessionId: 's', usd: 0.5 });
    expect(store.taskSpend('t')).toBeCloseTo(1.5);
    expect(store.taskSpendEstimated('t')).toBe(true);
    // The resumed run's reported total covers r1, the aborted r2 and its own spend.
    budget.recordRun({ taskId: 't', runId: 'r3', agent: 'thor', sessionId: 's', totalCostUsd: 2.25 });
    expect(store.taskSpend('t')).toBeCloseTo(2.25);
    expect(budget.check('t')).toEqual({ ok: true, maxBudgetUsd: expect.closeTo(2.75) });
  });

  it('fresh task gets min(task, daily)', () => {
    expect(budget.check('t1')).toEqual({ ok: true, maxBudgetUsd: 5 });
  });

  it('daily cap binds', () => {
    spend('other', 18);
    expect(budget.check('t1')).toEqual({ ok: true, maxBudgetUsd: 2 });
  });

  it('exhausted daily cap blocks the run', () => {
    spend('other', 20);
    expect(budget.check('t1')).toEqual({ ok: false, reason: 'daily_cap' });
  });

  it('exhausted task cap blocks the run', () => {
    spend('t1', 5);
    expect(budget.check('t1')).toEqual({ ok: false, reason: 'task_cap' });
  });

  it('task_cap takes precedence when both are exhausted', () => {
    spend('t1', 25);
    expect(budget.check('t1')).toEqual({ ok: false, reason: 'task_cap' });
  });

  it('raiseTask lifts the task cap', () => {
    spend('t1', 5);
    budget.raiseTask('t1', 3);
    expect(budget.check('t1')).toEqual({ ok: true, maxBudgetUsd: 3 });
    budget.raiseTask('t1', 1);
    expect(budget.check('t1')).toEqual({ ok: true, maxBudgetUsd: 4 });
  });

  it('raiseDaily lifts today only', () => {
    spend('other', 20);
    budget.raiseDaily(4);
    expect(budget.check('t1')).toEqual({ ok: true, maxBudgetUsd: 4 });
    const tomorrow = new Budget(store, { taskUsd: 5, dailyUsd: 20 }, () => new Date(2026, 10, 27, 9, 0, 0));
    expect(tomorrow.check('t1')).toEqual({ ok: true, maxBudgetUsd: 5 });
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
    expect(budget.check('t1')).toEqual({ ok: true, maxBudgetUsd: 5 });
  });

  describe('reservations', () => {
    const grant = (id: string) => {
      const r = budget.reserve(id);
      if (!r.ok) throw new Error(`refused: ${r.reason}`);
      return r;
    };

    it('shares the daily headroom between open reservations, and a release gives it back', () => {
      spend('other', 12);
      const a = grant('A');
      expect(a.maxBudgetUsd).toBe(5);
      expect(grant('B').maxBudgetUsd).toBe(3);
      expect(budget.reserve('C')).toEqual({ ok: false, reason: 'daily_cap' });
      a.release();
      expect(grant('C').maxBudgetUsd).toBe(5);
    });

    it('after release and recording, the next grant reflects only recorded spend', () => {
      const a = grant('A');
      expect(a.maxBudgetUsd).toBe(5);
      budget.recordRun({ taskId: 'A', runId: 'r1', agent: 'thor', sessionId: 's', totalCostUsd: 2 });
      a.release();
      expect(grant('B')).toMatchObject({ maxBudgetUsd: 5 });
      expect(budget.check('A')).toEqual({ ok: true, maxBudgetUsd: expect.closeTo(3) });
      expect(budget.summary().todayUsd).toBeCloseTo(2);
    });

    it('two reservations for one task never exceed the task headroom; task_cap wins over daily_cap', () => {
      spend('A', 1);
      expect(grant('A').maxBudgetUsd).toBe(4);
      expect(budget.reserve('A')).toEqual({ ok: false, reason: 'task_cap' });
      spend('other', 20);
      expect(budget.reserve('A')).toEqual({ ok: false, reason: 'task_cap' });
    });

    it('release is idempotent and unknown ids are ignored', () => {
      spend('other', 10); // 10 of daily headroom left
      const a = grant('A');
      const b = grant('B');
      expect([a.maxBudgetUsd, b.maxBudgetUsd]).toEqual([5, 5]);
      a.release();
      a.release();
      budget.release('nope');
      expect(grant('C').maxBudgetUsd).toBe(5); // b still holds its 5: a's was freed once, not twice
      expect(budget.reserve('D')).toEqual({ ok: false, reason: 'daily_cap' });
    });

    it('check() previews without reserving', () => {
      spend('other', 17);
      expect(budget.check('A')).toEqual({ ok: true, maxBudgetUsd: 3 });
      expect(budget.check('A')).toEqual({ ok: true, maxBudgetUsd: 3 });
      grant('A');
      expect(budget.check('B')).toEqual({ ok: false, reason: 'daily_cap' });
    });
  });

  it('summary reports today and month-to-date', () => {
    spend('a', 1, NOW);
    spend('a', 2, new Date(2026, 10, 3, 12));
    spend('a', 4, new Date(2026, 9, 31, 12));
    expect(budget.summary()).toEqual({ todayUsd: 1, monthUsd: 3 });
  });
});
