import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportBundle } from '../../src/workspace/jail.ts';
import { jailAvailable } from '../fakes/jail.ts';

describe.skipIf(!jailAvailable)('exportBundle', () => {
  let root: string;
  let repo: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'heimdall-jail-'));
    repo = join(root, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'a']);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('writes a v2/v3 git bundle of HEAD', async () => {
    const out = join(root, 'b.bundle');
    await exportBundle(repo, out, { maxBytes: 1 << 20, timeoutMs: 30_000 });
    expect(execFileSync('head', ['-1', out], { encoding: 'utf8' })).toMatch(/^# v[23] git bundle\n$/);
  });

  it('a failing write (ENOSPC on /dev/full) rejects instead of crashing the process (n3)', async () => {
    await expect(exportBundle(repo, '/dev/full', { maxBytes: 1 << 20, timeoutMs: 30_000 }))
      .rejects.toThrow(/^could not write the bundle: .*ENOSPC/);
  });
});
