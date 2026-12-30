// Rows written while the agents were called Saga and Thor still read back with the current names.
import { describe, it, expect, beforeEach } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../src/db/db.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import { buildDialogue } from '../../src/tasks/dialogue.ts';
import { currentTask } from '../../src/tasks/legacyNames.ts';
import type { Task, TransitionWithPayload } from '../../src/tasks/types.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const oldRefined = { title: 'T', goal: 'G', context: 'C', acceptanceCriteria: ['a'], outOfScope: [], notesForThor: 'ask thor about the saga' };
const oldVerdict = {
  verdict: 'fix', summary: 'thor should fix it', findings: [{ severity: 'major', explanation: 'thor forgot saga' }],
  escalation: { fixable: true, recommendation: 'thor', explanation: 'send to thor, not saga' },
};
const oldTask = {
  id: 'old', repo: 'o/r', state: 'awaiting_decision', source: { kind: 'prompt' }, fixRound: 2, handoffCount: 1,
  sessions: { saga: 'sess-saga', thor: 'sess-thor', forseti: 'sess-f' },
  refined: oldRefined,
  lastVerdict: oldVerdict,
  ownerFindings: oldVerdict,
  decisionReason: 'thor_blocked',
  ownerNotes: 'thor, please ask saga',
  conversation: [
    { role: 'owner', text: 'tell saga about thor', ts: 'a' },
    { role: 'saga', reply: { findings: 'saga found thor', questions: ['thor?'], refinedTask: oldRefined }, ts: 'b' },
    { role: 'saga', reply: { findings: 'no task', questions: [] }, ts: 'c' },
    { role: 'report', report: { from: 'thor', reason: 'thor_blocked', happened: 'thor failed', tried: ['saga'], blocking: 'thor', recommendation: 'saga', recommendationReason: 'saga knows' }, ts: 'd' },
    { role: 'report', report: { from: 'forseti', reason: 'fix_cap_reached', happened: 'h', tried: [], blocking: 'b', recommendation: 'thor', recommendationReason: 'r' }, ts: 'e' },
  ],
  createdAt: NOW, updatedAt: NOW,
};

describe('old Saga / Thor values in stored tasks', () => {
  let db: DatabaseSync;
  let store: TaskStore;
  beforeEach(() => { db = openDb(':memory:'); store = new TaskStore(db); });
  const insertRaw = (t: unknown) => {
    const { id, state, updatedAt } = t as { id: string; state: string; updatedAt: string };
    db.prepare('INSERT INTO tasks (id, json, state, updated_at) VALUES (?, ?, ?, ?)').run(id, JSON.stringify(t), state, updatedAt);
  };

  it('parseTask maps the enum values and keys, and leaves every free-text field alone', () => {
    insertRaw(oldTask);
    const t = store.get('old')!;
    expect(t.sessions).toEqual({ mimir: 'sess-saga', eitri: 'sess-thor', forseti: 'sess-f' });
    expect(t.decisionReason).toBe('eitri_blocked');
    expect(t.refined).toEqual({ title: 'T', goal: 'G', context: 'C', acceptanceCriteria: ['a'], outOfScope: [], notesForEitri: 'ask thor about the saga' });
    expect(t.refined).not.toHaveProperty('notesForThor');
    const verdict = { ...oldVerdict, escalation: { ...oldVerdict.escalation, recommendation: 'eitri' } };
    expect(t.lastVerdict).toEqual(verdict);
    expect(t.ownerFindings).toEqual(verdict);
    expect(t.ownerNotes).toBe('thor, please ask saga');
    const refinedNow = { ...oldRefined, notesForEitri: oldRefined.notesForThor } as Record<string, unknown>;
    delete refinedNow.notesForThor;
    expect(t.conversation).toEqual([
      { role: 'owner', text: 'tell saga about thor', ts: 'a' },
      { role: 'mimir', reply: { findings: 'saga found thor', questions: ['thor?'], refinedTask: refinedNow }, ts: 'b' },
      { role: 'mimir', reply: { findings: 'no task', questions: [] }, ts: 'c' },
      { role: 'report', report: { from: 'eitri', reason: 'eitri_blocked', happened: 'thor failed', tried: ['saga'], blocking: 'thor', recommendation: 'mimir', recommendationReason: 'saga knows' }, ts: 'd' },
      { role: 'report', report: { from: 'forseti', reason: 'fix_cap_reached', happened: 'h', tried: [], blocking: 'b', recommendation: 'eitri', recommendationReason: 'r' }, ts: 'e' },
    ]);
  });

  it('every read path maps: list, page and the queue', () => {
    insertRaw({ ...oldTask, id: 'q', state: 'queued', sessions: { thor: 'x' } });
    expect(store.list().map((t) => t.sessions)).toEqual([{ eitri: 'x' }]);
    expect(store.page({ limit: 5 }).items[0]!.sessions).toEqual({ eitri: 'x' });
    expect(store.nextQueued()!.sessions).toEqual({ eitri: 'x' });
  });

  it('maps nothing in current tasks, and a current key wins over an old one', () => {
    const current = { ...oldTask, sessions: { mimir: 'new', saga: 'old' }, conversation: [], refined: undefined, lastVerdict: undefined, ownerFindings: undefined, decisionReason: 'tests_failed' };
    expect(currentTask(current).sessions).toEqual({ mimir: 'new' });
    const again = currentTask(currentTask(oldTask));
    expect(again).toEqual(currentTask(oldTask));
  });

  it('transitions read back with the new event names and owner choices', () => {
    const t = { ...oldTask, state: 'refining' } as unknown as Task;
    insertRaw(t);
    const add = db.prepare('INSERT INTO transitions (task_id, ts, event, from_state, to_state, payload) VALUES (?, ?, ?, ?, ?, ?)');
    add.run('old', NOW, 'saga_replied', 'refining', 'refinement_review', JSON.stringify({ type: 'saga_replied', reply: { findings: 'f', questions: [], refinedTask: oldRefined } }));
    add.run('old', NOW, 'thor_dispatched', 'queued', 'building', JSON.stringify({ type: 'thor_dispatched' }));
    add.run('old', NOW, 'thor_finished', 'building', 'reviewing', JSON.stringify({ type: 'thor_finished', report: { summary: 'thor did it' } }));
    add.run('old', NOW, 'forseti_verdict', 'reviewing', 'awaiting_decision', JSON.stringify({ type: 'forseti_verdict', verdict: oldVerdict }));
    add.run('old', NOW, 'owner_decision', 'awaiting_decision', 'building', JSON.stringify({ type: 'owner_decision', choice: 'thor', notes: 'thor, go' }));
    add.run('old', NOW, 'owner_decision', 'awaiting_decision', 'refining', JSON.stringify({ type: 'owner_decision', choice: 'saga' }));
    add.run('old', NOW, 'owner_decision', 'awaiting_decision', 'discarded', JSON.stringify({ type: 'owner_decision', choice: 'discard' }));
    add.run('old', NOW, 'handoff', 'refinement_review', 'queued', null);

    const rows = store.transitions('old');
    expect(rows.map((r) => r.event)).toEqual(['mimir_replied', 'eitri_dispatched', 'eitri_finished', 'forseti_verdict', 'owner_decision', 'owner_decision', 'owner_decision', 'handoff']);
    expect((rows[0]!.payload as { reply: { refinedTask: { notesForEitri: string } } }).reply.refinedTask.notesForEitri).toBe('ask thor about the saga');
    expect((rows[3]!.payload as { verdict: { escalation: { recommendation: string } } }).verdict.escalation.recommendation).toBe('eitri');
    expect(rows.slice(4, 7).map((r) => (r.payload as { choice: string }).choice)).toEqual(['eitri', 'mimir', 'discard']);
    expect((rows[4]!.payload as { notes: string }).notes).toBe('thor, go');
    expect(rows[7]!.payload).toBeUndefined();
  });

  it('buildDialogue reads old event names and choices from transitions it is handed directly', () => {
    const tr = (event: string, payload?: unknown): TransitionWithPayload =>
      ({ ts: NOW, event, fromState: null, toState: 'x', ...(payload === undefined ? {} : { payload }) });
    const entries = buildDialogue(currentTask(oldTask), [
      tr('saga_replied', { type: 'saga_replied', reply: { findings: 'Found it.', questions: ['Which?'], refinedTask: oldRefined } }),
      tr('handoff'),
      tr('thor_dispatched', { type: 'thor_dispatched' }),
      tr('thor_finished', { type: 'thor_finished', report: { summary: 'Built', filesChanged: [], testsRun: '', testsPassed: true, concerns: [] } }),
      tr('owner_decision', { type: 'owner_decision', choice: 'thor' }),
      tr('owner_decision', { type: 'owner_decision', choice: 'saga', notes: 'again' }),
    ]);
    expect(entries.map((e) => [e.kind, e.from, e.to])).toEqual([
      ['mimir_replied', 'mimir', 'owner'],
      ['handoff', 'mimir', 'eitri'],
      ['eitri_finished', 'eitri', 'forseti'],
      ['owner_decision', 'owner', 'eitri'],
      ['owner_decision', 'owner', 'mimir'],
    ]);
    expect(entries[1]!.body).toContain('Notes: ask thor about the saga');
    expect(entries[3]!.title).toBe('Sent to Eitri');
    expect(entries[4]).toMatchObject({ title: 'Sent back to Mímir', body: 'again' });
  });
});
