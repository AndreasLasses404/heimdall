import { spawn } from 'node:child_process';
import { createWriteStream, lstatSync, readlinkSync } from 'node:fs';

export type ExportLimits = { maxBytes: number; timeoutMs: number };

export const DEFAULT_EXPORT_LIMITS: ExportLimits = { maxBytes: 500 * 1024 * 1024, timeoutMs: 2 * 60 * 1000 };

// System dirs git needs, bound read-only (or recreated as the same symlink on merged-/usr systems).
const SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64'];

function systemBinds(): string[] {
  const args: string[] = [];
  for (const dir of SYSTEM_DIRS) {
    let st;
    try {
      st = lstatSync(dir);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) args.push('--symlink', readlinkSync(dir), dir);
    else if (st.isDirectory()) args.push('--ro-bind', dir, dir);
  }
  return args;
}

/**
 * bwrap args for running git against an untrusted repo: no network, no home, no /mnt, no Heimdall state.
 * The jail sees the system dirs and `repo` (read-only), nothing else, so whatever Eitri's .git redirects to
 * (alternates, a gitfile, a symlink, commondir) can only resolve inside `repo`.
 */
export function jailArgs(repo: string, command: string[]): string[] {
  return [
    '--unshare-all', '--die-with-parent', '--new-session',
    ...systemBinds(),
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
    '--ro-bind', repo, repo,
    '--clearenv',
    '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'HOME', '/nonexistent',
    '--setenv', 'LANG', 'C',
    '--setenv', 'GIT_CONFIG_GLOBAL', '/dev/null',
    '--setenv', 'GIT_CONFIG_NOSYSTEM', '1',
    '--setenv', 'GIT_TERMINAL_PROMPT', '0',
    '--chdir', repo,
    ...command,
  ];
}

const MB = 1024 * 1024;
export const sizeLabel = (bytes: number): string => (bytes >= MB ? `${Math.round(bytes / MB)} MB` : `${bytes}-byte`);

export type BundleExporter = (repo: string, outFile: string, limits: ExportLimits) => Promise<void>;

/**
 * Write a bundle of `repo`'s HEAD to `outFile`, made by git inside the jail. Rejects with a readable reason;
 * settles only once both the jailed process and the output file are done (a write error kills the jail).
 */
export const exportBundle: BundleExporter = (repo, outFile, limits) => new Promise((resolve, reject) => {
  const child = spawn('bwrap', jailArgs(repo, ['git', '-C', repo, 'bundle', 'create', '-q', '-', 'HEAD']), {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = createWriteStream(outFile, { mode: 0o600 });
  let bytes = 0;
  let stderr = '';
  let failure: string | undefined;
  let exitCode: number | null | undefined;
  let outDone = false;
  const fail = (why: string) => {
    if (failure === undefined) failure = why;
    child.kill('SIGKILL');
  };
  const settle = () => {
    if (exitCode === undefined || !outDone) return;
    if (failure === undefined && exitCode !== 0) {
      failure = stderr.trim().split('\n').filter(Boolean).slice(-3).join('; ') || `exit code ${exitCode}`;
    }
    if (failure === undefined) resolve();
    else reject(new Error(failure));
  };
  const timer = setTimeout(() => fail(`timed out after ${limits.timeoutMs / 1000}s`), limits.timeoutMs);

  out.on('error', (e) => {
    fail(`could not write the bundle: ${e.message}`);
    outDone = true;
    settle();
  });
  out.on('finish', () => { outDone = true; settle(); });
  child.stdout.on('data', (chunk: Buffer) => {
    if (failure !== undefined) return;
    bytes += chunk.length;
    if (bytes > limits.maxBytes) {
      fail(`the bundle is larger than the ${sizeLabel(limits.maxBytes)} import limit`);
      return;
    }
    if (!out.write(chunk)) {
      child.stdout.pause();
      out.once('drain', () => child.stdout.resume());
    }
  });
  child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 4096) stderr += chunk.toString(); });
  child.on('error', (e) => fail(e.message));
  child.on('close', (code) => {
    clearTimeout(timer);
    exitCode = code;
    if (!out.destroyed && !out.writableEnded) out.end();
    settle();
  });
});
