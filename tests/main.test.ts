import { describe, it, expect, afterEach, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../src/main.ts';
import type { HeimdallConfig } from '../src/config/config.ts';
import { FakeGitHub } from './fakes/fakeGitHub.ts';
import { FakeRunner } from './fakes/fakeRunner.ts';
import { Orchestrator } from '../src/orchestrator/orchestrator.ts';
import { git, killAllGit, readProcStat, resetGitForTests } from '../src/workspace/git.ts';

// Spy that still runs the real thing, so stop() really kills git while the order is recorded.
vi.mock('../src/workspace/git.ts', async (orig) => {
  const actual = await orig<typeof import('../src/workspace/git.ts')>();
  return { ...actual, killAllGit: vi.fn(actual.killAllGit) };
});

const config = (dir: string): HeimdallConfig => ({
  home: dir, port: 0, githubToken: 'ghp_x', auth: 'subscription',
  agents: {
    saga: { model: 'm', effort: 'high', maxTurns: 30 },
    thor: { model: 'm', effort: 'high', maxTurns: 200 },
    forseti: { model: 'm', effort: 'high', maxTurns: 60 },
  },
  budgets: { taskUsd: 5, dailyUsd: 20 },
  network: { defaultAllowedDomains: [], perRepo: {} },
  git: { inheritNetworkEnv: false },
});

// The first start() in a worker loads every module (≈2 s alone); with the full suite running in parallel that can
// pass vitest's 5 s default. These tests check behaviour, not start-up speed.
describe('start', { timeout: 20_000 }, () => {
  let dir: string;
  afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

  it('a daily cap lowered via PUT /api/settings is enforced by the budget', async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
    const cfg = config(dir);
    const h = await start({ cfg, github: new FakeGitHub(), runner: new FakeRunner(), preflight: () => ({ ok: true }), claudeLogin: () => true, log: () => {} });
    try {
      h.store.recordCost({ taskId: 'other', runId: 'r', agent: 'thor', usd: 3, ts: new Date().toISOString() });
      expect(h.budget.check('t1').ok).toBe(true);
      const host = new URL(h.url).host;
      const put = await h.app.inject({
        method: 'PUT', url: '/api/settings', headers: { host },
        payload: { agents: cfg.agents, budgets: { taskUsd: 5, dailyUsd: 2 }, network: cfg.network },
      });
      expect(put.statusCode).toBe(200);
      expect(h.budget.check('t1')).toEqual({ ok: false, reason: 'daily_cap' });
    } finally {
      await h.stop();
    }
  });

  it('start passes cfg.git.inheritNetworkEnv to the git module', async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
    const saved = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = 'http://proxy.test:3128';
    const childEnv = async () => (await git(dir, ['-c', 'alias.showenv=!env', 'showenv'])).stdout;
    const opts = { github: new FakeGitHub(), runner: new FakeRunner(), preflight: () => ({ ok: true as const }), claudeLogin: () => true, log: () => {} };
    try {
      const off = await start({ cfg: config(dir), ...opts });
      try { expect(await childEnv()).not.toContain('HTTPS_PROXY='); } finally { await off.stop(); }
      const on = await start({ cfg: { ...config(dir), git: { inheritNetworkEnv: true } }, ...opts });
      try { expect(await childEnv()).toContain('HTTPS_PROXY=http://proxy.test:3128'); } finally { await on.stop(); }
    } finally {
      resetGitForTests();
      if (saved === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = saved;
    }
  });

  it('fetches the token repos at start and keeps refreshing them; a failed fetch only warns', async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
    const github = new FakeGitHub();
    github.repos = ['o/a', 'o/b'];
    const h = await start({ cfg: config(dir), github, runner: new FakeRunner(), preflight: () => ({ ok: true }), claudeLogin: () => true, log: () => {}, repoRefreshMs: 20 });
    const host = new URL(h.url).host;
    const repos = async () => (await h.app.inject({ method: 'GET', url: '/api/repos', headers: { host } })).json();
    try {
      expect(await repos()).toEqual(['o/a', 'o/b']);
      github.repos = ['o/a', 'o/b', 'o/c'];
      await vi.waitFor(async () => expect(await repos()).toEqual(['o/a', 'o/b', 'o/c']));
    } finally {
      await h.stop();
    }

    const failing = new FakeGitHub();
    failing.listRepos = async () => { throw new Error('GitHub down'); };
    const warnings: string[] = [];
    const again = await start({ cfg: config(dir), github: failing, runner: new FakeRunner(), preflight: () => ({ ok: true }), claudeLogin: () => true, log: (m) => warnings.push(m) });
    try {
      expect(warnings.join('\n')).toMatch(/could not list the GitHub token's repos.*GitHub down/);
      // The list from the earlier run is still there.
      expect((await again.app.inject({ method: 'GET', url: '/api/repos', headers: { host: new URL(again.url).host } })).json()).toEqual(['o/a', 'o/b', 'o/c']);
    } finally {
      await again.stop();
    }
  });

  it('stop() aborts active agent runs before closing the server and the db (I6)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
    const h = await start({ cfg: config(dir), github: new FakeGitHub(), runner: new FakeRunner(), preflight: () => ({ ok: true }), claudeLogin: () => true, log: () => {} });
    const order: string[] = [];
    const abortAll = vi.spyOn(Orchestrator.prototype, 'abortAll').mockImplementation(async () => { order.push('abortAll'); });
    const reviewsAbortAll = vi.spyOn(h.reviews, 'abortAll').mockImplementation(async () => { order.push('reviews.abortAll'); });
    const kill = vi.mocked(killAllGit);
    kill.mockClear();
    kill.mockImplementationOnce(() => { order.push('killAllGit'); });
    const close = h.app.close.bind(h.app);
    vi.spyOn(h.app, 'close').mockImplementation((async () => { order.push('close'); await close(); }) as never);
    await h.stop();
    expect(abortAll).toHaveBeenCalledOnce();
    expect(reviewsAbortAll).toHaveBeenCalledOnce();
    expect(order).toEqual(['abortAll', 'reviews.abortAll', 'killAllGit', 'close']);
  });

  it('stop() kills live git groups: git() then refuses to run', async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
    const h = await start({ cfg: config(dir), github: new FakeGitHub(), runner: new FakeRunner(), preflight: () => ({ ok: true }), claudeLogin: () => true, log: () => {} });
    await h.stop();
    await expect(git(dir, ['--version'])).rejects.toThrow(/shutting down/);
  });

  it('start() reaps git groups a previous run left behind, before booting, and logs each', async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
    const orphan = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    orphan.unref();
    const stale = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    stale.unref();
    const exited = new Promise<void>((res) => orphan.once('exit', () => res()));
    const file = join(dir, 'git-groups.json');
    writeFileSync(file, JSON.stringify([
      { pid: orphan.pid, start: readProcStat(orphan.pid!)!.start },
      { pid: stale.pid, start: '1' }, // pid reused by something else: must survive
    ]));
    const logs: string[] = [];
    try {
      const h = await start({ cfg: config(dir), github: new FakeGitHub(), runner: new FakeRunner(), preflight: () => ({ ok: true }), claudeLogin: () => true, log: (m) => logs.push(m) });
      await h.stop();
      await exited;
      expect(logs.filter((l) => l.includes('git process group'))).toEqual([expect.stringContaining(String(orphan.pid))]);
      expect(() => process.kill(stale.pid!, 0)).not.toThrow();
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([]);
    } finally {
      try { process.kill(-stale.pid!, 'SIGKILL'); } catch { /* gone */ }
      try { process.kill(-orphan.pid!, 'SIGKILL'); } catch { /* gone */ }
    }
  });

  it('listens on an ephemeral port, serves the API, and stop() closes the server and clears the interval', async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
    const cfg: HeimdallConfig = {
      home: dir, port: 0, githubToken: 'ghp_x', auth: 'subscription',
      agents: {
        saga: { model: 'm', effort: 'high', maxTurns: 30 },
        thor: { model: 'm', effort: 'high', maxTurns: 200 },
        forseti: { model: 'm', effort: 'high', maxTurns: 60 },
      },
      budgets: { taskUsd: 5, dailyUsd: 20 },
      network: { defaultAllowedDomains: [], perRepo: {} },
      git: { inheritNetworkEnv: false },
    };
    const warnings: string[] = [];
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const h = await start({
      cfg, github: new FakeGitHub(), runner: new FakeRunner(), pollIntervalMs: 60_000,
      preflight: () => ({ ok: false, missing: ['socat'] }), claudeLogin: () => true, log: (m) => warnings.push(m),
    });
    expect(h.url).toMatch(/^http:\/\/localhost:\d+$/);
    const port = Number(new URL(h.url).port);
    expect(port).toBeGreaterThan(0);
    const res = await fetch(`http://127.0.0.1:${port}/api/spend`, { headers: { host: `127.0.0.1:${port}` } });
    expect(res.status).toBe(200);
    expect(warnings.join('\n')).toContain('socat');

    await h.stop();
    expect(clear).toHaveBeenCalled();
    await expect(fetch(`http://127.0.0.1:${port}/api/spend`)).rejects.toThrow();
  });
  describe('Claude Code login check (subscription mode)', () => {
    const boot = async (cfg: HeimdallConfig, claudeLogin: () => boolean) => {
      const warnings: string[] = [];
      const h = await start({
        cfg, github: new FakeGitHub(), runner: new FakeRunner(), preflight: () => ({ ok: true }), claudeLogin, log: (m) => warnings.push(m),
      });
      await h.stop();
      return warnings.join('\n');
    };

    it('warns clearly but still starts when no login is detected', async () => {
      dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
      const log = await boot(config(dir), () => false);
      expect(log).toContain('run `claude` once and log in');
      expect(log).toContain('Heimdall watching on');
    });

    it('stays quiet when a login is present', async () => {
      dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
      expect(await boot(config(dir), () => true)).not.toContain('log in');
    });

    it('apiKey mode skips the login check', async () => {
      dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
      const check = vi.fn(() => false);
      expect(await boot({ ...config(dir), auth: 'apiKey', anthropicApiKey: 'k' }, check)).not.toContain('log in');
      expect(check).not.toHaveBeenCalled();
    });
  });
});
