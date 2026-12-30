import { describe, it, expect, beforeEach } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../src/db/db.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import { CardStore } from '../../src/well/cardStore.ts';
import { buildBoard, buildBoardItem } from '../../src/well/board.ts';
import type { RefinedTask, Task, TaskState } from '../../src/tasks/types.ts';

const NOW = '2026-11-29T00:00:00.000Z';
const refined: RefinedTask = { title: 'Refined', goal: 'g', context: 'c', acceptanceCriteria: [], outOfScope: [], notesForEitri: '' };
const mk = (id: string, state: TaskState, extra: Partial<Task> = {}): Task => ({
  id, repo: 'o/r', state, source: { kind: 'prompt' }, fixRound: 0, sessions: {}, handoffCount: 0,
  conversation: [], createdAt: NOW, updatedAt: NOW, ...extra,
});

describe('buildBoardItem', () => {
  it('titles: refined title, then card title, then repo', () => {
    const card = { id: 'c1', repo: 'o/r', title: 'Card', notes: '', position: 1, origin: 'ui' as const, createdAt: NOW, updatedAt: NOW };
    expect(buildBoardItem(mk('t', 'refining', { refined }), card, 0).title).toBe('Refined');
    expect(buildBoardItem(mk('t', 'refining'), card, 0)).toMatchObject({ title: 'Card', cardId: 'c1' });
    expect(buildBoardItem(mk('t', 'refining'), undefined, 1.5)).toEqual({
      taskId: 't', repo: 'o/r', title: 'o/r', state: 'refining', column: 'mimir', needsYou: false, spend: 1.5, hasRefined: false,
    });
  });

  it('says whether Mímir proposed a refined task, and carries the queue position', () => {
    expect(buildBoardItem(mk('t', 'refinement_review', { refined }), undefined, 0).hasRefined).toBe(true);
    expect(buildBoardItem(mk('t', 'queued', { refined, queuePosition: 3 }), undefined, 0)).toMatchObject({ queuePosition: 3 });
    expect(buildBoardItem(mk('t', 'building'), undefined, 0)).not.toHaveProperty('queuePosition');
  });
});

describe('buildBoard', () => {
  let db: DatabaseSync;
  let tasks: TaskStore;
  let cards: CardStore;
  beforeEach(() => {
    db = openDb(':memory:');
    tasks = new TaskStore(db);
    cards = new CardStore(db, () => ['o/r', 'o/s'], () => NOW);
  });

  it('places cards and tasks in skuld, verdandi and urd', () => {
    cards.add({ repo: 'o/r', title: 'Backlog card' }, 'ui');
    const linked = cards.add({ repo: 'o/r', title: 'Linked' }, 'ui');
    tasks.insert(mk('t-mimir', 'refinement_review'));
    cards.linkTask(linked.id, 't-mimir');
    tasks.insert(mk('t-eitri', 'building'));
    tasks.insert(mk('t-merge', 'approved'));
    tasks.insert(mk('t-done', 'merged'));
    tasks.insert(mk('t-disc', 'discarded'));
    tasks.insert(mk('t-closed', 'closed'));
    tasks.insert(mk('t-disc2', 'discarded'));
    const b = buildBoard({ tasks, cards }, {});
    expect(b.skuld.items.map((c) => c.title)).toEqual(['Backlog card']);
    expect(b.verdandi.items.map((i) => [i.taskId, i.column, i.needsYou])).toEqual([
      ['t-merge', 'awaiting_merge', false], ['t-eitri', 'eitri', false], ['t-mimir', 'mimir', true],
    ]);
    expect(b.verdandi.items.find((i) => i.taskId === 't-mimir')).toMatchObject({ title: 'Linked', cardId: linked.id });
    expect(b.urd.items.map((i) => [i.taskId, i.column])).toEqual([['t-done', 'done']]);
    expect(b.urd.collapsed).toEqual({ discarded: 2, closed: 1 });
  });

  it('board shows a card whose task is missing as Skuld', () => {
    const c = cards.add({ repo: 'o/r', title: 'Orphan' }, 'ui');
    cards.linkTask(c.id, 'no-such-task');
    expect(buildBoard({ tasks, cards }, {}).skuld.items.map((x) => x.title)).toEqual(['Orphan']);
  });

  it('each section pages with its own cursor', () => {
    for (let i = 0; i < 3; i++) cards.add({ repo: 'o/r', title: `c${i}` }, 'ui');
    for (let i = 0; i < 3; i++) tasks.insert(mk(`v${i}`, 'queued'));
    for (let i = 0; i < 3; i++) tasks.insert(mk(`u${i}`, 'merged'));
    const p1 = buildBoard({ tasks, cards }, { limit: 2 });
    expect([p1.skuld.items.length, p1.verdandi.items.length, p1.urd.items.length]).toEqual([2, 2, 2]);
    const p2 = buildBoard({ tasks, cards }, {
      limit: 2, skuldCursor: p1.skuld.nextCursor, verdandiCursor: p1.verdandi.nextCursor, urdCursor: p1.urd.nextCursor,
    });
    expect([p2.skuld.items.length, p2.verdandi.items.length, p2.urd.items.length]).toEqual([1, 1, 1]);
    expect(p2.urd.nextCursor).toBeUndefined();
  });

  it('the repo filter applies to all three sections', () => {
    cards.add({ repo: 'o/s', title: 'S card' }, 'ui');
    cards.add({ repo: 'o/r', title: 'R card' }, 'ui');
    tasks.insert(mk('s-v', 'building', { repo: 'o/s' }));
    tasks.insert(mk('r-v', 'building'));
    tasks.insert(mk('s-u', 'merged', { repo: 'o/s' }));
    tasks.insert(mk('s-d', 'discarded', { repo: 'o/s' }));
    tasks.insert(mk('r-d', 'discarded'));
    const b = buildBoard({ tasks, cards }, { repo: 'o/s' });
    expect(b.skuld.items.map((c) => c.title)).toEqual(['S card']);
    expect(b.verdandi.items.map((i) => i.taskId)).toEqual(['s-v']);
    expect(b.urd.items.map((i) => i.taskId)).toEqual(['s-u']);
    expect(b.urd.collapsed).toEqual({ discarded: 1, closed: 0 });
  });
});
