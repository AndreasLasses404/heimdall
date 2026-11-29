import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { openDb } from '../../src/db/db.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import { Budget } from '../../src/budget/budget.ts';
import { EventBus } from '../../src/events/bus.ts';
import type { Task } from '../../src/tasks/types.ts';
import type { PrReviews } from '../../src/reviews/prReviews.ts';
import type { Orchestrator } from '../../src/orchestrator/orchestrator.ts';
import type { GitHubClient } from '../../src/github/githubClient.ts';
import type { HeimdallConfig } from '../../src/config/config.ts';
import { CardStore } from '../../src/well/cardStore.ts';
import { staticRepos } from '../fakes/fakeRepos.ts';
import { buildApp } from '../../src/server/app.ts';

const HOST = { host: 'localhost:4321' };

describe('cards api', () => {
  let dir: string;
  let app: FastifyInstance;
  let store: TaskStore;
  let cards: CardStore;
  let created: Array<{ repo: string; prompt?: string }>;
  let n: number;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-cards-'));
    const db = openDb(join(dir, 'h.db'));
    store = new TaskStore(db);
    created = []; n = 0;
    const cfg = {
      home: dir, port: 4321, githubToken: 'ghp_SECRET', auth: 'subscription',
      agents: {}, budgets: { taskUsd: 5, dailyUsd: 20 }, network: { defaultAllowedDomains: [], perRepo: {} },
    } as unknown as HeimdallConfig;
    const repos = staticRepos(['o/r', 'o/s']);
    cards = new CardStore(db, () => repos.list());
    // Mirrors Orchestrator.createTask: beforeSave runs after the id exists and before the task is saved.
    const orchestrator = {
      createTask: async (a: { repo: string; prompt?: string }, opts?: { beforeSave?: (id: string) => void }) => {
        const id = `task-${++n}`;
        opts?.beforeSave?.(id);
        created.push(a);
        const now = new Date().toISOString();
        const t: Task = {
          id, repo: a.repo, state: 'refining', source: { kind: 'prompt' }, fixRound: 0, sessions: {}, handoffCount: 0,
          conversation: [], createdAt: now, updatedAt: now,
        };
        store.insert(t);
        return t;
      },
    } as unknown as Orchestrator;
    app = await buildApp({
      cfg, repos, orchestrator, reviews: {} as PrReviews, store, cards, budget: new Budget(store, () => cfg.budgets),
      github: {} as GitHubClient, bus: new EventBus(),
    });
  });
  afterEach(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const req = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: HOST, ...(payload === undefined ? {} : { payload: payload as object }) });
  const addCard = async (title: string, extra: object = {}) => (await req('POST', '/api/cards', { repo: 'o/r', title, ...extra })).json();

  it('POST /api/cards returns 201 with Location and origin ui', async () => {
    const r = await req('POST', '/api/cards', { repo: 'o/r', title: 'Fix x', notes: 'n' });
    expect(r.statusCode).toBe(201);
    expect(r.headers.location).toBe(`/api/cards/${r.json().id}`);
    expect(r.json()).toMatchObject({ repo: 'o/r', title: 'Fix x', notes: 'n', origin: 'ui' });
    expect((await req('POST', '/api/cards', { repo: 'o/r', title: 't', origin: 'cli' })).statusCode).toBe(400);
    expect((await req('POST', '/api/cards', { repo: 'o/x', title: 't' })).statusCode).toBe(400);
  });

  it('GET /api/cards pages and filters by repo', async () => {
    for (const t of ['1', '2', '3']) await addCard(t);
    await req('POST', '/api/cards', { repo: 'o/s', title: 'S' });
    const p1 = (await req('GET', '/api/cards?repo=o%2Fr&limit=2')).json();
    expect(p1.items.map((c: { title: string }) => c.title)).toEqual(['1', '2']);
    const p2 = (await req('GET', `/api/cards?repo=o%2Fr&limit=2&cursor=${p1.nextCursor}`)).json();
    expect(p2.items.map((c: { title: string }) => c.title)).toEqual(['3']);
    expect(p2.nextCursor).toBeUndefined();
    expect((await req('GET', '/api/cards')).json().items).toHaveLength(4);
    expect((await req('GET', '/api/cards?limit=201')).statusCode).toBe(400);
  });

  it('PATCH edits and moves; DELETE returns 204; unknown id 404', async () => {
    const [a, b] = [await addCard('A'), await addCard('B')];
    const edited = await req('PATCH', `/api/cards/${a.id}`, { title: 'A2' });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().title).toBe('A2');
    await req('PATCH', `/api/cards/${b.id}`, { after: a.id });
    expect((await req('GET', '/api/cards')).json().items.map((c: { title: string }) => c.title)).toEqual(['B', 'A2']);
    const del = await req('DELETE', `/api/cards/${a.id}`);
    expect(del.statusCode).toBe(204);
    expect(del.body).toBe('');
    expect((await req('PATCH', '/api/cards/nope', { title: 'x' })).statusCode).toBe(404);
    expect((await req('DELETE', '/api/cards/nope')).statusCode).toBe(404);
  });

  it('send uses title, blank line, notes verbatim', async () => {
    const card = await addCard('Fix x', { notes: '- a\n- **b**' });
    const r = await req('POST', '/api/tasks', { cardId: card.id });
    expect(r.statusCode).toBe(200);
    expect(created).toEqual([{ repo: 'o/r', prompt: 'Fix x\n\n- a\n- **b**' }]);
    expect(cards.get(card.id)?.taskId).toBe(r.json().id);
    const bare = await addCard('Only a title');
    await req('POST', '/api/tasks', { cardId: bare.id });
    expect(created[1]).toEqual({ repo: 'o/r', prompt: 'Only a title' });
  });

  it('second send of the same card is 409 and creates no task', async () => {
    const card = await addCard('Fix x');
    const [first, second] = await Promise.all([
      req('POST', '/api/tasks', { cardId: card.id }),
      req('POST', '/api/tasks', { cardId: card.id }),
    ]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    expect(created).toHaveLength(1);
    expect(store.list()).toHaveLength(1);
    expect((await req('POST', '/api/tasks', { cardId: card.id })).statusCode).toBe(409);
    expect((await req('POST', '/api/tasks', { cardId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(404);
  });

  it('PATCH and DELETE on a linked card are 409', async () => {
    const card = await addCard('Fix x');
    await req('POST', '/api/tasks', { cardId: card.id });
    expect((await req('PATCH', `/api/cards/${card.id}`, { title: 'y' })).statusCode).toBe(409);
    expect((await req('DELETE', `/api/cards/${card.id}`)).statusCode).toBe(409);
  });

  it('POST /api/tasks with cardId and prompt together is 400', async () => {
    const card = await addCard('Fix x');
    expect((await req('POST', '/api/tasks', { cardId: card.id, prompt: 'p' })).statusCode).toBe(400);
    expect((await req('POST', '/api/tasks', { cardId: card.id, repo: 'o/r' })).statusCode).toBe(400);
    expect(created).toHaveLength(0);
  });
});
