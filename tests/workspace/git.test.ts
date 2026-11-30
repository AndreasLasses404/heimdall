import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  NETWORK_ENV_KEYS, configureGitEnv, configureGitGroups, git, gitEnv, gitTimeoutMs, killAllGit, readProcStat, reapGitGroups, resetGitForTests,
} from '../../src/workspace/git.ts';
import type { GitGroupRecord } from '../../src/workspace/git.ts';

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

  describe('killAllGit', () => {
    let bin: string;
    let pidFile: string;
    let saved: string | undefined;
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const standIn = (body: string) => {
      writeFileSync(join(bin, 'git'), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, 'git'), 0o755);
    };

    beforeEach(() => {
      resetGitForTests();
      bin = join(root, 'bin');
      mkdirSync(bin);
      pidFile = join(root, 'child.pid');
      saved = process.env.PATH;
      process.env.PATH = `${bin}:${saved}`;
    });
    afterEach(() => {
      process.env.PATH = saved;
      killAllGit();
      resetGitForTests();
    });

    it('killAllGit_LiveGit_KillsItsWholeGroupAndRejects', async () => {
      standIn(`sleep 60 &\necho $! > "${pidFile}"\nwait`);
      const running = git(repo, ['status'], { timeoutMs: 30_000 });
      const settled = running.then(() => 'resolved', (e: Error) => e.message);
      await vi.waitFor(() => { if (!existsSync(pidFile) || !readFileSync(pidFile, 'utf8').trim()) throw new Error('not started'); }, { timeout: 2000 });
      const pid = Number(readFileSync(pidFile, 'utf8'));
      expect(alive(pid)).toBe(true);

      killAllGit();

      expect(await settled).toContain('shutting down');
      await vi.waitFor(() => { if (alive(pid)) throw new Error(`child ${pid} still running`); }, { timeout: 2000 });
    });

    it('git_AfterKillAllGit_RejectsAtOnceWithoutSpawning', async () => {
      standIn(`echo ran > "${marker}"`);
      killAllGit();
      await expect(git(repo, ['status'])).rejects.toThrow(/shutting down/);
      expect(existsSync(marker)).toBe(false);
    });

    it('git_LiveChild_IsRecordedWithStartTimeAndRemovedOnClose', async () => {
      const file = join(root, 'git-groups.json');
      configureGitGroups(file);
      standIn(`sleep 60 &\necho $! > "${pidFile}"\nwait`);
      const running = git(repo, ['status'], { timeoutMs: 30_000 });
      const settled = running.catch(() => {});
      await vi.waitFor(() => { if (!existsSync(file) || JSON.parse(readFileSync(file, 'utf8')).length === 0) throw new Error('not recorded'); }, { timeout: 2000 });
      const [rec] = JSON.parse(readFileSync(file, 'utf8')) as GitGroupRecord[];
      expect(readProcStat(rec!.pid)).toMatchObject({ start: rec!.start, pgrp: rec!.pid });
      expect(statSync(file).mode & 0o777).toBe(0o600);

      process.kill(-rec!.pid, 'SIGKILL');
      await settled;
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([]);
    });

    it('git_WithoutConfiguredFile_WritesNoFile', async () => {
      await git(repo, ['status']);
      expect(readdirSync(root).filter((f) => f.includes('git-groups'))).toEqual([]);
    });
  });

  describe('reapGitGroups', () => {
    const spawned: number[] = [];
    afterEach(() => { for (const pid of spawned) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } } spawned.length = 0; });
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const detached = () => {
      const c = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
      c.unref();
      spawned.push(c.pid!);
      return c;
    };
    const exited = (c: ReturnType<typeof detached>) => new Promise<void>((res) => c.once('exit', () => res()));

    it('reapGitGroups_RecordedGroupWithMatchingStartTime_IsKilledAndFileCleared', async () => {
      const file = join(root, 'git-groups.json');
      const c = detached();
      const stat = readProcStat(c.pid!)!;
      writeFileSync(file, JSON.stringify([{ pid: c.pid, start: stat.start }]));
      const logs: string[] = [];

      reapGitGroups(file, (m) => logs.push(m));

      await exited(c);
      expect(alive(c.pid!)).toBe(false);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(String(c.pid));
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([]);
    });

    it('reapGitGroups_StartTimeDiffers_KillsNothing', () => {
      const file = join(root, 'git-groups.json');
      const c = detached();
      const stat = readProcStat(c.pid!)!;
      writeFileSync(file, JSON.stringify([{ pid: c.pid, start: String(Number(stat.start) + 1) }, { pid: 2 ** 22 + 12345, start: '1' }]));
      const logs: string[] = [];

      reapGitGroups(file, (m) => logs.push(m));

      expect(alive(c.pid!)).toBe(true);
      expect(logs).toEqual([]);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([]);
    });

    it('reapGitGroups_NoFile_IsANoOp', () => {
      reapGitGroups(join(root, 'absent.json'), () => { throw new Error('must not log'); });
      expect(existsSync(join(root, 'absent.json'))).toBe(false);
    });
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

  it('NETWORK_ENV_KEYS_IsTheFixedProxyAndCaList', () => {
    expect([...NETWORK_ENV_KEYS]).toEqual([
      'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy',
      'SSL_CERT_FILE', 'SSL_CERT_DIR', 'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH',
    ]);
  });

  it('gitEnv_InheritOn_PassesProxyAndCaOnly', () => {
    const base = {
      PATH: '/bin', HTTPS_PROXY: 'http://u:p@proxy:3128', SSL_CERT_FILE: '/ca.pem', http_proxy: 'http://proxy:3128',
      ANTHROPIC_API_KEY: 'k', GITHUB_TOKEN: 'g', GIT_DIR: '/x', GIT_SSL_NO_VERIFY: '1', GIT_PROXY_COMMAND: 'evil',
    };
    const env = gitEnv(base, undefined, true);
    expect(env).toEqual({
      PATH: '/bin', HTTPS_PROXY: 'http://u:p@proxy:3128', SSL_CERT_FILE: '/ca.pem', http_proxy: 'http://proxy:3128',
      ...NO_OWNER_CONFIG, GIT_TERMINAL_PROMPT: '0',
    });
    for (const k of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'GIT_DIR', 'GIT_SSL_NO_VERIFY', 'GIT_PROXY_COMMAND']) expect(env).not.toHaveProperty(k);
  });

  it('gitEnv_InheritOff_IgnoresProxyAndCa', () => {
    const base = { PATH: '/bin', HTTPS_PROXY: 'http://proxy', SSL_CERT_FILE: '/ca.pem' };
    expect(gitEnv(base)).toEqual({ PATH: '/bin', ...NO_OWNER_CONFIG, GIT_TERMINAL_PROMPT: '0' });
    expect(gitEnv(base, undefined, false)).toEqual(gitEnv(base));
  });

  it('gitEnv_InheritOnWithToken_KeepsTokenAndSafetyVars', () => {
    const env = gitEnv({ PATH: '/bin', HTTPS_PROXY: 'http://proxy' }, 'tok', true);
    const basic = Buffer.from('x-access-token:tok').toString('base64');
    expect(env).toEqual({
      PATH: '/bin', HTTPS_PROXY: 'http://proxy', ...NO_OWNER_CONFIG, GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    });
  });

  describe('configureGitEnv', () => {
    let saved: string | undefined;
    let cwd: string;
    beforeEach(() => {
      saved = process.env.HTTPS_PROXY;
      process.env.HTTPS_PROXY = 'http://proxy.test:3128';
      cwd = mkdtempSync(join(tmpdir(), 'heimdall-genv-'));
    });
    afterEach(() => {
      resetGitForTests();
      if (saved === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = saved;
      rmSync(cwd, { recursive: true, force: true });
    });
    // An alias starting with `!` runs a shell, so `env` shows exactly what the spawned git got.
    const childEnv = async () => (await git(cwd, ['-c', 'alias.showenv=!env', 'showenv'])).stdout;

    it('git_ConfiguredOn_GetsProxyVar_ResetTurnsItOff', async () => {
      expect(await childEnv()).not.toContain('HTTPS_PROXY=');
      configureGitEnv(true);
      expect(await childEnv()).toContain('HTTPS_PROXY=http://proxy.test:3128');
      resetGitForTests();
      expect(await childEnv()).not.toContain('HTTPS_PROXY=');
    });
  });

  it('gitTimeoutMs_NetworkOpsGetLonger', () => {
    for (const sub of ['clone', 'fetch', 'push']) expect(gitTimeoutMs([sub, 'x'])).toBe(10 * 60 * 1000);
    for (const sub of ['rev-parse', 'diff', 'worktree', 'init']) expect(gitTimeoutMs([sub])).toBe(2 * 60 * 1000);
    expect(gitTimeoutMs(['-c', 'protocol.file.allow=always', 'fetch', 'x'])).toBe(10 * 60 * 1000);
  });
});
