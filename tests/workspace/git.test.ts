import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, gitEnv } from '../../src/workspace/git.ts';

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
  it('gitEnv_Always_KeepsOnlyBasicsAndToken', () => {
    const env = gitEnv({ PATH: '/bin', HOME: '/h', LANG: 'C', ANTHROPIC_API_KEY: 'k', GITHUB_TOKEN: 'g', GIT_DIR: '/x' }, 'tok');
    expect(Object.keys(env).sort()).toEqual([
      'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_TERMINAL_PROMPT', 'HOME', 'LANG', 'PATH',
    ]);
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
  });

  it('gitEnv_NoToken_HasNoConfigVars', () => {
    expect(gitEnv({ PATH: '/bin' })).toEqual({ PATH: '/bin', GIT_TERMINAL_PROMPT: '0' });
  });
});
