import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config/config.ts';
import type { HeimdallConfig } from '../config/config.ts';
import { openDb } from '../db/db.ts';
import { git } from '../workspace/git.ts';
import { CardStore } from '../well/cardStore.ts';

export type CliIo = { env: NodeJS.ProcessEnv; cwd: string; out: (s: string) => void; err: (s: string) => void };

/** Invalid input from the person running the command: exit code 2. */
export class UsageError extends Error {}

/** owner/name for a GitHub remote URL (https, ssh or scp-style), otherwise undefined. */
export function repoFromRemote(url: string): string | undefined {
  const m = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : undefined;
}

async function checkoutRepo(cwd: string): Promise<string | undefined> {
  try {
    return repoFromRemote((await git(cwd, ['remote', 'get-url', 'origin'])).stdout);
  } catch {
    return undefined; // not a checkout, or no origin
  }
}

function open(cfg: HeimdallConfig): CardStore {
  return new CardStore(openDb(join(cfg.home, 'heimdall.db')), () => cfg.repos);
}

async function add(args: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({
    args, strict: true, allowPositionals: false,
    options: { repo: { type: 'string' }, title: { type: 'string' }, notes: { type: 'string' }, 'notes-file': { type: 'string' } },
  });
  const cfg = loadConfig(io.env);
  if (values.title === undefined) throw new UsageError('--title is required');
  if (values.notes !== undefined && values['notes-file'] !== undefined) throw new UsageError('give --notes or --notes-file, not both');
  const repo = values.repo ?? await checkoutRepo(io.cwd);
  if (repo === undefined) {
    throw new UsageError(`no --repo given and ${io.cwd} is not a GitHub checkout; configured repos: ${cfg.repos.join(', ') || '(none)'}`);
  }
  const notes = values['notes-file'] !== undefined ? readFileSync(values['notes-file'], 'utf8') : values.notes;
  const card = open(cfg).add({ repo, title: values.title, ...(notes === undefined ? {} : { notes }) }, 'cli');
  io.out(`Added ${card.id}: ${card.title} (${card.repo})`);
  return 0;
}

async function list(args: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: { repo: { type: 'string' } } });
  const cards = open(loadConfig(io.env));
  let n = 0;
  let cursor: string | undefined;
  do {
    const page = cards.list({ repo: values.repo, limit: 200, cursor });
    for (const c of page.items) io.out(`${++n} ${c.id} ${c.repo} ${c.title}`);
    cursor = page.nextCursor;
  } while (cursor);
  return 0;
}

export const WELL_USAGE = [
  'heimdall well add --title <title> [--repo owner/name] [--notes <text> | --notes-file <path>]',
  'heimdall well list [--repo owner/name]',
];

export async function well(args: string[], io: CliIo): Promise<number> {
  const [cmd, ...rest] = args;
  if (cmd === 'add') return add(rest, io);
  if (cmd === 'list') return list(rest, io);
  throw new UsageError(`unknown well command: ${cmd ?? '(none)'}`);
}
