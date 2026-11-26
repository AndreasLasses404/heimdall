import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type GitRunner = (cwd: string, args: string[], opts?: { token?: string }) => Promise<{ stdout: string }>;

// Thor can write inside his workspace, so the repo-local config and hooks are
// untrusted. These overrides beat .git/config and keep Heimdall's own
// (unsandboxed, token-carrying) git from running anything an agent planted.
export const SAFE_GIT_CONFIG: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'diff.external=',
  '-c', 'core.sshCommand=',
];

// Subcommands that would run an external diff driver or textconv filter.
const DIFF_COMMANDS = new Set(['diff', 'log', 'show']);

const ENV_KEYS = ['PATH', 'HOME', 'LANG'] as const;

/** Minimal child env: nothing inherited from Heimdall's process (no GIT_* overrides, no secrets) except the basics. */
export function gitEnv(base: NodeJS.ProcessEnv, token?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0' };
  for (const k of ENV_KEYS) if (base[k] !== undefined) env[k] = base[k];
  if (token) {
    // The token travels only in the child's environment (never argv, never .git/config).
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
    env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basic}`;
  }
  return env;
}

export function gitArgs(args: string[]): string[] {
  const [sub, ...rest] = args;
  const safeSub = sub !== undefined && DIFF_COMMANDS.has(sub) ? [sub, '--no-ext-diff', '--no-textconv', ...rest] : args;
  return [...SAFE_GIT_CONFIG, ...safeSub];
}

export async function git(cwd: string, args: string[], opts: { token?: string } = {}): Promise<{ stdout: string }> {
  const { stdout } = await execFileAsync('git', gitArgs(args), { cwd, env: gitEnv(process.env, opts.token), maxBuffer: 64 * 1024 * 1024 });
  return { stdout: String(stdout) };
}
