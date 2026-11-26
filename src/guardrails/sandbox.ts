import { spawnSync } from 'node:child_process';
import type { SandboxSettings } from '@anthropic-ai/claude-agent-sdk';

// OS-level (bubblewrap) jail for every agent Bash command. Fails closed:
// if the sandbox cannot start, the command does not run.
export function buildSandbox(args: {
  workspaceRoot: string;
  tmpDir: string;
  home: string;
  heimdallHome: string;
  allowedDomains: string[];
  writable: boolean;
}): SandboxSettings {
  const { workspaceRoot, tmpDir, home, heimdallHome, allowedDomains, writable } = args;
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: {
      allowWrite: writable ? [workspaceRoot, tmpDir] : [tmpDir],
      denyRead: [home + '/.ssh', home + '/.config', home + '/.aws', heimdallHome, home + '/.netrc', home + '/.claude'],
    },
    network: { allowedDomains, strictAllowlist: true },
    credentials: {
      envVars: [
        { name: 'ANTHROPIC_API_KEY', mode: 'deny' },
        { name: 'GITHUB_TOKEN', mode: 'deny' },
        { name: 'GH_TOKEN', mode: 'deny' },
      ],
    },
  };
}

function defaultRun(cmd: string): { ok: boolean } {
  const [file, ...rest] = cmd.split(' ');
  const r = spawnSync(file!, rest, { stdio: 'ignore', timeout: 5000 });
  return { ok: r.status === 0 };
}

export function preflight(run: (cmd: string) => { ok: boolean } = defaultRun): { ok: true } | { ok: false; missing: string[] } {
  const missing: string[] = [];
  if (!run('bwrap --version').ok) missing.push('bubblewrap');
  if (!run('socat -V').ok) missing.push('socat');
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

const ENV_KEYS = ['PATH', 'HOME', 'LANG', 'TERM', 'TMPDIR', 'USER', 'SHELL'] as const;

// Allowlist env for the SDK process. The API key is needed by the SDK itself;
// the sandbox's credentials config denies it to Bash.
export function agentEnv(base: NodeJS.ProcessEnv, anthropicApiKey?: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) if (base[k] !== undefined) env[k] = base[k];
  const key = anthropicApiKey ?? base.ANTHROPIC_API_KEY;
  if (key !== undefined) env.ANTHROPIC_API_KEY = key;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'heimdall/0.1';
  return env;
}
