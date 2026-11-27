import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, gitEnv, gitTimeoutMs } from '../../src/workspace/git.ts';

// Plain git, outside Heimdall's wrapper: this is how an agent would plant config in its workspace.
const raw = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });

function script(path: string, marker: string): string {
  writeFileSync(path, `#!/bin/sh\necho ran > "${marker}"\n`);
  chmodSync(path, 0o755);
  return path;
}

describe('git (Heimdall-side, untrusted repo config)', () => {
  let root: string;
  let repo: string;
  let marker: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'heimdall-git-'));
    repo = join(root, 'repo');
    marker = join(root, 'marker');
    mkdirSync(repo);
    raw(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    raw(repo, 'add', '.');
    raw(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('git_PlantedHooksAndHooksPath_AreNotRun', async () => {
    script(join(repo, '.git', 'hooks', 'post-checkout'), marker);
    mkdirSync(join(root, 'evil-hooks'));
    script(join(root, 'evil-hooks', 'post-checkout'), marker);
    raw(repo, 'config', 'core.hooksPath', join(root, 'evil-hooks'));
    await git(repo, ['checkout', '-q', '-b', 'heimdall/1-x']);
    expect(existsSync(marker)).toBe(false);
  });

  it('git_PlantedFsmonitor_IsNotRun', async () => {
    raw(repo, 'config', 'core.fsmonitor', script(join(root, 'fsmon'), marker));
    await git(repo, ['status', '--porcelain']);
    expect(existsSync(marker)).toBe(false);
  });

  it('git_PlantedExternalDiff_IsNotRun', async () => {
    raw(repo, 'config', 'diff.external', script(join(root, 'extdiff'), marker));
    writeFileSync(join(repo, 'a.txt'), 'two\n');
    const { stdout } = await git(repo, ['diff']);
    expect(existsSync(marker)).toBe(false);
    expect(stdout).toContain('+two');
  });

  it('git_PlantedTextconv_IsNotRun', async () => {
    writeFileSync(join(repo, '.gitattributes'), '*.txt diff=evil\n');
    raw(repo, 'config', 'diff.evil.textconv', script(join(root, 'textconv'), marker));
    writeFileSync(join(repo, 'a.txt'), 'two\n');
    await git(repo, ['diff']);
    await git(repo, ['log', '-p', '-1']);
    expect(existsSync(marker)).toBe(false);
  });

  it('git_OwnersGlobalConfig_NeverApplies (m5)', async () => {
    const fakeHome = join(root, 'owner-home');
    mkdirSync(fakeHome);
    writeFileSync(join(fakeHome, '.gitconfig'), `[user]\n\tname = Owner\n[core]\n\tfsmonitor = ${script(join(root, 'global-fsmon'), marker)}\n`);
    const saved = process.env.HOME;
    process.env.HOME = fakeHome;
    try {
      await expect(git(repo, ['config', '--get', 'user.name'])).rejects.toThrow();
      await git(repo, ['status', '--porcelain']);
      expect(existsSync(marker)).toBe(false);
      // The token still reaches git through GIT_CONFIG_*.
      expect((await git(repo, ['config', '--get', 'http.https://github.com/.extraheader'], { token: 't' })).stdout).toContain('AUTHORIZATION');
    } finally {
      process.env.HOME = saved;
    }
  });

  it('git_HangingRepo_TimesOutWithReadableReason (m4)', async () => {
    rmSync(join(repo, '.git', 'HEAD'));
    execFileSync('mkfifo', [join(repo, '.git', 'HEAD')]);
    await expect(git(repo, ['rev-parse', 'HEAD'], { timeoutMs: 300 })).rejects.toThrow(/^git rev-parse timed out after 0\.3s/);
  });

  it('git_Timeout_KillsGitsWholeProcessGroup (n2)', async () => {
    // A stand-in git whose child (like index-pack or upload-pack) would outlive it.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const pidFile = join(root, 'child.pid');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nsleep 60 &\necho $! > "${pidFile}"\nwait\n`);
    chmodSync(join(bin, 'git'), 0o755);
    const saved = process.env.PATH;
    process.env.PATH = `${bin}:${saved}`;
    try {
      await expect(git(repo, ['status'], { timeoutMs: 500 })).rejects.toThrow(/^git status timed out after 0\.5s$/);
    } finally {
      process.env.PATH = saved;
    }
    const pid = Number(readFileSync(pidFile, 'utf8'));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    await vi.waitFor(() => { if (alive()) throw new Error(`child ${pid} still running`); }, { timeout: 2000 });
  });

  it('git_InheritedGitEnv_IsIgnored', async () => {
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = join(root, 'nope');
    try {
      const { stdout } = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
      expect(stdout.trim()).toBe('main');
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });
});

describe('gitEnv', () => {
  const NO_OWNER_CONFIG = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  it('gitEnv_Always_KeepsOnlyBasicsAndToken', () => {
    const env = gitEnv({ PATH: '/bin', HOME: '/h', LANG: 'C', ANTHROPIC_API_KEY: 'k', GITHUB_TOKEN: 'g', GIT_DIR: '/x' }, 'tok');
    expect(Object.keys(env).sort()).toEqual([
      'GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_VALUE_0', 'GIT_TERMINAL_PROMPT',
      'HOME', 'LANG', 'PATH',
    ]);
    expect(env).toMatchObject({ ...NO_OWNER_CONFIG, GIT_TERMINAL_PROMPT: '0' });
  });

  it('gitEnv_NoToken_HasNoConfigVars', () => {
    expect(gitEnv({ PATH: '/bin' })).toEqual({ PATH: '/bin', ...NO_OWNER_CONFIG, GIT_TERMINAL_PROMPT: '0' });
  });

  it('gitTimeoutMs_NetworkOpsGetLonger', () => {
    for (const sub of ['clone', 'fetch', 'push']) expect(gitTimeoutMs([sub, 'x'])).toBe(10 * 60 * 1000);
    for (const sub of ['rev-parse', 'diff', 'worktree', 'init']) expect(gitTimeoutMs([sub])).toBe(2 * 60 * 1000);
    expect(gitTimeoutMs(['-c', 'protocol.file.allow=always', 'fetch', 'x'])).toBe(10 * 60 * 1000);
  });
});
