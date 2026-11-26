import { describe, expect, it } from 'vitest';
import { agentEnv, buildSandbox, preflight } from '../../src/guardrails/sandbox.ts';

const args = {
  workspaceRoot: '/home/u/.heimdall/workspaces/o-r/t1',
  tmpDir: '/home/u/.heimdall/tmp/t1',
  home: '/home/u',
  heimdallHome: '/home/u/.heimdall',
  allowedDomains: ['api.github.com'],
  writable: true,
  exists: (p: string) => ['/home/u/.nvm', '/home/u/.cache', '/home/u/.cargo'].includes(p),
  isFile: () => false,
};
const WS = args.workspaceRoot;
const TMP = args.tmpDir;

describe('buildSandbox', () => {
  it('writable sandbox allows workspace and tmp', () => {
    expect(buildSandbox(args).filesystem?.allowWrite).toEqual([WS, TMP]);
  });
  it('read-only sandbox allows only tmp', () => {
    expect(buildSandbox({ ...args, writable: false }).filesystem?.allowWrite).toEqual([TMP]);
  });
  it('denies reading the whole home and /mnt, keeping explicit credential denies', () => {
    const deny = buildSandbox(args).filesystem?.denyRead ?? [];
    expect(deny).toEqual(expect.arrayContaining(['/home/u', '/mnt', '/home/u/.heimdall']));
    for (const f of ['.npmrc', '.pypirc', '.docker', '.kube', '.gitconfig', '.git-credentials', '.bash_history', '.zsh_history',
      '.ssh', '.config', '.aws', '.netrc', '.claude', '.cargo/credentials.toml']) {
      expect(deny).toContain(`/home/u/${f}`);
    }
  });
  it('re-allows reading the workspace, tmp and only the toolchain dirs that exist', () => {
    const allow = buildSandbox(args).filesystem?.allowRead;
    expect(allow).toEqual([WS, TMP, '/home/u/.nvm', '/home/u/.cache', '/home/u/.cargo']);
  });
  it('extra allowRead paths are added after workspace and tmp', () => {
    const allow = buildSandbox({ ...args, allowRead: ['/home/u/.heimdall/workspaces/o-r/t1/.git'], exists: () => false }).filesystem?.allowRead;
    expect(allow).toEqual([WS, TMP, '/home/u/.heimdall/workspaces/o-r/t1/.git']);
  });
  it('denies writes to the workspace git hooks and config', () => {
    expect(buildSandbox(args).filesystem?.denyWrite).toEqual([`${WS}/.git/hooks`, `${WS}/.git/config`]);
  });
  it('denies writes to a worktree .git pointer file', () => {
    const s = buildSandbox({ ...args, isFile: (p) => p === `${WS}/.git` });
    expect(s.filesystem?.denyWrite).toEqual([`${WS}/.git`]);
  });
  it('denyRead contains ssh and heimdall home', () => {
    const deny = buildSandbox(args).filesystem?.denyRead;
    expect(deny).toContain('/home/u/.ssh');
    expect(deny).toContain('/home/u/.heimdall');
  });
  it('failIfUnavailable is true and unsandboxed commands are off', () => {
    const s = buildSandbox(args);
    expect(s.enabled).toBe(true);
    expect(s.failIfUnavailable).toBe(true);
    expect(s.allowUnsandboxedCommands).toBe(false);
    expect(s.network?.strictAllowlist).toBe(true);
    expect(s.network?.allowedDomains).toEqual(['api.github.com']);
    expect(s.credentials?.envVars?.map((e) => e.name)).toEqual(['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'GH_TOKEN']);
  });
});

describe('agentEnv', () => {
  it('drops GITHUB_TOKEN and arbitrary vars', () => {
    const env = agentEnv({ PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 'x', FOO: 'y' }, 'k');
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'k', CLAUDE_AGENT_SDK_CLIENT_APP: 'heimdall/0.1' });
  });
  it('falls back to base ANTHROPIC_API_KEY, and omits it when neither is set', () => {
    expect(agentEnv({ ANTHROPIC_API_KEY: 'base' }).ANTHROPIC_API_KEY).toBe('base');
    expect(agentEnv({ ANTHROPIC_API_KEY: 'base' }, 'arg').ANTHROPIC_API_KEY).toBe('arg');
    expect('ANTHROPIC_API_KEY' in agentEnv({})).toBe(false);
  });
});

describe('preflight', () => {
  it('reports missing bwrap', () => {
    expect(preflight((cmd) => ({ ok: !cmd.startsWith('bwrap') }))).toEqual({ ok: false, missing: ['bubblewrap'] });
  });
  it('reports both missing', () => {
    expect(preflight(() => ({ ok: false }))).toEqual({ ok: false, missing: ['bubblewrap', 'socat'] });
  });
  it.skipIf(process.platform !== 'linux')('passes with the real runner', () => {
    expect(preflight()).toEqual({ ok: true });
  });
});
