import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type GitOptions = { token?: string; timeoutMs?: number };
export type GitRunner = (cwd: string, args: string[], opts?: GitOptions) => Promise<{ stdout: string }>;

// Defense in depth: Heimdall runs git only in repos no agent can write (see Workspaces), and these
// overrides beat a repo's .git/config so even a planted config could not make it run hooks or drivers.
export const SAFE_GIT_CONFIG: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'diff.external=',
  '-c', 'core.sshCommand=',
];

// Subcommands that would run an external diff driver or textconv filter.
const DIFF_COMMANDS = new Set(['diff', 'log', 'show']);

const ENV_KEYS = ['PATH', 'HOME', 'LANG'] as const;

// Network subcommands get longer than local ones; a hung git (e.g. a FIFO in a repo) never wedges Heimdall.
const NETWORK_COMMANDS = new Set(['clone', 'fetch', 'push']);
const NETWORK_TIMEOUT_MS = 10 * 60 * 1000;
const LOCAL_TIMEOUT_MS = 2 * 60 * 1000;

export function gitTimeoutMs(args: string[]): number {
  let i = 0;
  while (args[i] === '-c') i += 2; // skip leading `-c key=value` pairs
  return NETWORK_COMMANDS.has(args[i] ?? '') ? NETWORK_TIMEOUT_MS : LOCAL_TIMEOUT_MS;
}

/**
 * Minimal child env: nothing inherited from Heimdall's process (no GIT_* overrides, no secrets) except the basics.
 * The owner's ~/.gitconfig and the system config never apply (no lfs filters, credential helpers, insteadOf).
 */
export function gitEnv(base: NodeJS.ProcessEnv, token?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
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

export async function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<{ stdout: string }> {
  const timeout = opts.timeoutMs ?? gitTimeoutMs(args);
  try {
    const { stdout } = await execFileAsync('git', gitArgs(args), {
      cwd, env: gitEnv(process.env, opts.token), maxBuffer: 64 * 1024 * 1024, timeout, killSignal: 'SIGKILL',
    });
    return { stdout: String(stdout) };
  } catch (e) {
    if ((e as { killed?: boolean }).killed) {
      const sub = args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-c') ?? 'command';
      throw new Error(`git ${sub} timed out after ${timeout / 1000}s`);
    }
    throw e;
  }
}
