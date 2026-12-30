import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../../src/db/db.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import { Budget } from '../../src/budget/budget.ts';

const NOW = new Date(2026, 10, 26, 15, 0, 0);

describe('Budget', () => {
  let store: TaskStore;
  let budget: Budget;
  const spend = (taskId: string, usd: number, ts: Date = NOW) =>
    store.recordCost({ taskId, runId: 'r', agent: 'eitri', usd, ts: ts.toISOString() });

  beforeEach(() => {
    store = new TaskStore(openDb(':memory:'));
    budget = new Budget(store, () => NOW);
  });

  it('recordEstimate_ThenResumedSessionReports_OnlyChargesTheRemainder', () => {
    budget.recordRun({ taskId: 't', runId: 'r1', agent: 'eitri', sessionId: 's', totalCostUsd: 1 });
    budget.recordEstimate({ taskId: 't', runId: 'r2', agent: 'eitri', sessionId: 's', usd: 0.5 });
    expect(store.taskSpend('t')).toBeCloseTo(1.5);
    expect(store.taskSpendEstimated('t')).toBe(true);
    // The resumed run's reported total covers r1, the aborted r2 and its own spend.
    budget.recordRun({ taskId: 't', runId: 'r3', agent: 'eitri', sessionId: 's', totalCostUsd: 2.25 });
    expect(store.taskSpend('t')).toBeCloseTo(2.25);
  });

  it('recordRun records the delta for a resumed session', () => {
    const base = { taskId: 't1', runId: 'r1', agent: 'eitri', sessionId: 's1' };
    expect(budget.recordRun({ ...base, totalCostUsd: 1.2 })).toBeCloseTo(1.2);
    expect(budget.recordRun({ ...base, runId: 'r2', totalCostUsd: 2.0 })).toBeCloseTo(0.8);
    expect(store.taskSpend('t1')).toBeCloseTo(2.0);
  });

  it('recordRun floors a lower total at 0 and keeps the higher session total', () => {
    const base = { taskId: 't1', runId: 'r1', agent: 'eitri', sessionId: 's1' };
    budget.recordRun({ ...base, totalCostUsd: 2 });
    expect(budget.recordRun({ ...base, totalCostUsd: 1 })).toBe(0);
    expect(store.lastSessionCost('s1')).toBe(2);
  });

  it('summary reports today and month-to-date', () => {
    spend('a', 1, NOW);
    spend('a', 2, new Date(2026, 10, 3, 12));
    spend('a', 4, new Date(2026, 9, 31, 12));
    expect(budget.summary()).toEqual({ todayUsd: 1, monthUsd: 3 });
  });
});
