import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../../src/db/db.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import type { Task } from '../../src/tasks/types.ts';

const NOW = '2026-01-01T00:00:00.000Z';

function mk(id: string, extra: Partial<Task> = {}): Task {
  return {
    id, repo: 'o/r', state: 'refining', source: { kind: 'prompt' }, fixRound: 0,
    sessions: {}, handoffCount: 0, conversation: [], createdAt: NOW, updatedAt: NOW, ...extra,
  };
}

describe('TaskStore', () => {
  let store: TaskStore;
  beforeEach(() => { store = new TaskStore(openDb(':memory:')); });

  it('insert/get roundtrip preserves nested fields', () => {
    const t = mk('a', {
      source: { kind: 'issue', issueNumber: 7 }, ownerNotes: 'n', sessions: { mimir: 's1' },
      refined: { title: 't', goal: 'g', context: 'c', acceptanceCriteria: ['x', 'y'], outOfScope: [], notesForEitri: '' },
      lastVerdict: { verdict: 'fix', summary: 's', findings: [{ severity: 'major', explanation: 'e', line: 3 }] },
    });
    store.insert(t);
    expect(store.get('a')).toEqual(t);
    expect(store.get('missing')).toBeUndefined();
  });

  it('save appends transition with from/to state', () => {
    const t = mk('a');
    store.insert(t);
    store.save(t, { type: 'created' });
    const next = { ...t, state: 'refinement_review' as const, updatedAt: '2026-01-02T00:00:00.000Z' };
    store.save(next, { type: 'handoff' });
    expect(store.get('a')?.state).toBe('refinement_review');
    const tr = store.transitions('a');
    expect(tr).toHaveLength(2);
    expect(tr[0]).toMatchObject({ event: 'created', fromState: null, toState: 'refining' });
    expect(tr[1]).toMatchObject({ event: 'handoff', fromState: 'refining', toState: 'refinement_review' });
  });

  it('save stores the event payload without sessionId; created and payload-less events store none', () => {
    const t = mk('a');
    store.save(t, { type: 'created' });
    store.save({ ...t, updatedAt: '2026-01-02T00:00:00.000Z' }, { type: 'owner_message', text: 'hi' });
    const verdict = { verdict: 'fix' as const, summary: 's', findings: [] };
    store.save({ ...t, updatedAt: '2026-01-03T00:00:00.000Z' }, { type: 'forseti_verdict', verdict, sessionId: 'SECRET-SESSION' });
    store.save({ ...t, updatedAt: '2026-01-04T00:00:00.000Z' }, { type: 'handoff' });
    const tr = store.transitions('a');
    expect(tr[0]!.payload).toBeUndefined();
    expect(tr[1]!.payload).toEqual({ type: 'owner_message', text: 'hi' });
    expect(tr[2]!.payload).toEqual({ type: 'forseti_verdict', verdict });
    expect(JSON.stringify(tr)).not.toContain('SECRET-SESSION');
    expect(tr[3]!.payload).toEqual({ type: 'handoff' });
  });

  it('transitions reads a null or garbled payload as undefined (rows from before payloads were stored)', () => {
    const db = openDb(':memory:');
    const s = new TaskStore(db);
    db.prepare('INSERT INTO transitions (task_id, ts, event, from_state, to_state, payload) VALUES (?, ?, ?, ?, ?, ?)')
      .run('a', NOW, 'handoff', 'refining', 'queued', '{not json');
    db.prepare('INSERT INTO transitions (task_id, ts, event, from_state, to_state) VALUES (?, ?, ?, ?, ?)')
      .run('a', NOW, 'handoff', 'refining', 'queued');
    expect(s.transitions('a').map((r) => r.payload)).toEqual([undefined, undefined]);
  });

  it('update rewrites the row without appending a transition', () => {
    const t = mk('a');
    store.save(t, { type: 'created' });
    store.update({ ...t, branch: 'heimdall/1-x', prNumber: 3 });
    expect(store.get('a')).toMatchObject({ branch: 'heimdall/1-x', prNumber: 3, state: 'refining' });
    expect(store.transitions('a')).toHaveLength(1);
    expect(() => store.update(mk('missing'))).toThrow(/unknown task/);
  });

  it('list filters by state', () => {
    store.insert(mk('a'));
    store.insert(mk('b', { state: 'queued' }));
    store.insert(mk('c', { state: 'merged' }));
    expect(store.list().map((t) => t.id).sort()).toEqual(['a', 'b', 'c']);
    expect(store.list({ states: ['queued', 'merged'] }).map((t) => t.id).sort()).toEqual(['b', 'c']);
    expect(store.list({ states: [] })).toEqual([]);
  });

  it('appendStream assigns seq 1,2,3 per run and stream(afterSeq) returns only later', () => {
    const ev = (runId: string) => ({ taskId: 'a', runId, agent: 'eitri' as const, ts: NOW, kind: 'text' as const, payload: { n: 1 } });
    expect([1, 2, 3].map(() => store.appendStream(ev('r1')).seq)).toEqual([1, 2, 3]);
    expect(store.appendStream(ev('r2')).seq).toBe(1);
    expect(store.stream('a', { runId: 'r1', afterSeq: 1 }).map((e) => e.seq)).toEqual([2, 3]);
    expect(store.stream('a', { runId: 'r1' })[0].payload).toEqual({ n: 1 });
    expect(store.stream('a')).toHaveLength(4);
  });

  it('taskSpend sums costs per task', () => {
    store.recordCost({ taskId: 'a', runId: 'r', agent: 'eitri', usd: 1.5, ts: NOW });
    store.recordCost({ taskId: 'a', runId: 'r', agent: 'mimir', usd: 0.25, ts: NOW });
    store.recordCost({ taskId: 'b', runId: 'r', agent: 'eitri', usd: 9, ts: NOW });
    expect(store.taskSpend('a')).toBe(1.75);
    expect(store.taskSpend('none')).toBe(0);
  });

  it('taskSpendEstimated is true only when the task has an estimated cost row', () => {
    store.recordCost({ taskId: 'a', runId: 'r', agent: 'eitri', usd: 1, ts: NOW });
    expect(store.taskSpendEstimated('a')).toBe(false);
    store.recordCost({ taskId: 'a', runId: 'r2', agent: 'eitri', usd: 0.5, ts: NOW, estimated: true });
    expect(store.taskSpendEstimated('a')).toBe(true);
    expect(store.taskSpend('a')).toBe(1.5);
    expect(store.taskSpendEstimated('b')).toBe(false);
  });

  it('spendSince excludes earlier costs', () => {
    store.recordCost({ taskId: 'a', runId: 'r', agent: 'eitri', usd: 1, ts: '2026-01-01T00:00:00.000Z' });
    store.recordCost({ taskId: 'a', runId: 'r', agent: 'eitri', usd: 2, ts: '2026-01-03T00:00:00.000Z' });
    expect(store.spendSince('2026-01-02T00:00:00.000Z')).toBe(2);
  });

  it('nextQueued is undefined when nothing is queued', () => {
    store.insert(mk('a'));
    expect(store.nextQueued()).toBeUndefined();
  });

  it('enqueue front puts task before existing queue; nextQueued returns it', () => {
    store.insert(mk('a', { state: 'queued' }));
    store.insert(mk('b', { state: 'queued' }));
    store.insert(mk('c', { state: 'queued' }));
    store.enqueue('a', false);
    store.enqueue('b', false);
    expect(store.nextQueued()?.id).toBe('a');
    store.enqueue('c', true);
    expect(store.nextQueued()?.id).toBe('c');
    expect(store.get('c')?.queuePosition).toBeLessThan(store.get('a')!.queuePosition!);
  });

  it('session cost roundtrip', () => {
    expect(store.lastSessionCost('s')).toBe(0);
    store.setSessionCost('s', 1.2);
    store.setSessionCost('s', 3.4);
    expect(store.lastSessionCost('s')).toBe(3.4);
  });

  it('tasks stored without conversation read back with an empty one', () => {
    const { conversation: _c, ...legacy } = mk('old');
    store.insert(legacy as Task);
    expect(store.get('old')!.conversation).toEqual([]);
    expect(store.list()[0]!.conversation).toEqual([]);
  });

  it('page pages newest first and filters by states and repo', () => {
    for (const [id, state, repo] of [['a', 'merged', 'o/r'], ['b', 'refining', 'o/r'], ['c', 'merged', 'o/s'], ['d', 'merged', 'o/r']] as const) {
      store.insert(mk(id, { state, repo }));
    }
    const p1 = store.page({ limit: 2 });
    expect(p1.items.map((t) => t.id)).toEqual(['d', 'c']);
    expect(store.page({ limit: 2, cursor: p1.nextCursor }).items.map((t) => t.id)).toEqual(['b', 'a']);
    expect(store.page({ limit: 2, cursor: p1.nextCursor }).nextCursor).toBeUndefined();
    expect(store.page({ limit: 50, states: ['merged'], repo: 'o/r' }).items.map((t) => t.id)).toEqual(['d', 'a']);
    expect(store.page({ limit: 50, states: [] }).items).toEqual([]);
    expect(store.count({ states: ['merged'] })).toBe(3);
    expect(store.count({ states: ['merged'], repo: 'o/s' })).toBe(1);
  });
});
