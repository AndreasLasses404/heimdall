import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/server/app.ts';
import { openDb } from '../../src/db/db.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import { CardStore } from '../../src/well/cardStore.ts';
import { Budget } from '../../src/budget/budget.ts';
import { UsageLimits } from '../../src/budget/usageLimits.ts';
import { EventBus } from '../../src/events/bus.ts';
import { PrReviewStore } from '../../src/reviews/prReviewStore.ts';
import { PrReviews } from '../../src/reviews/prReviews.ts';
import { newTask } from '../../src/tasks/stateMachine.ts';
import { FakeGitHub } from '../fakes/fakeGitHub.ts';
import { FakeRunner } from '../fakes/fakeRunner.ts';
import type { HeimdallConfig } from '../../src/config/config.ts';
import type { Orchestrator } from '../../src/orchestrator/orchestrator.ts';
import type { Workspaces } from '../../src/workspace/workspaces.ts';
import type { Verdict } from '../../src/tasks/types.ts';
import { staticRepos } from '../fakes/fakeRepos.ts';

const HOST = { host: 'localhost:4321' };
const SHA = 'a'.repeat(40);
const VERDICT: Verdict = { verdict: 'approve', summary: 'ok', findings: [] };

describe('standalone PR review routes', () => {
  let dir: string;
  let app: FastifyInstance;
  let store: TaskStore;
  let github: FakeGitHub;
  let runner: FakeRunner;
  let reviews: PrReviews;
  let foreign: number;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-rv-'));
    const db = openDb(join(dir, 'h.db'));
    store = new TaskStore(db);
    const cfg = {
      home: dir, port: 4321,
      agents: { forseti: { model: 'm', effort: 'high', maxTurns: 5 } }, network: { defaultAllowedDomains: [], perRepo: {} },
    } as unknown as HeimdallConfig;
    const workspaces = {
      prFetch: async () => ({ sha: SHA }), prDiff: async () => 'diff', prTmpDir: () => dir,
      prWorktree: async () => ({ path: join(dir, 'wt'), gitDir: join(dir, 'g') }),
      removePrWorktree: async () => {}, removePrScratch: async () => {},
    } as unknown as Workspaces;
    github = new FakeGitHub();
    runner = new FakeRunner();
    const bus = new EventBus();
    const budget = new Budget(store);
    const repos = staticRepos(['o/r']);
    reviews = new PrReviews({ cfg, repos, store, reviews: new PrReviewStore(db), budget, usage: new UsageLimits(), github, workspaces, runner, bus, log: () => {} });
    foreign = github.seedForeignPr('o/r', { title: 'Outside PR', author: 'someone', isFork: true });
    app = await buildApp({
      cfg, repos, orchestrator: { rateLimits: () => [] } as unknown as Orchestrator, reviews, store,
      cards: new CardStore(db, () => repos.list()), budget, github, bus,
    });
  });
  afterEach(async () => { await reviews.abortAll(); await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const get = (url: string) => app.inject({ method: 'GET', url, headers: HOST });
  const post = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, headers: HOST, payload: payload as object });
  const settle = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      if ((await get(`/api/reviews/${id}`)).json().state !== 'running') return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('did not settle');
  };

  it('GET pulls lists open PRs with their task and latest review, and 404s for unconfigured repos', async () => {
    expect((await get('/api/repos/x/y/pulls')).statusCode).toBe(404);
    const mine = github.seedForeignPr('o/r', { branch: 'heimdall/1-x' });
    const t = newTask({ id: 't1', repo: 'o/r', source: { kind: 'prompt' }, prompt: 'p', now: '2026-01-01T00:00:00Z' }).task;
    store.insert({ ...t, prNumber: mine });
    runner.script('forseti', { status: 'success', sessionId: 's', totalCostUsd: 0.1, structured: VERDICT });
    const r = (await post('/api/reviews', { repo: 'o/r', prNumber: foreign })).json();
    await settle(r.id);

    const res = await get('/api/repos/o/r/pulls');
    expect(res.statusCode).toBe(200);
    const prs = res.json() as Array<Record<string, any>>;
    const byNumber = (n: number) => prs.find((p) => p.number === n)!;
    expect(byNumber(foreign)).toMatchObject({
      title: 'Outside PR', author: 'someone', isFork: true, draft: false, base: 'main', headRef: expect.any(String), headSha: expect.any(String),
      url: expect.stringContaining('/pull/'), review: { id: r.id, state: 'done', verdict: VERDICT, reviewedSha: SHA },
    });
    expect(byNumber(foreign).taskId).toBeUndefined();
    expect(byNumber(mine)).toMatchObject({ taskId: 't1', heimdall: true });
    expect(byNumber(mine).review).toBeUndefined();
  });

  it('POST /api/reviews starts a review; refuses unknown repos (400) and Heimdall task PRs (409)', async () => {
    expect((await post('/api/reviews', { repo: 'x/y', prNumber: 1 })).statusCode).toBe(400);
    expect((await post('/api/reviews', { repo: 'o/r' })).statusCode).toBe(400);
    const t = newTask({ id: 't1', repo: 'o/r', source: { kind: 'prompt' }, prompt: 'p', now: '2026-01-01T00:00:00Z' }).task;
    store.insert({ ...t, prNumber: foreign });
    expect((await post('/api/reviews', { repo: 'o/r', prNumber: foreign })).statusCode).toBe(409);
    expect((await post('/api/reviews', { repo: 'o/r', prNumber: 999 })).statusCode).toBe(404);
  });

  it('runs one review at a time, serves list/detail/stream, and stop leaves it stopped', async () => {
    runner.script('forseti', { status: 'success', sessionId: 's', totalCostUsd: 0.1, structured: VERDICT }, [{ kind: 'text', payload: { text: 'hi' } }], {
      hold: true, abortOutcome: { status: 'aborted', sessionId: 's', totalCostUsd: 0.05 },
    });
    const started = await post('/api/reviews', { repo: 'o/r', prNumber: foreign });
    expect(started.statusCode).toBe(200);
    const r = started.json();
    expect(r).toMatchObject({ repo: 'o/r', prNumber: foreign, title: 'Outside PR', state: 'running' });
    expect((await post('/api/reviews', { repo: 'o/r', prNumber: foreign })).statusCode).toBe(409);

    for (let i = 0; i < 200 && runner.specs.length === 0; i++) await new Promise((res) => setTimeout(res, 10));
    expect((await get('/api/reviews')).json().map((x: { id: string }) => x.id)).toEqual([r.id]);
    const stream = (await get(`/api/reviews/${r.id}/stream`)).json();
    expect(stream).toMatchObject([{ taskId: r.id, agent: 'forseti', kind: 'text' }]);

    const stopped = await post(`/api/reviews/${r.id}/stop`);
    expect(stopped.json().state).toBe('stopped');
    expect((await get(`/api/reviews/${r.id}`)).json()).toMatchObject({ state: 'stopped', reviewedSha: SHA });

    // Reviews are not tasks.
    expect((await get('/api/tasks')).json().items).toEqual([]);
    expect((await get('/api/queue')).json()).toEqual([]);
    const board = (await get('/api/board')).json();
    expect(JSON.stringify(board)).not.toContain(r.id);
  });

  it('unknown review ids are 404', async () => {
    expect((await get('/api/reviews/nope')).statusCode).toBe(404);
    expect((await get('/api/reviews/nope/stream')).statusCode).toBe(404);
    expect((await post('/api/reviews/nope/stop')).statusCode).toBe(404);
  });
});
