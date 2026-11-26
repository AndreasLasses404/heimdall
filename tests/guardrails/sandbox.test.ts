import { describe, expect, it } from 'vitest';
import { agentEnv, buildSandbox, preflight } from '../../src/guardrails/sandbox.ts';

const args = {
  workspaceRoot: '/ws/repo',
  tmpDir: '/ws/tmp',
  home: '/home/u',
  heimdallHome: '/home/u/.heimdall',
  allowedDomains: ['api.github.com'],
  writable: true,
};

describe('buildSandbox', () => {
  it('writable sandbox allows workspace and tmp', () => {
    expect(buildSandbox(args).filesystem?.allowWrite).toEqual(['/ws/repo', '/ws/tmp']);
  });
  it('read-only sandbox allows only tmp', () => {
    expect(buildSandbox({ ...args, writable: false }).filesystem?.allowWrite).toEqual(['/ws/tmp']);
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
