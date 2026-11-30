import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { openDb } from '../../src/db/db.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import { Budget } from '../../src/budget/budget.ts';
import { EventBus } from '../../src/events/bus.ts';
import type { Task, TaskState } from '../../src/tasks/types.ts';
import type { PrReviews } from '../../src/reviews/prReviews.ts';
import type { Orchestrator } from '../../src/orchestrator/orchestrator.ts';
import type { GitHubClient } from '../../src/github/githubClient.ts';
import type { HeimdallConfig } from '../../src/config/config.ts';
import { CardStore } from '../../src/well/cardStore.ts';
import { staticRepos } from '../fakes/fakeRepos.ts';
import { buildApp } from '../../src/server/app.ts';

const HOST = { host: 'localhost:4321' };
const NOW = '2026-11-29T00:00:00.000Z';
const mk = (id: string, state: TaskState, repo = 'o/r'): Task => ({
  id, repo, state, source: { kind: 'prompt' }, fixRound: 0, sessions: {}, handoffCount: 0, conversation: [], createdAt: NOW, updatedAt: NOW,
});

describe('board and task paging api', () => {
  let dir: string;
  let app: FastifyInstance;
  let store: TaskStore;
  let cards: CardStore;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-board-'));
    const db = openDb(join(dir, 'h.db'));
    store = new TaskStore(db);
    const cfg = { home: dir, port: 4321, budgets: { taskUsd: 5, dailyUsd: 20 } } as unknown as HeimdallConfig;
    const repos = staticRepos(['o/r', 'o/s']);
    cards = new CardStore(db, () => repos.list());
    app = await buildApp({
      cfg, repos, orchestrator: {} as Orchestrator, reviews: {} as PrReviews, store, cards, budget: new Budget(store, () => cfg.budgets),
      github: {} as GitHubClient, bus: new EventBus(),
    });
  });
  afterEach(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const get = (url: string) => app.inject({ method: 'GET', url, headers: HOST });

  it('GET /api/board returns the three sections, filtered by repo', async () => {
    cards.add({ repo: 'o/r', title: 'C' }, 'ui');
    store.insert(mk('v', 'reviewing'));
    store.insert(mk('u', 'merged', 'o/s'));
    store.insert(mk('x', 'closed'));
    const all = (await get('/api/board')).json();
    expect(all.skuld.items.map((c: { title: string }) => c.title)).toEqual(['C']);
    expect(all.verdandi.items).toEqual([expect.objectContaining({ taskId: 'v', column: 'forseti', spend: 0 })]);
    expect(all.urd.items.map((i: { taskId: string }) => i.taskId)).toEqual(['u']);
    expect(all.urd.collapsed).toEqual({ discarded: 0, closed: 1 });
    const s = (await get('/api/board?repo=o%2Fs')).json();
    expect([s.skuld.items.length, s.verdandi.items.length, s.urd.items.length]).toEqual([0, 0, 1]);
  });

  it('GET /api/board validates its query', async () => {
    expect((await get('/api/board?limit=201')).statusCode).toBe(400);
    expect((await get('/api/board?repo=bad')).statusCode).toBe(400);
    expect((await get('/api/board?urdCursor=%%%')).statusCode).toBe(400);
  });

  it('GET /api/tasks returns { items, nextCursor } with limit 50 by default', async () => {
    for (let i = 0; i < 55; i++) store.insert(mk(`t${i}`, 'merged'));
    const p1 = (await get('/api/tasks')).json();
    expect(p1.items).toHaveLength(50);
    expect(p1.items[0].id).toBe('t54');
    const p2 = (await get(`/api/tasks?cursor=${p1.nextCursor}`)).json();
    expect(p2.items).toHaveLength(5);
    expect(p2.nextCursor).toBeUndefined();
    expect((await get('/api/tasks?limit=201')).statusCode).toBe(400);
  });

  it('GET /api/tasks?active=1 returns every non-terminal task, however many finished tasks are newer', async () => {
    store.insert(mk('old-building', 'building'));
    store.insert(mk('old-queued', 'queued'));
    for (let i = 0; i < 205; i++) store.insert(mk(`m${i}`, 'merged'));
    store.insert(mk('c', 'closed'));
    store.insert(mk('d', 'discarded'));
    const res = (await get('/api/tasks?active=1&limit=200')).json();
    expect(res.items.map((t: { id: string }) => t.id)).toEqual(['old-queued', 'old-building']);
    expect(res.nextCursor).toBeUndefined();
    expect((await get('/api/tasks?active=true')).json().items).toHaveLength(2);
    // paged with the same cursor rules
    const p1 = (await get('/api/tasks?active=1&limit=1')).json();
    expect(p1.items.map((t: { id: string }) => t.id)).toEqual(['old-queued']);
    const p2 = (await get(`/api/tasks?active=1&limit=1&cursor=${p1.nextCursor}`)).json();
    expect(p2.items.map((t: { id: string }) => t.id)).toEqual(['old-building']);
    // without active, unchanged
    expect((await get('/api/tasks?limit=200')).json().items.every((t: { id: string }) => t.id !== 'old-building')).toBe(true);
  });

  it('GET /api/tasks rejects an invalid active value and unknown parameters', async () => {
    expect((await get('/api/tasks?active=yes')).statusCode).toBe(400);
    expect((await get('/api/tasks?active=1&bogus=1')).statusCode).toBe(400);
  });
});
