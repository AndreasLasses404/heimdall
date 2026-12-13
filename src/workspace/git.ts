import { spawn } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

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

/**
 * Proxy and CA variables copied from Heimdall's environment into git's, only when git.inheritNetworkEnv is on.
 * Deliberately fixed: no GIT_SSL_NO_VERIFY, GIT_PROXY_COMMAND, GIT_CONFIG_* or GIT_DIR. Values may hold credentials
 * (http://user:pass@host), so they are never logged.
 */
export const NETWORK_ENV_KEYS = [
  'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH',
] as const;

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
export function gitEnv(base: NodeJS.ProcessEnv, token?: string, inheritNetworkEnv = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const k of ENV_KEYS) if (base[k] !== undefined) env[k] = base[k];
  if (inheritNetworkEnv) for (const k of NETWORK_ENV_KEYS) if (base[k] !== undefined) env[k] = base[k];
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

const MAX_OUTPUT = 64 * 1024 * 1024;

// ---- live git process groups ----
// Every git is its own session/process-group leader (pgid == pid), so Ctrl-C never reaches it. Heimdall therefore
// tracks the groups itself: killAllGit() ends them on shutdown, and a file under the Heimdall home lets the next
// start reap groups orphaned by a crash or kill -9.

type Live = { start: string | undefined; kill: (why: Error) => void };
const live = new Map<number, Live>();
let shuttingDown = false;
let groupsFile: string | undefined;
let inheritNetworkEnvSetting = false;

export type GitGroupRecord = { pid: number; start: string };

/**
 * Process start time (field 22 of /proc/<pid>/stat, clock ticks since boot) and process group (field 5).
 * Field 2 (comm) sits in parentheses and may contain spaces, so split after the last ')'.
 */
export function readProcStat(pid: number): { start: string; pgrp: number } | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = stat.slice(stat.lastIndexOf(')') + 2).trim().split(' '); // rest[0] is field 3
    const start = rest[19];
    const pgrp = Number(rest[2]);
    return start === undefined || start === '' || !Number.isInteger(pgrp) ? undefined : { start, pgrp };
  } catch {
    return undefined;
  }
}

function writeJson(file: string, records: GitGroupRecord[]): void {
  try {
    // Synchronous (the file is tiny) so a kill -9 right after spawn still leaves the record; rename avoids a torn file.
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(records), { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // Best effort: the registry file must never make git itself fail.
  }
}

function writeGroups(): void {
  if (!groupsFile) return;
  const records: GitGroupRecord[] = [];
  for (const [pid, l] of live) if (l.start !== undefined) records.push({ pid, start: l.start });
  writeJson(groupsFile, records);
}

function killPid(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

/**
 * Configures where live git groups are recorded and (re-)arms git(), which a previous killAllGit() disabled.
 * Called once from start(); without it git() works but writes no file.
 */
export function configureGitGroups(file: string | undefined): void {
  groupsFile = file;
  shuttingDown = false;
}

/** Sets whether git also gets the proxy and CA variables (NETWORK_ENV_KEYS) from Heimdall's environment. Called from start(). */
export function configureGitEnv(inherit: boolean): void {
  inheritNetworkEnvSetting = inherit;
}

/** SIGKILLs every live git process group; afterwards git() rejects at once until configureGitGroups() re-arms it. */
export function killAllGit(): void {
  shuttingDown = true;
  const entries = [...live];
  live.clear();
  for (const [pid, l] of entries) {
    killPid(pid);
    l.kill(new Error('git was killed: Heimdall is shutting down'));
  }
  writeGroups();
}

/** Test-only: forget every tracked group, drop the file path and re-arm git(). */
export function resetGitForTests(): void {
  live.clear();
  shuttingDown = false;
  groupsFile = undefined;
  inheritNetworkEnvSetting = false;
}

/**
 * Kills git groups a previous Heimdall left behind (crash, kill -9) and clears the file. An entry is only killed
 * when the pid still has the recorded start time and leads its own group: a reused pid never matches.
 */
export function reapGitGroups(file: string, log: (message: string) => void): void {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return; // nothing recorded
  }
  let records: unknown;
  try {
    records = JSON.parse(raw);
  } catch {
    records = [];
  }
  for (const r of Array.isArray(records) ? records : []) {
    const { pid, start } = (r ?? {}) as Partial<GitGroupRecord>;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1 || typeof start !== 'string') continue;
    const stat = readProcStat(pid);
    if (!stat || stat.start !== start || stat.pgrp !== pid) continue;
    killPid(pid);
    log(`killed git process group ${pid} left over from a previous run`);
  }
  writeJson(file, []);
}

/**
 * Runs git in its own process group, so a timeout kills git and every child it started (index-pack,
 * upload-pack, rev-list…) instead of orphaning them.
 */
export function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<{ stdout: string }> {
  const timeout = opts.timeoutMs ?? gitTimeoutMs(args);
  const full = gitArgs(args);
  if (shuttingDown) return Promise.reject(new Error('git refused: Heimdall is shutting down'));
  return new Promise((resolve, reject) => {
    const child = spawn('git', full, { cwd, env: gitEnv(process.env, opts.token, inheritNetworkEnvSetting), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let failure: Error | undefined;
    const killGroup = (why: Error) => {
      failure ??= why;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const pid = child.pid;
    if (pid !== undefined) {
      // If the child already exited, /proc has no entry and nothing gets recorded (it can't be orphaned either).
      live.set(pid, { start: readProcStat(pid)?.start, kill: killGroup });
      writeGroups();
    }
    const timer = setTimeout(() => {
      const sub = args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-c') ?? 'command';
      killGroup(new Error(`git ${sub} timed out after ${timeout / 1000}s`));
    }, timeout);
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) killGroup(new Error(`git ${args[0] ?? ''} produced more than 64 MB of output`));
      else into.push(chunk);
    };
    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(err));
    child.on('error', (e) => killGroup(e));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (pid !== undefined && live.delete(pid)) writeGroups();
      if (failure) reject(failure);
      else if (code !== 0) reject(Object.assign(new Error(`Command failed: git ${full.join(' ')}\n${Buffer.concat(err).toString()}`), { exitCode: code }));
      else resolve({ stdout: Buffer.concat(out).toString() });
    });
  });
}
