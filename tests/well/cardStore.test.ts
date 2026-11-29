import { describe, it, expect, beforeEach } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../src/db/db.ts';
import { CardInvalid, CardLinked, CardNotFound, CardStore } from '../../src/well/cardStore.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import type { Task } from '../../src/tasks/types.ts';

const NOW = '2026-11-29T00:00:00.000Z';
const mkTask = (id: string): Task => ({
  id, repo: 'o/r', state: 'refining', source: { kind: 'prompt' }, fixRound: 0, sessions: {}, handoffCount: 0,
  conversation: [], createdAt: NOW, updatedAt: NOW,
});

describe('CardStore', () => {
  let db: DatabaseSync;
  let cards: CardStore;
  const add = (title: string, repo = 'o/r') => cards.add({ repo, title }, 'ui');
  const order = (repo = 'o/r') => cards.list({ repo, limit: 200 }).items.map((c) => c.title);

  beforeEach(() => {
    db = openDb(':memory:');
    cards = new CardStore(db, () => ['o/r', 'o/s'], () => NOW);
  });

  it('add validates and appends', () => {
    const [a, b, c] = [add('A'), add('B'), cards.add({ repo: 'o/r', title: 'C', notes: 'n' }, 'cli')];
    expect([a.position, b.position, c.position]).toEqual([1024, 2048, 3072]);
    expect(c).toMatchObject({ origin: 'cli', notes: 'n', repo: 'o/r', createdAt: NOW, updatedAt: NOW });
    expect(a.notes).toBe('');
    expect(cards.add({ repo: 'o/r', title: '  x  ' }, 'ui').title).toBe('x');
    expect(add('first in o/s', 'o/s').position).toBe(1024);
  });

  it('add rejects bad input with CardInvalid', () => {
    const bad: Array<[unknown, RegExp]> = [
      [{ repo: 'o/r', title: '' }, /title/],
      [{ repo: 'o/r', title: '   ' }, /title/],
      [{ repo: 'o/r', title: 'x'.repeat(201) }, /title/],
      [{ repo: 'o/r', title: 't', notes: 'x'.repeat(20_001) }, /notes/],
      [{ repo: 'bad', title: 't' }, /repo/],
      [{ repo: 'o/x', title: 't' }, /repo.*o\/r.*o\/s/],
      [{ repo: 'o/r', title: 't', origin: 'cli' }, /origin|unrecognized/i],
    ];
    for (const [input, msg] of bad) expect(() => cards.add(input, 'ui'), JSON.stringify(input).slice(0, 60)).toThrow(msg);
    for (const [input] of bad) expect(() => cards.add(input, 'ui')).toThrow(CardInvalid);
  });

  it('list pages', () => {
    for (const t of ['1', '2', '3', '4', '5']) add(t);
    const p1 = cards.list({ repo: 'o/r', limit: 2 });
    const p2 = cards.list({ repo: 'o/r', limit: 2, cursor: p1.nextCursor });
    const p3 = cards.list({ repo: 'o/r', limit: 2, cursor: p2.nextCursor });
    expect([p1, p2, p3].map((p) => p.items.map((c) => c.title))).toEqual([['1', '2'], ['3', '4'], ['5']]);
    expect(p3.nextCursor).toBeUndefined();
  });

  it('list excludes cards linked to an existing task, keeps orphaned links, and filters by repo', () => {
    const [a, b] = [add('A'), add('B')];
    add('S', 'o/s');
    new TaskStore(db).insert(mkTask('t1'));
    cards.linkTask(a.id, 't1');
    cards.linkTask(b.id, 'gone');
    expect(order()).toEqual(['B']);
    expect(cards.list({ limit: 200 }).items.map((c) => c.title)).toEqual(['B', 'S']);
  });

  it('list defaults to 50 and caps at 200', () => {
    for (let i = 0; i < 60; i++) add(`c${i}`);
    expect(cards.list({}).items).toHaveLength(50);
    expect(() => cards.list({ limit: 201 })).toThrow(CardInvalid);
  });

  it('update edits title and notes', () => {
    const a = add('A');
    expect(cards.update(a.id, { title: 'A2', notes: 'more' })).toMatchObject({ title: 'A2', notes: 'more' });
    expect(() => cards.update(a.id, {})).toThrow(CardInvalid);
    expect(() => cards.update(a.id, { title: '' })).toThrow(CardInvalid);
  });

  it('update moves between neighbours', () => {
    const [a, b, c] = [add('A'), add('B'), add('C')];
    cards.update(c.id, { before: a.id, after: b.id });
    expect(order()).toEqual(['A', 'C', 'B']);
    cards.update(c.id, { after: a.id });
    expect(order()).toEqual(['C', 'A', 'B']);
    cards.update(a.id, { before: b.id });
    expect(order()).toEqual(['C', 'B', 'A']);
    const s = add('S', 'o/s');
    expect(() => cards.update(a.id, { before: s.id })).toThrow(CardInvalid);
    expect(() => cards.update(a.id, { before: a.id })).toThrow(CardInvalid);
  });

  it('update renumbers when the gap is too small', () => {
    const [a, b] = [add('A'), add('B')];
    const moving = Array.from({ length: 30 }, (_, i) => add(`m${i}`));
    // Each move lands just below A, halving the A–next gap every time.
    let next = b;
    for (const m of moving) {
      cards.update(m.id, { before: a.id, after: next.id });
      next = m;
    }
    expect(order()).toEqual(['A', ...moving.map((m) => m.title).reverse(), 'B']);
    const positions = cards.list({ repo: 'o/r', limit: 200 }).items.map((c) => c.position);
    expect(new Set(positions).size).toBe(positions.length);
    expect(Math.min(...positions.slice(1).map((p, i) => p - positions[i]!))).toBeGreaterThan(1e-6);
  });

  it('linked cards are locked', () => {
    const a = add('A');
    cards.linkTask(a.id, 't1');
    expect(cards.get(a.id)?.taskId).toBe('t1');
    expect(() => cards.update(a.id, { title: 'x' })).toThrow(CardLinked);
    expect(() => cards.remove(a.id)).toThrow(CardLinked);
    expect(() => cards.linkTask(a.id, 't2')).toThrow(CardLinked);
  });

  it('remove deletes a Skuld card', () => {
    const a = add('A');
    cards.remove(a.id);
    expect(cards.get(a.id)).toBeUndefined();
  });

  it('unknown id throws CardNotFound', () => {
    expect(() => cards.update('nope', { title: 'x' })).toThrow(CardNotFound);
    expect(() => cards.remove('nope')).toThrow(CardNotFound);
    expect(() => cards.linkTask('nope', 't')).toThrow(CardNotFound);
    const a = add('A');
    expect(() => cards.update(a.id, { after: '00000000-0000-4000-8000-000000000000' })).toThrow(CardNotFound);
  });

  it('byTaskIds and hasOrigin return what was stored', () => {
    const [a] = [add('A'), add('B')];
    cards.add({ repo: 'o/s', title: 'I' }, 'import');
    cards.linkTask(a.id, 't1');
    expect([...cards.byTaskIds(['t1', 'tx']).entries()].map(([k, v]) => [k, v.title])).toEqual([['t1', 'A']]);
    expect(cards.byTaskIds([]).size).toBe(0);
    expect(cards.hasOrigin('o/s', 'import')).toBe(true);
    expect(cards.hasOrigin('o/r', 'import')).toBe(false);
  });
});
