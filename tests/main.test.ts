import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../src/main.ts';
import type { HeimdallConfig } from '../src/config/config.ts';
import { FakeGitHub } from './fakes/fakeGitHub.ts';
import { FakeRunner } from './fakes/fakeRunner.ts';

describe('start', () => {
  let dir: string;
  afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

  it('listens on an ephemeral port, serves the API, and stop() closes the server and clears the interval', async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-main-'));
    const cfg: HeimdallConfig = {
      home: dir, port: 0, githubToken: 'ghp_x', repos: ['o/r'],
      agents: {
        saga: { model: 'm', effort: 'high', maxTurns: 30 },
        thor: { model: 'm', effort: 'high', maxTurns: 200 },
        forseti: { model: 'm', effort: 'high', maxTurns: 60 },
      },
      budgets: { taskUsd: 5, dailyUsd: 20 },
      network: { defaultAllowedDomains: [], perRepo: {} },
    };
    const warnings: string[] = [];
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const h = await start({
      cfg, github: new FakeGitHub(), runner: new FakeRunner(), pollIntervalMs: 60_000,
      preflight: () => ({ ok: false, missing: ['socat'] }), log: (m) => warnings.push(m),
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
});
