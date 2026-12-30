import { describe, it, expect } from 'vitest';
import { columnOf, NORN_OF, positionBetween } from '../../src/well/types.ts';
import type { Column } from '../../src/well/types.ts';
import type { Task, TaskState, EitriReport, Verdict } from '../../src/tasks/types.ts';

const report: EitriReport = { summary: 's', filesChanged: [], testsRun: 't', testsPassed: true, concerns: [] };
const verdict: Verdict = { verdict: 'fix', summary: 's', findings: [] };
type Shape = Pick<Task, 'state' | 'pausedFrom' | 'lastVerdict' | 'lastReport'>;
const t = (state: TaskState, extra: Partial<Shape> = {}): Shape => ({ state, ...extra });

describe('columnOf', () => {
  it('maps every state', () => {
    const cases: Array<[Shape, Column, boolean]> = [
      [t('refining'), 'mimir', false],
      [t('refinement_review'), 'mimir', true],
      [t('queued'), 'queued', false],
      [t('building'), 'eitri', false],
      [t('reviewing'), 'forseti', false],
      [t('approved'), 'awaiting_merge', false],
      [t('merged'), 'done', false],
      [t('discarded'), 'discarded', false],
      [t('closed'), 'closed', false],
      [t('paused_budget', { pausedFrom: 'building' }), 'eitri', false],
      [t('paused_budget', { pausedFrom: 'refining' }), 'mimir', false],
      [t('paused_budget', { pausedFrom: 'reviewing' }), 'forseti', false],
      [t('awaiting_decision', { lastVerdict: verdict, lastReport: report }), 'forseti', true],
      [t('awaiting_decision', { lastReport: report }), 'eitri', true],
      [t('awaiting_decision'), 'mimir', true],
    ];
    for (const [task, column, needsYou] of cases) expect(columnOf(task), task.state).toEqual({ column, needsYou });
  });
});

describe('NORN_OF', () => {
  it('groups columns', () => {
    expect(NORN_OF.backlog).toBe('skuld');
    for (const c of ['mimir', 'queued', 'eitri', 'forseti', 'awaiting_merge'] as const) expect(NORN_OF[c]).toBe('verdandi');
    for (const c of ['done', 'discarded', 'closed'] as const) expect(NORN_OF[c]).toBe('urd');
  });
});

describe('positionBetween', () => {
  it('steps from neighbours or takes the midpoint', () => {
    expect(positionBetween()).toBe(1024);
    expect(positionBetween(1024)).toBe(2048);
    expect(positionBetween(undefined, 1024)).toBe(0);
    expect(positionBetween(1024, 2048)).toBe(1536);
  });
});
