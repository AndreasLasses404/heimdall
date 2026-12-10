import { describe, it, expect } from 'vitest';
import { moveFor, nextTarget, moveConfirm } from '../../src/well/moves.ts';
import type { Dragged } from '../../src/well/moves.ts';
import type { BoardItem } from '../../src/well/board.ts';

const card: Dragged = { kind: 'card', id: 'c1', title: 'Card', column: 'backlog' };
const task = (state: BoardItem['state'], column: BoardItem['column'], hasRefined = false): Dragged =>
  ({ kind: 'task', id: 't1', title: 'Task', column, state, hasRefined });

describe('moveFor', () => {
  it('a backlog card can only go to Mímir', () => {
    expect(moveFor(card, 'saga')).toEqual({ action: 'send_to_saga', cardId: 'c1' });
    for (const c of ['queued', 'thor', 'forseti', 'awaiting_merge', 'done'] as const) expect(moveFor(card, c), c).toBeUndefined();
  });

  it("Mímir's proposal hands off to Eitri or the queue, only once there is a refined task", () => {
    expect(moveFor(task('refinement_review', 'saga', true), 'thor')).toEqual({ action: 'handoff', taskId: 't1' });
    expect(moveFor(task('refinement_review', 'saga', true), 'queued')).toEqual({ action: 'handoff', taskId: 't1' });
    expect(moveFor(task('refinement_review', 'saga', false), 'thor')).toBeUndefined();
    expect(moveFor(task('refinement_review', 'saga', true), 'forseti')).toBeUndefined();
  });

  it('a task waiting for you resumes with Mímir, or with Eitri when it has a refined task', () => {
    expect(moveFor(task('awaiting_decision', 'forseti', true), 'saga')).toEqual({ action: 'decision', taskId: 't1', choice: 'saga' });
    expect(moveFor(task('awaiting_decision', 'forseti', true), 'thor')).toEqual({ action: 'decision', taskId: 't1', choice: 'thor' });
    expect(moveFor(task('awaiting_decision', 'thor', true), 'queued')).toEqual({ action: 'decision', taskId: 't1', choice: 'thor' });
    expect(moveFor(task('awaiting_decision', 'saga', false), 'thor')).toBeUndefined();
    expect(moveFor(task('awaiting_decision', 'saga', false), 'saga')).toEqual({ action: 'decision', taskId: 't1', choice: 'saga' });
  });

  it('running, queued, approved, done and budget-paused tasks cannot be moved to another agent', () => {
    for (const [state, column] of [['refining', 'saga'], ['building', 'thor'], ['reviewing', 'forseti'], ['queued', 'queued'],
      ['approved', 'awaiting_merge'], ['merged', 'done'], ['paused_budget', 'thor']] as const) {
      for (const target of ['backlog', 'saga', 'queued', 'thor', 'forseti', 'awaiting_merge', 'done'] as const) {
        expect(moveFor(task(state, column, true), target), `${state} → ${target}`).toBeUndefined();
      }
    }
  });
});

describe('nextTarget', () => {
  it('finds the nearest column in that direction that takes the card', () => {
    expect(nextTarget(card, 1)).toBe('saga');
    expect(nextTarget(card, -1)).toBeUndefined();
    expect(nextTarget(task('refinement_review', 'saga', true), 1)).toBe('queued');
    expect(nextTarget(task('awaiting_decision', 'forseti', true), -1)).toBe('thor');
    expect(nextTarget(task('awaiting_decision', 'thor', true), -1)).toBe('queued');
    expect(nextTarget(task('awaiting_decision', 'thor', false), -1)).toBe('saga');
    expect(nextTarget(task('building', 'thor'), 1)).toBeUndefined();
  });
});

describe('moveConfirm', () => {
  it('names the card and says the move starts a run on Pro usage', () => {
    expect(moveConfirm({ action: 'send_to_saga', cardId: 'c1' }, 'Card')).toBe('Send “Card” to Mímir? This starts a Mímir run on your Pro usage.');
    expect(moveConfirm({ action: 'handoff', taskId: 't1' }, 'Task')).toBe('Hand “Task” to Eitri? This queues an Eitri run on your Pro usage.');
    expect(moveConfirm({ action: 'decision', taskId: 't1', choice: 'saga' }, 'Task')).toBe('Send “Task” back to Mímir? This starts a Mímir run on your Pro usage.');
    expect(moveConfirm({ action: 'decision', taskId: 't1', choice: 'thor' }, 'Task')).toBe('Send “Task” to Eitri? This queues an Eitri run on your Pro usage.');
  });
});
