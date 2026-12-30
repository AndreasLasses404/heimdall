import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { SandboxSettings } from '@anthropic-ai/claude-agent-sdk';
import type { HeimdallConfig } from '../config/config.ts';

// Toolchains Bash commonly needs from the home dir; re-allowed for reading when they exist.
const TOOLCHAIN_DIRS = ['.nvm', '.npm', '.cache', '.cargo', '.rustup', '.local', 'go', '.pyenv', '.bun'];
// Credential and history files, denied explicitly on top of the blanket home deny.
const SECRET_HOME_PATHS = [
  '.ssh', '.config', '.aws', '.netrc', '.claude',
  '.npmrc', '.pypirc', '.docker', '.kube', '.gitconfig', '.git-credentials', '.bash_history', '.zsh_history',
  '.cargo/credentials', '.cargo/credentials.toml',
];

const defaultIsFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

// OS-level (bubblewrap) jail for every agent Bash command. Fails closed:
// if the sandbox cannot start, the command does not run.
// Reads: the whole home and /mnt are denied; the workspace, tmp, any extra
// `allowRead` paths and the existing toolchain dirs are re-allowed.
// Writes: the workspace (when writable) and tmp, never its git hooks/config
// (defense in depth: Heimdall's own git never runs in an agent-writable repo, see Workspaces).
export function buildSandbox(args: {
  workspaceRoot: string;
  tmpDir: string;
  home: string;
  heimdallHome: string;
  allowedDomains: string[];
  writable: boolean;
  allowRead?: string[];
  exists?: (path: string) => boolean;
  isFile?: (path: string) => boolean;
}): SandboxSettings {
  const { workspaceRoot, tmpDir, home, heimdallHome, allowedDomains, writable } = args;
  const exists = args.exists ?? existsSync;
  const isFile = args.isFile ?? defaultIsFile;
  const dotGit = join(workspaceRoot, '.git');
  // A worktree's .git is a pointer file: deny rewriting it. A clone's .git is a dir: deny its hooks and config.
  const denyWrite = isFile(dotGit) ? [dotGit] : [join(dotGit, 'hooks'), join(dotGit, 'config')];
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: {
      allowWrite: writable ? [workspaceRoot, tmpDir] : [tmpDir],
      denyWrite,
      denyRead: [home, '/mnt', heimdallHome, ...SECRET_HOME_PATHS.map((p) => join(home, p))],
      allowRead: [
        workspaceRoot, tmpDir, ...(args.allowRead ?? []),
        ...TOOLCHAIN_DIRS.map((d) => join(home, d)).filter((p) => exists(p)),
      ],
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

// The sandbox denies ~/.gitconfig and keeps .git/config read-only, so agents' git commits need an identity from the env.
const GIT_NAME = 'Heimdall Eitri';
const GIT_EMAIL = 'eitri@heimdall.local';

// Allowlist env for the SDK process (the Claude Code process itself is not inside the
// Bash sandbox). HOME stays so the SDK finds the owner's Claude Code login.
// Subscription mode never passes an API key, so the SDK uses that login; the allowlist
// already drops ANTHROPIC_AUTH_TOKEN and any other credential var.
// apiKey mode: the key is needed by the SDK itself; the sandbox's credentials config denies it to Bash.
// An empty anthropicApiKey counts as unset, as in apiKeyMissing.
export function agentEnv(
  base: NodeJS.ProcessEnv,
  auth: Pick<HeimdallConfig, 'auth' | 'anthropicApiKey'>,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) if (base[k] !== undefined) env[k] = base[k];
  if (auth.auth === 'apiKey') {
    const key = auth.anthropicApiKey || base.ANTHROPIC_API_KEY;
    if (key) env.ANTHROPIC_API_KEY = key;
  }
  env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = GIT_NAME;
  env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = GIT_EMAIL;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'heimdall/0.1';
  // The owner's claude.ai connectors (Docs, Gmail, ...) load from the login itself, not from settings.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';
  return env;
}
