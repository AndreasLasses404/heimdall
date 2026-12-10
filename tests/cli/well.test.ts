import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli, repoFromRemote } from '../../src/cli/heimdall.ts';
import { openDb } from '../../src/db/db.ts';
import { CardStore } from '../../src/well/cardStore.ts';
import { RepoRegistry } from '../../src/repos/repoRegistry.ts';

const TOKEN = 'ghp_TOPSECRET123';
const BIN = fileURLToPath(new URL('../../src/cli/heimdall.ts', import.meta.url));

describe('heimdall well', () => {
  let root: string;
  let home: string;
  let out: string[];
  let err: string[];
  // What the GitHub token can reach, and how often the CLI asked GitHub for it.
  let tokenRepos: string[];
  let fetches: number;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'heimdall-cli-'));
    home = join(root, 'home');
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ githubToken: TOKEN }), { mode: 0o600 });
    out = []; err = [];
    tokenRepos = ['o/r', 'o/s']; fetches = 0;
    // The server has cached the token's repos before (the child-process tests rely on this: they never reach GitHub).
    await new RepoRegistry(openDb(join(home, 'heimdall.db')), { listRepos: async () => tokenRepos }).refresh();
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const run = (args: string[], cwd = root) =>
    runCli(args, {
      env: { HEIMDALL_HOME: home }, cwd, out: (s) => out.push(s), err: (s) => err.push(s),
      repoLister: { listRepos: async () => { fetches++; return tokenRepos; } },
    });
  const stored = () => new CardStore(openDb(join(home, 'heimdall.db')), () => ['o/r', 'o/s']).list({ limit: 200 }).items;
  const checkout = (remote: string) => {
    const dir = join(root, 'checkout');
    mkdirSync(dir);
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', remote]);
    return dir;
  };

  it('add with --repo writes a cli card', async () => {
    expect(await run(['well', 'add', '--repo', 'o/r', '--title', 'Fix x', '--notes', 'details'])).toBe(0);
    const [card] = stored();
    expect(card).toMatchObject({ repo: 'o/r', title: 'Fix x', notes: 'details', origin: 'cli' });
    expect(out.join('\n')).toBe(`Added ${card!.id}: Fix x (o/r)`);
  });

  it('add infers repo from the checkout origin', async () => {
    const dir = checkout('git@github.com:o/s.git');
    expect(await run(['well', 'add', '--title', 'From checkout'], dir)).toBe(0);
    expect(stored()[0]).toMatchObject({ repo: 'o/s', title: 'From checkout' });
  });

  it('add without --repo outside a checkout exits 2 listing repos', async () => {
    expect(await run(['well', 'add', '--title', 'x'])).toBe(2);
    const msg = err.join('\n');
    expect(msg).toMatch(/--repo/);
    expect(msg).toContain('o/r');
    expect(msg).toContain('o/s');
    expect(msg).not.toMatch(/\n\s+at /);
    expect(stored()).toEqual([]);
  });

  it('add uses the cached token repos without asking GitHub', async () => {
    expect(await run(['well', 'add', '--repo', 'o/r', '--title', 'x'])).toBe(0);
    expect(fetches).toBe(0);
  });

  it('add for a repo not in the cache asks GitHub once, so a repo just added to the token works', async () => {
    tokenRepos = ['o/r', 'o/s', 'o/new'];
    expect(await run(['well', 'add', '--repo', 'o/new', '--title', 'x'])).toBe(0);
    expect(fetches).toBe(1);
    expect(stored().map((c) => c.repo)).toContain('o/new');
  });

  it('with nothing cached yet, add fetches the token repos first', async () => {
    rmSync(join(home, 'heimdall.db'));
    expect(await run(['well', 'add', '--repo', 'o/s', '--title', 'x'])).toBe(0);
    expect(fetches).toBe(1);
  });

  it('add for a repo the token cannot reach exits 2', async () => {
    expect(await run(['well', 'add', '--repo', 'o/x', '--title', 'x'])).toBe(2);
    expect(err.join('\n')).toMatch(/GitHub token can reach: o\/r, o\/s/);
    const dir = checkout('https://github.com/o/x.git');
    expect(await run(['well', 'add', '--title', 'x'], dir)).toBe(2);
    expect(stored()).toEqual([]);
  });

  it('add with an empty title exits 2 with the field message', async () => {
    expect(await run(['well', 'add', '--repo', 'o/r', '--title', '  '])).toBe(2);
    expect(err.join('\n')).toMatch(/title/);
    expect(await run(['well', 'add', '--repo', 'o/r'])).toBe(2);
  });

  it('--notes-file reads the file verbatim', async () => {
    const f = join(root, 'notes.md');
    writeFileSync(f, '- a\n- **b**\n');
    expect(await run(['well', 'add', '--repo', 'o/r', '--title', 't', '--notes-file', f])).toBe(0);
    expect(stored()[0]!.notes).toBe('- a\n- **b**\n');
    expect(await run(['well', 'add', '--repo', 'o/r', '--title', 't', '--notes', 'x', '--notes-file', f])).toBe(2);
  });

  it('list prints cards in order', async () => {
    await run(['well', 'add', '--repo', 'o/r', '--title', 'First']);
    await run(['well', 'add', '--repo', 'o/s', '--title', 'Other']);
    await run(['well', 'add', '--repo', 'o/r', '--title', 'Second']);
    out = [];
    expect(await run(['well', 'list', '--repo', 'o/r'])).toBe(0);
    const ids = stored().filter((c) => c.repo === 'o/r').map((c) => c.id);
    expect(out).toEqual([`1 ${ids[0]} o/r First`, `2 ${ids[1]} o/r Second`]);
    out = [];
    await run(['well', 'list']);
    expect(out).toHaveLength(3);
  });

  it('list --repo for a repo the token cannot reach exits 2 with the add message and prints nothing', async () => {
    expect(await run(['well', 'list', '--repo', 'o/x'])).toBe(2);
    expect(out).toEqual([]);
    expect(err.join('\n')).toMatch(/GitHub token can reach: o\/r, o\/s/);
    expect(fetches).toBe(1);
  });

  it('list --repo for a malformed repo exits 2 without asking GitHub', async () => {
    expect(await run(['well', 'list', '--repo', 'nope'])).toBe(2);
    expect(err.join('\n')).toMatch(/owner\/name/);
    expect(fetches).toBe(0);
  });

  it('list --repo for a repo not in the cache asks GitHub once and exits 0', async () => {
    tokenRepos = ['o/r', 'o/s', 'o/new'];
    expect(await run(['well', 'list', '--repo', 'o/new'])).toBe(0);
    expect(fetches).toBe(1);
    expect(out).toEqual([]);
  });

  it('list --repo for a known repo with no cards exits 0, prints nothing and does not ask GitHub', async () => {
    expect(await run(['well', 'list', '--repo', 'o/r'])).toBe(0);
    expect(out).toEqual([]);
    expect(err).toEqual([]);
    expect(fetches).toBe(0);
  });

  it('list without --repo does not ask GitHub', async () => {
    expect(await run(['well', 'list'])).toBe(0);
    expect(fetches).toBe(0);
  });

  it('unknown commands and a missing config exit with usage or config errors', async () => {
    expect(await run(['nope'])).toBe(2);
    expect(err.join('\n')).toMatch(/Usage/);
    rmSync(join(home, 'config.json'));
    expect(await run(['well', 'list'])).toBe(2);
    expect(err.join('\n')).toMatch(/Config file not found/);
  });

  it('import-todo adds cards with origin import in file order', async () => {
    const fixture = fileURLToPath(new URL('../fixtures/todo-2026-11-28.md', import.meta.url));
    expect(await run(['well', 'import-todo', fixture, '--repo', 'o/r'])).toBe(0);
    const cards = stored();
    expect(cards).toHaveLength(17);
    expect(cards.every((c) => c.origin === 'import' && c.repo === 'o/r')).toBe(true);
    expect(cards[0]!.title).toBe("PRIORITY 1: Urd's Well (task board)");
    expect(cards.at(-1)!.title).toMatch(/^Heimdall's git doesn't inherit proxy or CA env vars/);
    expect(out.join('\n')).toBe('Imported 17 cards into o/r');
  });

  it('import-todo refuses a second run for the same repo', async () => {
    const fixture = fileURLToPath(new URL('../fixtures/todo-2026-11-28.md', import.meta.url));
    await run(['well', 'import-todo', fixture, '--repo', 'o/r']);
    expect(await run(['well', 'import-todo', fixture, '--repo', 'o/r'])).toBe(2);
    expect(err.join('\n')).toMatch(/already imported/);
    expect(stored()).toHaveLength(17);
    expect(await run(['well', 'import-todo', fixture])).toBe(2);
    expect(await run(['well', 'import-todo', '--repo', 'o/s'])).toBe(2);
  });

  it('import-todo adds nothing when one item is invalid', async () => {
    const f = join(root, 'todo.md');
    writeFileSync(f, `## S\n- [ ] **Fine.**\n- [ ] **Too long.** ${'x'.repeat(20_001)}\n`);
    expect(await run(['well', 'import-todo', f, '--repo', 'o/r'])).toBe(2);
    expect(err.join('\n')).toMatch(/notes/);
    expect(stored()).toEqual([]);
  });

  it('output never contains the token', async () => {
    await run(['well', 'add', '--repo', 'o/r', '--title', 't']);
    await run(['well', 'add', '--title', 'x']);
    await run(['well', 'add', '--repo', 'o/x', '--title', 'x']);
    await run(['well', 'list']);
    await run(['nope']);
    expect([...out, ...err].join('\n')).not.toContain(TOKEN);
  });

  it('bin runs through a symlink, as npm link installs it', () => {
    const link = join(root, 'heimdall');
    symlinkSync(BIN, link);
    const r = spawnSync(process.execPath, [link, 'nope'], { env: { ...process.env, HEIMDALL_HOME: home }, encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Usage/);
  });

  it('bin runs as a child process', () => {
    const r = spawnSync(process.execPath, [BIN, 'well', 'list'], { env: { ...process.env, HEIMDALL_HOME: home }, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });
});

describe('repoFromRemote', () => {
  it('parses GitHub https and ssh remotes', () => {
    for (const url of ['https://github.com/o/r', 'https://github.com/o/r.git', 'git@github.com:o/r', 'git@github.com:o/r.git', 'ssh://git@github.com/o/r.git']) {
      expect(repoFromRemote(url), url).toBe('o/r');
    }
    expect(repoFromRemote('https://gitlab.com/o/r.git')).toBeUndefined();
    expect(repoFromRemote('/local/path')).toBeUndefined();
  });
});
