import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config/config.ts';
import type { HeimdallConfig } from '../config/config.ts';
import { openDb } from '../db/db.ts';
import { git } from '../workspace/git.ts';
import { createGitHubClient } from '../github/githubClient.ts';
import { RepoRegistry } from '../repos/repoRegistry.ts';
import type { RepoLister } from '../repos/repoRegistry.ts';
import { CardStore, checkRepoName } from '../well/cardStore.ts';
import { parseTodo } from '../well/importTodo.ts';

export type CliIo = {
  env: NodeJS.ProcessEnv; cwd: string; out: (s: string) => void; err: (s: string) => void;
  /** Where the token's repos come from when the cache misses (default: GitHub, with the configured token). */
  repoLister?: RepoLister;
};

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

type Opened = { cards: CardStore; repos: RepoRegistry };

/** The card store, checked against the repos the token can reach (cached by the server; fetched only on a miss). */
function open(cfg: HeimdallConfig, io: CliIo): Opened {
  const db = openDb(join(cfg.home, 'heimdall.db'));
  const repos = new RepoRegistry(db, io.repoLister ?? createGitHubClient(cfg.githubToken));
  return { cards: new CardStore(db, () => repos.list()), repos };
}

/** Makes sure `repo` is checked against a fresh list when the cache does not have it (the token may have gained it). */
async function knowRepo(repos: RepoRegistry, repo: string): Promise<void> {
  if (repos.includes(repo)) return;
  try {
    await repos.refresh();
  } catch {
    // Offline or GitHub down: the cached list decides, and the store's message names it.
  }
}

async function add(args: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({
    args, strict: true, allowPositionals: false,
    options: { repo: { type: 'string' }, title: { type: 'string' }, notes: { type: 'string' }, 'notes-file': { type: 'string' } },
  });
  const cfg = loadConfig(io.env);
  if (values.title === undefined) throw new UsageError('--title is required');
  if (values.notes !== undefined && values['notes-file'] !== undefined) throw new UsageError('give --notes or --notes-file, not both');
  const { cards, repos } = open(cfg, io);
  const repo = values.repo ?? await checkoutRepo(io.cwd);
  if (repo === undefined) {
    await repos.ensure().catch(() => undefined); // for the message only
    throw new UsageError(`no --repo given and ${io.cwd} is not a GitHub checkout; repos your GitHub token can reach: ${repos.list().join(', ') || '(none)'}`);
  }
  await knowRepo(repos, repo);
  const notes = values['notes-file'] !== undefined ? readFileSync(values['notes-file'], 'utf8') : values.notes;
  const card = cards.add({ repo, title: values.title, ...(notes === undefined ? {} : { notes }) }, 'cli');
  io.out(`Added ${card.id}: ${card.title} (${card.repo})`);
  return 0;
}

async function list(args: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: { repo: { type: 'string' } } });
  const { cards, repos } = open(loadConfig(io.env), io);
  if (values.repo !== undefined) {
    checkRepoName(values.repo); // a malformed name is rejected without asking GitHub
    await knowRepo(repos, values.repo);
    cards.checkRepo(values.repo); // so an empty list never means "unknown repo"
  }
  let n = 0;
  let cursor: string | undefined;
  do {
    const page = cards.list({ repo: values.repo, limit: 200, cursor });
    for (const c of page.items) io.out(`${++n} ${c.id} ${c.repo} ${c.title}`);
    cursor = page.nextCursor;
  } while (cursor);
  return 0;
}

async function importTodo(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: { repo: { type: 'string' } } });
  const [file, ...extra] = positionals;
  if (file === undefined || extra.length > 0) throw new UsageError('give exactly one file to import');
  if (values.repo === undefined) throw new UsageError('--repo is required for import-todo');
  const repo = values.repo;
  const { cards, repos } = open(loadConfig(io.env), io);
  await knowRepo(repos, repo);
  if (cards.hasOrigin(repo, 'import')) throw new UsageError(`${repo} was already imported; the import runs once`);
  const items = parseTodo(readFileSync(file, 'utf8'));
  const added = cards.addAll(items.map((i) => ({ repo, ...i })), 'import');
  io.out(`Imported ${added.length} cards into ${repo}`);
  return 0;
}

export const WELL_USAGE = [
  'heimdall well add --title <title> [--repo owner/name] [--notes <text> | --notes-file <path>]',
  'heimdall well list [--repo owner/name]',
  'heimdall well import-todo <file> --repo owner/name   (one time)',
];

export async function well(args: string[], io: CliIo): Promise<number> {
  const [cmd, ...rest] = args;
  if (cmd === 'add') return add(rest, io);
  if (cmd === 'list') return list(rest, io);
  if (cmd === 'import-todo') return importTodo(rest, io);
  throw new UsageError(`unknown well command: ${cmd ?? '(none)'}`);
}
