import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { openDb } from '../../src/db/db.ts';
import { TaskStore } from '../../src/tasks/taskStore.ts';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';
import { Budget } from '../../src/budget/budget.ts';
import { EventBus } from '../../src/events/bus.ts';
import { InvalidTransition, MergeRefused } from '../../src/tasks/types.ts';
import type { Task, TaskEvent } from '../../src/tasks/types.ts';
import type { PrReviews } from '../../src/reviews/prReviews.ts';
import type { Orchestrator } from '../../src/orchestrator/orchestrator.ts';
import type { GitHubClient } from '../../src/github/githubClient.ts';
import type { HeimdallConfig } from '../../src/config/config.ts';
import { buildApp } from '../../src/server/app.ts';
import { CardStore } from '../../src/well/cardStore.ts';
import { RepoRegistry } from '../../src/repos/repoRegistry.ts';

const HOST = { host: 'localhost:4321' };

function mkTask(id: string, state: Task['state'], extra: Partial<Task> = {}): Task {
  return {
    id, repo: 'o/r', state, source: { kind: 'prompt' }, fixRound: 0, sessions: {}, handoffCount: 0, conversation: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...extra,
  };
}

describe('http api', () => {
  let dir: string;
  let app: FastifyInstance;
  let store: TaskStore;
  let bus: EventBus;
  let cfg: HeimdallConfig;
  let sent: Array<{ id: string; event: TaskEvent }>;
  let merged: string[];
  let previews: string[];
  let fixed: Array<{ id: string; extra: unknown[] }>;
  let saved: HeimdallConfig[];
  let failWith: Error | undefined;
  let rateLimits: Array<Record<string, unknown>>;
  let env: NodeJS.ProcessEnv;
  let tokenRepos: string[] | Error;
  let repos: RepoRegistry;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-app-'));
    store = new TaskStore(openDb(join(dir, 'h.db')));
    bus = new EventBus();
    sent = []; merged = []; previews = []; fixed = []; saved = []; failWith = undefined; rateLimits = []; env = {};
    cfg = {
      home: dir, port: 4321, githubToken: 'ghp_SECRET', auth: 'subscription', anthropicApiKey: 'sk-SECRET',
      agents: {
        mimir: { model: 'm', effort: 'high', maxTurns: 30 },
        eitri: { model: 'm', effort: 'high', maxTurns: 200 },
        forseti: { model: 'm', effort: 'high', maxTurns: 60 },
      },
      network: { defaultAllowedDomains: ['a.com'], perRepo: {} },
      git: { inheritNetworkEnv: false },
    };
    const orchestrator = {
      createTask: async (a: { repo: string }) => { const t = mkTask('new', 'refining', { repo: a.repo }); store.insert(t); return t; },
      send: async (id: string, event: TaskEvent) => {
        if (failWith) throw failWith;
        sent.push({ id, event });
        return store.get(id)!;
      },
      mergePreview: async (id: string) => { previews.push(id); return { prNumber: 7, ok: true, method: 'squash', base: 'main' }; },
      merge: async (id: string) => {
        if (failWith) throw failWith;
        merged.push(id);
        return store.get(id)!;
      },
      fixMerge: async (id: string, ...rest: unknown[]) => {
        if (failWith) throw failWith;
        fixed.push({ id, extra: rest });
        return store.get(id)!;
      },
      rateLimits: () => rateLimits,
    } as unknown as Orchestrator;
    const github = {
      listRepos: async () => { if (tokenRepos instanceof Error) throw tokenRepos; return tokenRepos; },
      listOpenIssues: async () => [{ number: 1, title: 't', body: '', url: 'u', labels: [] }],
    } as unknown as GitHubClient;
    // The repos are those the token reaches: o/r and o/other.
    tokenRepos = ['o/r', 'o/other'];
    repos = new RepoRegistry(openDb(join(dir, 'h.db')), github);
    await repos.refresh();
    app = await buildApp({ cfg, orchestrator, reviews: {} as PrReviews, store, repos, cards: new CardStore(openDb(join(dir, 'h.db')), () => repos.list()), budget: new Budget(store), github, bus, env, saveConfig: (c) => { saved.push(structuredClone(c)); } });
  });
  afterEach(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  it('create task validates body', async () => {
    const bad = await app.inject({ method: 'POST', url: '/api/tasks', headers: HOST, payload: { prompt: 'x' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBeTruthy();
    const ok = await app.inject({ method: 'POST', url: '/api/tasks', headers: HOST, payload: { repo: 'o/r', prompt: 'x' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().id).toBe('new');
    const other = await app.inject({ method: 'POST', url: '/api/tasks', headers: HOST, payload: { repo: 'evil/r', prompt: 'x' } });
    expect(other.statusCode).toBe(400);
  });

  it('GET /api/tasks returns the CI summary stored on the task, with no logs', async () => {
    const ci = { sha: 'a'.repeat(40), state: 'failing' as const, checks: [{ name: 'build', conclusion: 'failure' }], checkedAt: '2026-12-01T00:00:00Z' };
    store.insert(mkTask('c1', 'approved', { ci, ciReviewedSha: ci.sha }));
    const r = await app.inject({ method: 'GET', url: '/api/tasks', headers: HOST });
    expect(r.statusCode).toBe(200);
    expect(r.json().items.find((t: { id: string }) => t.id === 'c1')).toMatchObject({ ci, ciReviewedSha: ci.sha });
  });

  it('POST /decision passes the selected findings through and rejects bad ones', async () => {
    store.insert(mkTask('t1', 'awaiting_decision'));
    const post = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/tasks/t1/decision', headers: HOST, payload });
    expect((await post({ choice: 'eitri', notes: 'n', findings: [0, 2] })).statusCode).toBe(200);
    expect(sent.at(-1)).toEqual({ id: 't1', event: { type: 'owner_decision', choice: 'eitri', notes: 'n', findings: [0, 2] } });
    expect((await post({ choice: 'eitri' })).statusCode).toBe(200);
    expect(sent.at(-1)!.event).toMatchObject({ type: 'owner_decision', choice: 'eitri', findings: undefined });
    const before = sent.length;
    for (const findings of [[-1], [1.5], ['0'], 'all']) expect((await post({ choice: 'eitri', findings })).statusCode).toBe(400);
    expect(sent).toHaveLength(before);
  });

  it('GET /merge returns the orchestrator preview without merging; unknown task is 404', async () => {
    store.insert(mkTask('t1', 'approved', { prNumber: 7 }));
    const r = await app.inject({ method: 'GET', url: '/api/tasks/t1/merge', headers: HOST });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ prNumber: 7, ok: true, method: 'squash', base: 'main' });
    expect(previews).toEqual(['t1']);
    expect(merged).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/tasks/nope/merge', headers: HOST })).statusCode).toBe(404);
  });

  it('POST /merge merges through the orchestrator; unknown task is 404', async () => {
    store.insert(mkTask('t1', 'approved', { prNumber: 7 }));
    const r = await app.inject({ method: 'POST', url: '/api/tasks/t1/merge', headers: HOST });
    expect(r.statusCode).toBe(200);
    expect(r.json().id).toBe('t1');
    expect(merged).toEqual(['t1']);
    expect((await app.inject({ method: 'POST', url: '/api/tasks/nope/merge', headers: HOST })).statusCode).toBe(404);
    expect(merged).toEqual(['t1']);
  });

  it('POST /merge answers a refusal with 409 and its reason, and a token problem with 403', async () => {
    store.insert(mkTask('t1', 'approved'));
    failWith = new MergeRefused("The PR's head moved since Forseti's review");
    const r = await app.inject({ method: 'POST', url: '/api/tasks/t1/merge', headers: HOST });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: "The PR's head moved since Forseti's review" });
    failWith = new MergeRefused('the token needs write access to Contents and Pull requests', 403);
    const forbidden = await app.inject({ method: 'POST', url: '/api/tasks/t1/merge', headers: HOST });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error).toContain('Contents and Pull requests');
    expect(merged).toEqual([]);
  });

  it('POST /fix-merge asks the orchestrator to send the task back, trusting nothing from the request; unknown task is 404', async () => {
    store.insert(mkTask('t1', 'approved', { prNumber: 7 }));
    const r = await app.inject({
      method: 'POST', url: '/api/tasks/t1/fix-merge', headers: HOST,
      payload: { fixable: true, failingChecks: [{ name: 'x' }], fix: { base: 'evil' } },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().id).toBe('t1');
    expect(fixed).toEqual([{ id: 't1', extra: [] }]); // only the task id reaches the orchestrator
    expect(merged).toEqual([]);
    expect(sent).toEqual([]);
    expect((await app.inject({ method: 'POST', url: '/api/tasks/nope/fix-merge', headers: HOST })).statusCode).toBe(404);
    expect(fixed).toHaveLength(1);
  });

  it('POST /fix-merge answers 409 with the reason when the PR is not fixable', async () => {
    store.insert(mkTask('t1', 'approved'));
    failWith = new MergeRefused('The merge is blocked by branch protection or required checks');
    const r = await app.inject({ method: 'POST', url: '/api/tasks/t1/fix-merge', headers: HOST });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'The merge is blocked by branch protection or required checks' });
    expect(fixed).toEqual([]);
  });

  it('invalid transition returns 409 and unknown task 404', async () => {
    store.insert(mkTask('t1', 'refining'));
    failWith = new InvalidTransition('nope');
    const r = await app.inject({ method: 'POST', url: '/api/tasks/t1/stop', headers: HOST });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'nope' });
    failWith = new Error('boom');
    expect((await app.inject({ method: 'POST', url: '/api/tasks/t1/handoff', headers: HOST })).statusCode).toBe(500);
    const nf = await app.inject({ method: 'POST', url: '/api/tasks/zzz/stop', headers: HOST });
    expect(nf.statusCode).toBe(404);
  });

  it('settings GET omits githubToken and PUT updates in place', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/settings', headers: HOST });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain('SECRET');
    expect(r.json()).not.toHaveProperty('budgets');
    const body = { agents: cfg.agents, network: cfg.network, githubToken: 'ghp_NEW' };
    const put = await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: body });
    expect(put.statusCode).toBe(200);
    expect(put.body).not.toContain('ghp_');
    expect(cfg.githubToken).toBe('ghp_NEW');
    expect(saved).toHaveLength(1);
    // There are no dollar caps any more: an old client sending one is refused, not silently half-applied.
    const legacy = await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...body, budgets: { dailyUsd: 30 } } });
    expect(legacy.statusCode).toBe(400);
  });

  it('settings PUT keeps cfg.git (it is not part of the settings body)', async () => {
    cfg.git = { inheritNetworkEnv: true };
    const body = { agents: cfg.agents, network: { defaultAllowedDomains: ['b.com'], perRepo: {} } };
    const put = await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: body });
    expect(put.statusCode).toBe(200);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.git).toEqual({ inheritNetworkEnv: true });
    expect(saved[0]!.network.defaultAllowedDomains).toEqual(['b.com']);
    expect(cfg.git.inheritNetworkEnv).toBe(true);
  });

  it('settings PUT reports restartRequired once the GitHub token differs from the running one (I7)', async () => {
    const body = { agents: cfg.agents, network: cfg.network };
    const put = (extra: object = {}) => app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...body, ...extra } });
    expect((await put()).json().restartRequired).toBe(false);
    expect((await put({ githubToken: 'ghp_SECRET' })).json().restartRequired).toBe(false); // same token
    expect((await put({ githubToken: 'ghp_NEW' })).json().restartRequired).toBe(true);
    expect((await put()).json().restartRequired).toBe(true); // still pending until restart
    expect((await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json().restartRequired).toBe(true);
  });

  describe('auth mode', () => {
    const body = () => ({ agents: cfg.agents, network: cfg.network });
    const put = (extra: object) => app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...body(), ...extra } });

    it('settings GET exposes auth but never the API key', async () => {
      const r = await app.inject({ method: 'GET', url: '/api/settings', headers: HOST });
      expect(r.json().auth).toBe('subscription');
      expect(r.json()).not.toHaveProperty('anthropicApiKey');
      expect(r.body).not.toContain('sk-SECRET');
    });

    it('settings PUT switches auth and saves it; omitting auth keeps the current mode', async () => {
      const r = await put({ auth: 'apiKey' });
      expect(r.statusCode).toBe(200);
      expect(r.json().auth).toBe('apiKey');
      expect(r.body).not.toContain('sk-SECRET');
      expect(cfg.auth).toBe('apiKey');
      expect(saved.at(-1)?.auth).toBe('apiKey');
      expect((await put({})).json().auth).toBe('apiKey');
      expect((await put({ auth: 'subscription' })).json().auth).toBe('subscription');
    });

    it('settings PUT refuses apiKey mode when neither the file nor the env has a key', async () => {
      delete cfg.anthropicApiKey;
      const r = await put({ auth: 'apiKey' });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/auth "apiKey" needs an API key/);
      expect(cfg.auth).toBe('subscription');
      expect(saved).toHaveLength(0);
      env.ANTHROPIC_API_KEY = 'sk-env';
      expect((await put({ auth: 'apiKey' })).statusCode).toBe(200);
    });

    it('settings PUT rejects an unknown auth mode', async () => {
      expect((await put({ auth: 'oauth' })).statusCode).toBe(400);
    });

    it('GET /api/spend reports the auth mode and every window\'s latest rate-limit snapshot', async () => {
      const first = (await app.inject({ method: 'GET', url: '/api/spend', headers: HOST })).json();
      expect(first).toMatchObject({ auth: 'subscription', rateLimits: [] });
      rateLimits = [
        { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1795000000, observedAt: 'x' },
        { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.2, observedAt: 'y' },
      ];
      const second = (await app.inject({ method: 'GET', url: '/api/spend', headers: HOST })).json();
      expect(second.rateLimits).toEqual(rateLimits);
    });
  });

  it('has no per-task budget endpoint', async () => {
    store.insert(mkTask('t1', 'paused_budget'));
    const r = await app.inject({ method: 'POST', url: '/api/tasks/t1/budget', headers: HOST, payload: { extraUsd: 5 } });
    expect(r.statusCode).toBe(404);
  });

  it('has no raise-daily endpoint, and the spend summary carries no caps', async () => {
    store.insert(mkTask('p1', 'paused_budget'));
    const r = await app.inject({ method: 'POST', url: '/api/spend/raise-daily', headers: HOST, payload: { extraUsd: 5 } });
    expect(r.statusCode).toBe(404);
    expect(sent).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/spend', headers: HOST })).json()).not.toHaveProperty('caps');
  });

  it('foreign Host header rejected with 403', async () => {
    for (const host of ['evil.com', 'localhost:9999', 'evil.com:4321']) {
      expect((await app.inject({ method: 'GET', url: '/api/repos', headers: { host } })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'GET', url: '/api/repos', headers: { host: '127.0.0.1:4321' } })).statusCode).toBe(200);
    await expect(app.injectWS('/ws', { headers: { host: 'evil.com' } })).rejects.toThrow();
  });

  it('CrossSiteOrigin_OnWriteOrWebSocket_Rejected403', async () => {
    store.insert(mkTask('t1', 'queued'));
    for (const origin of ['http://evil.com', 'http://localhost:9999', 'https://localhost:4321', 'null', 'http://localhost:4321.evil.com']) {
      const headers = { ...HOST, origin };
      const r = await app.inject({ method: 'POST', url: '/api/tasks/t1/stop', headers });
      expect(r.statusCode, origin).toBe(403);
      expect((await app.inject({ method: 'PUT', url: '/api/settings', headers, payload: {} })).statusCode, origin).toBe(403);
      await expect(app.injectWS('/ws', { headers }), origin).rejects.toThrow();
    }
    expect(sent).toEqual([]);
    // Reads from a foreign page are blocked by the browser's same-origin policy; GET stays open.
    expect((await app.inject({ method: 'GET', url: '/api/repos', headers: { ...HOST, origin: 'http://evil.com' } })).statusCode).toBe(200);
  });

  it('SameOrNoOrigin_OnWriteOrWebSocket_Allowed', async () => {
    store.insert(mkTask('t1', 'queued'));
    for (const origin of ['http://localhost:4321', 'http://127.0.0.1:4321', undefined]) {
      const headers = origin ? { ...HOST, origin } : HOST;
      expect((await app.inject({ method: 'POST', url: '/api/tasks/t1/stop', headers })).statusCode, String(origin)).toBe(200);
      const ws = await app.injectWS('/ws', { headers });
      ws.terminate();
    }
  });

  it('queue reorder persists order', async () => {
    store.insert(mkTask('a', 'queued', { queuePosition: 1 }));
    store.insert(mkTask('b', 'queued', { queuePosition: 2 }));
    store.insert(mkTask('c', 'building'));
    const r = await app.inject({ method: 'POST', url: '/api/queue/reorder', headers: HOST, payload: { taskIds: ['b', 'a'] } });
    expect(r.statusCode).toBe(200);
    const q = await app.inject({ method: 'GET', url: '/api/queue', headers: HOST });
    expect(q.json().map((t: Task) => t.id)).toEqual(['b', 'a']);
    const bad = await app.inject({ method: 'POST', url: '/api/queue/reorder', headers: HOST, payload: { taskIds: ['c'] } });
    expect(bad.statusCode).toBe(400);
  });

  it('dialogue returns the task exchange, 404 for an unknown task, and detail stays unchanged', async () => {
    const t = mkTask('d1', 'refining');
    store.save(t, { type: 'created' });
    store.save({ ...t, state: 'building' }, { type: 'pr_ready', prNumber: 4 });
    const r = await app.inject({ method: 'GET', url: '/api/tasks/d1/dialogue', headers: HOST });
    expect(r.statusCode).toBe(200);
    expect(r.json().map((e: { title: string }) => e.title)).toEqual(['Asked Mímir', 'Opened PR #4']);
    expect((await app.inject({ method: 'GET', url: '/api/tasks/nope/dialogue', headers: HOST })).statusCode).toBe(404);
    const d = (await app.inject({ method: 'GET', url: '/api/tasks/d1', headers: HOST })).json();
    expect(d.transitions).toHaveLength(2);
  });

  it('task detail, list, stream and issues', async () => {
    store.insert(mkTask('t1', 'refining'));
    const d = (await app.inject({ method: 'GET', url: '/api/tasks/t1', headers: HOST })).json();
    expect(d.spend).toBe(0);
    expect(d.spendEstimated).toBe(false);
    expect(Array.isArray(d.transitions)).toBe(true);
    expect(d.auth).toBe('subscription');
    const settings = { agents: cfg.agents, network: cfg.network, auth: 'apiKey' };
    expect((await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: settings })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/tasks/t1', headers: HOST })).json().auth).toBe('apiKey');
    expect((await app.inject({ method: 'GET', url: '/api/tasks', headers: HOST })).json().items[0]).not.toHaveProperty('auth');
    expect((await app.inject({ method: 'GET', url: '/api/board', headers: HOST })).body).not.toContain('"auth"');
    expect((await app.inject({ method: 'GET', url: '/api/tasks', headers: HOST })).json().items[0].spend).toBe(0);
    store.recordCost({ taskId: 't1', runId: 'r', agent: 'eitri', usd: 0.6, ts: new Date().toISOString(), estimated: true });
    expect((await app.inject({ method: 'GET', url: '/api/tasks', headers: HOST })).json().items[0]).toMatchObject({ spend: 0.6, spendEstimated: true });
    expect((await app.inject({ method: 'GET', url: '/api/tasks/t1/stream?afterSeq=-1', headers: HOST })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/tasks/t1/stream?afterSeq=0', headers: HOST })).json()).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/repos/o/r/issues', headers: HOST })).json()).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/api/repos/x/y/issues', headers: HOST })).statusCode).toBe(404);
  });

  it('ws receives published bus event', async () => {
    const ws = await app.injectWS('/ws', { headers: HOST });
    const got = new Promise<string>((res) => ws.once('message', (d: Buffer) => res(d.toString())));
    const ev: StreamEvent = { taskId: 't1', runId: 'r', agent: 'eitri', seq: 1, ts: 'now', kind: 'text', payload: 'hi' };
    bus.publish(ev);
    expect(JSON.parse(await got)).toEqual(ev);
    ws.terminate();
  });

  it.skipIf(!existsSync(fileURLToPath(new URL('../../web/dist/index.html', import.meta.url))))(
    'serves the SPA with index.html fallback but never for /api or /ws', async () => {
      const spa = await app.inject({ method: 'GET', url: '/task/abc', headers: HOST });
      expect(spa.statusCode).toBe(200);
      expect(spa.headers['content-type']).toContain('text/html');
      const api = await app.inject({ method: 'GET', url: '/api/nope', headers: HOST });
      expect(api.statusCode).toBe(404);
      expect(api.headers['content-type']).toContain('application/json');
      const ws = await app.inject({ method: 'GET', url: '/ws', headers: HOST });
      expect(ws.headers['content-type'] ?? '').not.toContain('text/html');
    });

  describe('repos: exactly those the GitHub token can reach', () => {
    const get = (url: string) => app.inject({ method: 'GET', url, headers: HOST });

    it('GET /api/repos lists the cached token repos without calling GitHub', async () => {
      tokenRepos = new Error('GitHub must not be called');
      const res = await get('/api/repos');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(['o/other', 'o/r']);
    });

    it('?fresh=1 fetches the list again, so a repo added to the token shows up', async () => {
      tokenRepos = ['o/r', 'o/other', 'o/new'];
      expect((await get('/api/repos')).json()).toEqual(['o/other', 'o/r']);
      expect((await get('/api/repos?fresh=1')).json()).toEqual(['o/new', 'o/other', 'o/r']);
      expect((await get('/api/repos')).json()).toEqual(['o/new', 'o/other', 'o/r']);
    });

    it('a failed refresh answers 502 and keeps the last list', async () => {
      tokenRepos = new Error('GitHub is down');
      const res = await get('/api/repos?fresh=1');
      expect(res.statusCode).toBe(502);
      expect(res.json().error).toMatch(/GitHub is down/);
      expect((await get('/api/repos')).json()).toEqual(['o/other', 'o/r']);
    });

    it('the old /api/github/repos endpoint is gone', async () => {
      expect((await get('/api/github/repos')).statusCode).toBe(404);
    });

    it('a task is refused for a repo the token cannot reach, also when it comes from a card', async () => {
      const post = (payload: object) => app.inject({ method: 'POST', url: '/api/tasks', headers: HOST, payload });
      expect((await post({ repo: 'o/x', prompt: 'p' })).statusCode).toBe(400);
      const card = (await app.inject({ method: 'POST', url: '/api/cards', headers: HOST, payload: { repo: 'o/other', title: 't' } })).json();
      tokenRepos = ['o/r'];
      await get('/api/repos?fresh=1');
      const res = await post({ cardId: card.id });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatch(/o\/other.*token/);
    });

    it('settings no longer carry a repos list', async () => {
      expect((await get('/api/settings')).json()).not.toHaveProperty('repos');
    });
  });
});
