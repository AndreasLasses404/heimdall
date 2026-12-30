import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '../../src/workspace/git.ts';
import type { GitRunner } from '../../src/workspace/git.ts';
import { Workspaces, branchName } from '../../src/workspace/workspaces.ts';
import type { WorkspacesOptions } from '../../src/workspace/workspaces.ts';
import { jailAvailable, unjailedExportBundle } from '../fakes/jail.ts';
import { exportBundle } from '../../src/workspace/jail.ts';

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t'];

describe('branchName', () => {
  it('slugifies and truncates', () => {
    expect(branchName(12, 'Add OAuth: Google & GitHub!!')).toBe('heimdall/12-add-oauth-google-github');
    const long = branchName(1, 'word '.repeat(12).trim());
    const slug = long.slice('heimdall/1-'.length);
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith('-')).toBe(false);
  });
});

describe('Workspaces', () => {
  let root: string;
  let home: string;
  let bare: string;
  let ws: Workspaces;
  const exists = (p: string) => stat(p).then(() => true, () => false);
  // The import flow with the unjailed test exporter unless a test asks for the real jail (see ../fakes/jail.ts).
  const mk = (run: GitRunner = git, opts: WorkspacesOptions = {}, token = 'tok') =>
    new Workspaces(home, token, () => `file://${bare}`, run, { exportBundle: unjailedExportBundle, ...opts });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'heimdall-ws-'));
    home = join(root, 'home');
    bare = join(root, 'remote.git');
    const seed = join(root, 'seed');
    await git(root, ['init', '--bare', '-b', 'main', bare]);
    await git(root, ['init', '-b', 'main', seed]);
    await writeFile(join(seed, 'a.txt'), 'hello\n');
    await git(seed, ['add', '.']);
    await git(seed, [...ID, 'commit', '-m', 'init']);
    await git(seed, ['push', bare, 'main']);
    ws = mk(git, {}, 'tok-secret');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const commit = async (dir: string, msg: string) => {
    await writeFile(join(dir, `${msg}.txt`), msg);
    await git(dir, ['add', '.']);
    await git(dir, [...ID, 'commit', '-m', msg]);
  };

  const trustedOf = () => join(home, 'trusted', 't1');
  const head = (d: string, ref = 'HEAD') => git(d, ['rev-parse', ref]).then((r) => r.stdout.trim());

  it('taskWorkspace builds a workspace on the branch from a trusted clone', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    expect(dir).toBe(join(home, 'workspaces', 'acme-app', 't1'));
    expect((await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()).toBe('heimdall/1-x');
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('hello\n');
    expect(await head(dir, 'origin/main')).toBe(await head(bare, 'main'));
    // The workspace's origin is the real remote, without a token; the trusted clone lives outside it.
    expect((await git(dir, ['remote', 'get-url', 'origin'])).stdout.trim()).toBe(`file://${bare}`);
    expect(await exists(join(trustedOf(), '.git'))).toBe(true);
  });

  it('taskWorkspace hides the sandbox placeholder dotfiles from git, but not other new files', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    // bwrap mounts over these protected paths, leaving empty files and dirs behind in the workspace.
    for (const f of ['.bashrc', '.gitconfig', '.mcp.json', '.zshrc', '.ripgreprc']) await writeFile(join(dir, f), '');
    for (const d of ['.claude/commands', '.claude/agents', '.vscode', '.idea']) {
      await mkdir(join(dir, d), { recursive: true });
      await writeFile(join(dir, d, 'x'), '');
    }
    await mkdir(join(dir, 'src'));
    await writeFile(join(dir, 'src', '.bashrc'), 'not a placeholder');
    await writeFile(join(dir, 'new.ts'), 'work');
    const status = (await git(dir, ['status', '--porcelain', '--untracked-files=all'])).stdout;
    expect(status.split('\n').filter(Boolean).sort()).toEqual(['?? new.ts', '?? src/.bashrc']);
  });

  it('taskWorkspace returns an existing workspace untouched: Heimdall runs no git in it', async () => {
    const calls: string[] = [];
    const w = mk((cwd, args, opts) => { calls.push(cwd); return git(cwd, args, opts); });
    const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    calls.length = 0;
    expect(await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main')).toBe(dir);
    expect(calls.filter((c) => c.startsWith(dir))).toEqual([]);
    expect(await exists(join(dir, 'work.txt'))).toBe(true);
  });

  it('importEitriWork brings Eitri\'s HEAD into the trusted clone; hasNewCommits reads it there', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    expect(await ws.hasNewCommits('t1')).toBe(false);
    await commit(dir, 'work');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    expect(await ws.hasNewCommits('t1')).toBe(true);
    expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(await head(dir));
  });

  it('importEitriWork rejects a HEAD that does not descend from the base', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await git(dir, ['checkout', '-q', '--orphan', 'other']);
    await commit(dir, 'unrelated');
    await expect(ws.importEitriWork('t1', 'heimdall/1-x', 'main')).rejects.toThrow(/^Eitri's work does not build on main: /);
    expect(await exists(join(trustedOf(), '.git', 'refs', 'heads', 'heimdall', '1-x'))).toBe(false);
  });

  it('importEitriWork rejects a HEAD that rewrites the branch\'s accepted commits', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'first');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    const accepted = await head(trustedOf(), 'refs/heads/heimdall/1-x');
    await git(dir, ['reset', '-q', '--hard', 'origin/main']);
    await commit(dir, 'rewritten');
    await expect(ws.importEitriWork('t1', 'heimdall/1-x', 'main')).rejects.toThrow(/^Eitri's work rewrites heimdall\/1-x: /);
    // The rejected HEAD is never what Heimdall pushes, diffs or reviews.
    expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(accepted);
    expect(await ws.reviewDiff('t1')).toContain('+first');
    expect(await ws.reviewDiff('t1')).not.toContain('rewritten');
  });

  describe('refreshBase (sending an approved PR back to fix its merge)', () => {
    /** Eitri's accepted work on the branch, then upstream's base moves on. */
    const approvedThenBaseMoves = async (w: Workspaces) => {
      const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      await commit(dir, 'feature');
      await w.importEitriWork('t1', 'heimdall/1-x', 'main');
      const accepted = await head(trustedOf(), 'refs/heads/heimdall/1-x');
      const seed = join(root, 'seed');
      await commit(seed, 'upstream');
      await git(seed, ['push', bare, 'main']);
      return { dir, accepted, newBase: await head(bare, 'main') };
    };

    it('moves the base to origin/<base> in the trusted clone, with the token, and runs no git in Eitri\'s workspace', async () => {
      const calls: Array<{ cwd: string; args: string[]; token: boolean }> = [];
      const w = mk((cwd, args, o) => { calls.push({ cwd, args, token: o?.token !== undefined }); return git(cwd, args, o); });
      const { dir, newBase } = await approvedThenBaseMoves(w);
      const oldBase = await head(trustedOf(), 'refs/heimdall/base');
      expect(oldBase).not.toBe(newBase);
      calls.length = 0;
      await w.refreshBase('t1', 'acme/app', 'main');
      expect(await head(trustedOf(), 'refs/heimdall/base')).toBe(newBase);
      expect(await head(trustedOf(), 'refs/remotes/origin/main')).toBe(newBase);
      expect(calls.every((c) => c.cwd === trustedOf())).toBe(true);
      expect(calls.filter((c) => c.token).map((c) => c.args[0])).toEqual(['fetch']);
      expect(calls.some((c) => c.args.includes('--force') || c.args.includes('push'))).toBe(false);
      expect(await exists(dir)).toBe(true); // refreshing the base alone leaves Eitri's workspace alone
    });

    it('a rebuilt workspace starts at the accepted branch and has the fresh origin/<base>; merging it in passes importEitriWork and the review diff is against the new base', async () => {
      const { dir, accepted, newBase } = await approvedThenBaseMoves(ws);
      await ws.refreshBase('t1', 'acme/app', 'main');
      await ws.removeWorkspace('t1');
      expect(await exists(dir)).toBe(false);
      expect(await exists(join(trustedOf(), '.git'))).toBe(true); // the trusted clone and its accepted work stay
      expect(await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main')).toBe(dir);
      expect(await head(dir)).toBe(accepted);
      expect(await head(dir, 'origin/main')).toBe(newBase);
      // Eitri's merge, with no network: origin/main is already there.
      await git(dir, [...ID, 'merge', '--no-edit', 'origin/main']);
      await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(await head(dir));
      await git(trustedOf(), ['merge-base', '--is-ancestor', newBase, 'refs/heads/heimdall/1-x']); // rejects unless it is an ancestor
      const diff = await ws.reviewDiff('t1');
      expect(diff).toContain('+feature');
      expect(diff).not.toContain('upstream');
    });

    it('without the refresh, the review diff would still carry the base\'s newer changes (why the base moves)', async () => {
      const { dir } = await approvedThenBaseMoves(ws);
      await git(dir, [...ID, 'fetch', '-q', 'origin']);
      await git(dir, [...ID, 'merge', '--no-edit', 'origin/main']);
      await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
      expect(await ws.reviewDiff('t1')).toContain('upstream');
    });

    it('refuses a base that was force-pushed upstream, with a readable error, and leaves the base where it was', async () => {
      await approvedThenBaseMoves(ws);
      const before = await head(trustedOf(), 'refs/heimdall/base');
      const seed = join(root, 'seed');
      await git(seed, ['checkout', '-q', '--orphan', 'rewritten']);
      await commit(seed, 'rewritten');
      await git(seed, ['push', '--force', bare, 'rewritten:main']);
      await expect(ws.refreshBase('t1', 'acme/app', 'main')).rejects.toThrow(/force-pushed upstream/);
      expect(await head(trustedOf(), 'refs/heimdall/base')).toBe(before);
    });

    it('needs the task\'s trusted clone', async () => {
      await expect(ws.refreshBase('nope', 'acme/app', 'main')).rejects.toThrow(/no trusted clone/);
    });

    it('removeWorkspace also clears a leftover .partial, and nothing else', async () => {
      const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      await mkdir(`${dir}.partial`, { recursive: true });
      await ws.removeWorkspace('t1');
      expect(await exists(dir)).toBe(false);
      expect(await exists(`${dir}.partial`)).toBe(false);
      expect(await exists(join(trustedOf(), '.git'))).toBe(true);
    });
  });

  describe('merge check against the base (fetchBase, mergesCleanly)', () => {
    const seed = () => join(root, 'seed');
    const pushUpstream = async (file: string, body: string) => {
      await writeFile(join(seed(), file), body);
      await git(seed(), ['add', '.']);
      await git(seed(), [...ID, 'commit', '-m', `upstream ${file}`]);
      await git(seed(), ['push', bare, 'main']);
    };
    /** Eitri's accepted work edits a.txt (or adds a file). */
    const work = async (w: Workspaces, file = 'feature.txt', body = 'feature\n') => {
      const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      await writeFile(join(dir, file), body);
      await git(dir, ['add', '.']);
      await git(dir, [...ID, 'commit', '-m', 'work']);
      await w.importEitriWork('t1', 'heimdall/1-x', 'main');
      return dir;
    };

    it('fetchBase moves origin/<base> in the trusted clone with the token, never refs/heimdall/base, and runs no git in Eitri\'s workspace', async () => {
      const calls: Array<{ cwd: string; args: string[]; token: boolean }> = [];
      const w = mk((cwd, args, o) => { calls.push({ cwd, args, token: o?.token !== undefined }); return git(cwd, args, o); });
      const dir = await work(w);
      const oldBase = await head(trustedOf(), 'refs/heimdall/base');
      await pushUpstream('upstream.txt', 'u\n');
      const newBase = await head(bare, 'main');
      calls.length = 0;
      await w.fetchBase('t1', 'main');
      expect(await head(trustedOf(), 'refs/remotes/origin/main')).toBe(newBase);
      expect(await head(trustedOf(), 'refs/heimdall/base')).toBe(oldBase);
      expect(calls.every((c) => c.cwd === trustedOf())).toBe(true);
      expect(calls.filter((c) => c.token).map((c) => c.args[0])).toEqual(['fetch']);
      expect(await exists(dir)).toBe(true);
    });

    it('mergesCleanly is true when the base moved on in other files', async () => {
      await work(ws);
      await pushUpstream('upstream.txt', 'u\n');
      await ws.fetchBase('t1', 'main');
      expect(await ws.mergesCleanly('t1', 'main')).toBe(true);
    });

    it('mergesCleanly is true when the base did not move', async () => {
      await work(ws);
      await ws.fetchBase('t1', 'main');
      expect(await ws.mergesCleanly('t1', 'main')).toBe(true);
    });

    it('mergesCleanly is false when the base changed the same lines, and touches no ref or working tree', async () => {
      const dir = await work(ws, 'a.txt', 'mine\n');
      await pushUpstream('a.txt', 'theirs\n');
      await ws.fetchBase('t1', 'main');
      const refs = async () => (await git(trustedOf(), ['for-each-ref', '--format=%(refname) %(objectname)'])).stdout;
      const before = await refs();
      const workspaceHead = await head(dir);
      expect(await ws.mergesCleanly('t1', 'main')).toBe(false);
      expect(await refs()).toBe(before);
      expect(await head(dir)).toBe(workspaceHead);
      expect((await git(dir, ['status', '--porcelain'])).stdout).toBe('');
    });

    it('mergesCleanly throws (not false) when the check cannot run, e.g. a missing ref', async () => {
      await work(ws);
      await expect(ws.mergesCleanly('t1', 'nope')).rejects.toThrow();
    });

    it('both need the task\'s trusted clone', async () => {
      await expect(ws.fetchBase('nope', 'main')).rejects.toThrow(/no trusted clone/);
      await expect(ws.mergesCleanly('nope', 'main')).rejects.toThrow(/no trusted clone/);
    });
  });

  describe('rebuildIfNoAcceptedWork (a dispatch of a task with no accepted commits)', () => {
    const advanceMain = async (msg: string) => {
      const seed = join(root, 'seed');
      await commit(seed, msg);
      await git(seed, ['push', bare, 'main']);
      return head(bare, 'main');
    };
    const refExists = (ref: string) => git(trustedOf(), ['rev-parse', '--verify', '--quiet', ref]).then(() => true, () => false);

    it('does nothing and returns false without a trusted clone', async () => {
      expect(await ws.rebuildIfNoAcceptedWork('nope', 'acme/app', 'heimdall/1-x', 'main')).toBe(false);
      expect(await exists(join(home, 'trusted', 'nope'))).toBe(false);
    });

    it('with no commits beyond the base (even after an import wrote the branch at the base): moves the base to the new main, drops the branch and the workspace', async () => {
      const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      await ws.importEitriWork('t1', 'heimdall/1-x', 'main'); // no commits: the branch ref now sits at the base
      const oldMain = await head(bare, 'main');
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(oldMain);
      expect(await refExists('refs/heimdall/eitri')).toBe(true);
      await mkdir(`${dir}.partial`, { recursive: true });
      const newMain = await advanceMain('from-main');

      expect(await ws.rebuildIfNoAcceptedWork('t1', 'acme/app', 'heimdall/1-x', 'main')).toBe(true);
      expect(await head(trustedOf(), 'refs/heimdall/base')).toBe(newMain);
      expect(await refExists('refs/heads/heimdall/1-x')).toBe(false);
      expect(await refExists('refs/heimdall/eitri')).toBe(false);
      expect(await exists(dir)).toBe(false);
      expect(await exists(`${dir}.partial`)).toBe(false);

      const rebuilt = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      expect(rebuilt).toBe(dir);
      expect(await head(rebuilt)).toBe(newMain);
      expect(await readFile(join(rebuilt, 'from-main.txt'), 'utf8')).toBe('from-main');
    });

    it('with the branch ref missing (nothing imported yet) it rebuilds too, and also when main has not moved', async () => {
      const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      await commit(dir, 'unimported'); // never imported: discarded by design
      const main = await head(bare, 'main');
      expect(await ws.rebuildIfNoAcceptedWork('t1', 'acme/app', 'heimdall/1-x', 'main')).toBe(true);
      expect(await exists(dir)).toBe(false);
      expect(await head(trustedOf(), 'refs/heimdall/base')).toBe(main);
      const rebuilt = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      expect(await head(rebuilt)).toBe(main);
      expect(await exists(join(rebuilt, 'unimported.txt'))).toBe(false);
    });

    it('does not need the old base to be an ancestor of the new main (a force-pushed main is fine: there is no work to keep)', async () => {
      await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      const seed = join(root, 'seed');
      await git(seed, ['checkout', '-q', '--orphan', 'rewritten']);
      await commit(seed, 'rewritten');
      await git(seed, ['push', '--force', bare, 'rewritten:main']);
      const newMain = await head(bare, 'main');
      expect(await ws.rebuildIfNoAcceptedWork('t1', 'acme/app', 'heimdall/1-x', 'main')).toBe(true);
      expect(await head(trustedOf(), 'refs/heimdall/base')).toBe(newMain);
      expect(await head(await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main'))).toBe(newMain);
    });

    it('fetches with the token in the trusted clone only', async () => {
      const calls: Array<{ cwd: string; args: string[]; token: boolean }> = [];
      const w = mk((cwd, args, o) => { calls.push({ cwd, args, token: o?.token !== undefined }); return git(cwd, args, o); });
      const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      calls.length = 0;
      await w.rebuildIfNoAcceptedWork('t1', 'acme/app', 'heimdall/1-x', 'main');
      expect(calls.every((c) => c.cwd === trustedOf())).toBe(true);
      expect(calls.filter((c) => c.token).map((c) => c.args[0])).toEqual(['fetch']);
      expect(calls.some((c) => c.cwd.startsWith(dir))).toBe(false);
    });

    it('with accepted commits it changes nothing and returns false, running no git in the workspace', async () => {
      const calls: string[] = [];
      const w = mk((cwd, args, o) => { calls.push(cwd); return git(cwd, args, o); });
      const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      await commit(dir, 'feature');
      await w.importEitriWork('t1', 'heimdall/1-x', 'main');
      const oldMain = await head(trustedOf(), 'refs/heimdall/base');
      const accepted = await head(trustedOf(), 'refs/heads/heimdall/1-x');
      const eitri = await head(trustedOf(), 'refs/heimdall/eitri');
      const newMain = await advanceMain('from-main');
      expect(newMain).not.toBe(oldMain);
      calls.length = 0;

      expect(await w.rebuildIfNoAcceptedWork('t1', 'acme/app', 'heimdall/1-x', 'main')).toBe(false);
      expect(await head(trustedOf(), 'refs/heimdall/base')).toBe(oldMain);
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(accepted);
      expect(await head(trustedOf(), 'refs/heimdall/eitri')).toBe(eitri);
      expect(await exists(dir)).toBe(true);
      expect(await exists(join(dir, 'feature.txt'))).toBe(true);
      expect(await head(dir)).toBe(accepted);
      expect(calls.some((c) => c.startsWith(dir))).toBe(false);
    });
  });

  describe('sandbox placeholder files', () => {
    // A workspace made before ad4ea64 has no placeholder entries in .git/info/exclude.
    const legacyWorkspace = async () => {
      const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      await writeFile(join(dir, '.git', 'info', 'exclude'), '');
      await ws.importEitriWork('t1', 'heimdall/1-x', 'main'); // records the accepted state to compare against
      return dir;
    };
    const expectRejected = async (path: string) => {
      const eitri = await head(trustedOf(), 'refs/heimdall/eitri');
      const branch = await head(trustedOf(), 'refs/heads/heimdall/1-x');
      await expect(ws.importEitriWork('t1', 'heimdall/1-x', 'main'))
        .rejects.toThrow(new RegExp(`^Eitri's work adds sandbox placeholder files: .*${path.replace(/\./g, '\\.')}`));
      expect(await head(trustedOf(), 'refs/heimdall/eitri')).toBe(eitri);
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(branch);
      expect(await ws.reviewDiff('t1')).not.toContain(path);
      expect(await exists(join(home, 'import', 't1'))).toBe(false);
    };

    it('rejects a root .bashrc in a workspace without the exclude entries', async () => {
      const dir = await legacyWorkspace();
      await writeFile(join(dir, '.bashrc'), '');
      await commit(dir, 'work'); // `git add .` picks the placeholder up
      expect((await git(dir, ['show', '--name-only', '--format=', 'HEAD'])).stdout).toContain('.bashrc');
      await expectRejected('.bashrc');
    });

    it('rejects a file under a placeholder directory such as .claude/', async () => {
      const dir = await legacyWorkspace();
      await mkdir(join(dir, '.claude', 'commands'), { recursive: true });
      await writeFile(join(dir, '.claude', 'commands', 'x'), '');
      await git(dir, ['add', '.claude/commands/x']);
      await commit(dir, 'work');
      await expectRejected('.claude/commands/x');
    });

    it('rejects work whose earlier commit added a placeholder, even if a later one is clean', async () => {
      const dir = await legacyWorkspace();
      await writeFile(join(dir, '.zshrc'), '');
      await commit(dir, 'one');
      await commit(dir, 'two');
      await expectRejected('.zshrc');
    });

    it('accepts src/.bashrc next to an ordinary file', async () => {
      const dir = await legacyWorkspace();
      await mkdir(join(dir, 'src'));
      await writeFile(join(dir, 'src', '.bashrc'), 'not a placeholder');
      await commit(dir, 'work');
      await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(await head(dir));
      expect(await ws.reviewDiff('t1')).toContain('src/.bashrc');
    });

    it('accepts an unrelated commit when the base already tracks a placeholder-named file', async () => {
      const seed = join(root, 'seed');
      await mkdir(join(seed, '.vscode'));
      await writeFile(join(seed, '.vscode', 'settings.json'), '{}\n');
      await git(seed, ['add', '.']);
      await git(seed, [...ID, 'commit', '-m', 'vscode']);
      await git(seed, ['push', bare, 'main']);
      const dir = await legacyWorkspace();
      expect(await exists(join(dir, '.vscode', 'settings.json'))).toBe(true);
      await writeFile(join(dir, '.vscode', 'settings.json'), '{"a":1}\n');
      await commit(dir, 'work');
      await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(await head(dir));
    });
  });

  describe('checkout size limits', () => {
    const MiB = 1024 * 1024;
    const setup = async (opts: WorkspacesOptions, run: GitRunner = git) => {
      const w = mk(run, opts);
      const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      return { w, dir };
    };
    const expectRejected = async (w: Workspaces, message: RegExp) => {
      const branch = await head(trustedOf(), 'refs/heads/heimdall/1-x').catch(() => null);
      const eitri = await head(trustedOf(), 'refs/heimdall/eitri').catch(() => null);
      await expect(w.importEitriWork('t1', 'heimdall/1-x', 'main')).rejects.toThrow(message);
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x').catch(() => null)).toBe(branch);
      expect(await head(trustedOf(), 'refs/heimdall/eitri').catch(() => null)).toBe(eitri);
      expect(await exists(join(home, 'import', 't1'))).toBe(false);
    };

    it('uses the documented defaults', async () => {
      const { DEFAULT_CHECKOUT_LIMITS } = await import('../../src/workspace/workspaces.ts');
      expect(DEFAULT_CHECKOUT_LIMITS).toEqual({ maxFileBytes: 100 * MiB, maxGrowthBytes: 1024 * MiB, maxNewFiles: 100_000 });
    });

    it('rejects a highly compressible file over the per-file cap, naming the path', async () => {
      const { w, dir } = await setup({ checkoutLimits: { maxFileBytes: MiB, maxGrowthBytes: 1024 * MiB, maxNewFiles: 1000 } });
      await writeFile(join(dir, 'zeros.bin'), Buffer.alloc(2 * MiB));
      await commit(dir, 'zeros');
      await expectRejected(w, /^Eitri's work adds a file larger than the 1 MB limit: zeros\.bin/);
    });

    it('rejects one small file committed under many paths by the growth cap', async () => {
      const { w, dir } = await setup({ checkoutLimits: { maxFileBytes: MiB, maxGrowthBytes: 1000, maxNewFiles: 1000 } });
      await mkdir(join(dir, 'many'));
      for (let i = 0; i < 50; i++) await writeFile(join(dir, 'many', `f${i}`), 'x'.repeat(100));
      await commit(dir, 'many');
      await expectRejected(w, /^Eitri's work grows the checkout by more than the /);
    });

    it('rejects too many added files', async () => {
      const { w, dir } = await setup({ checkoutLimits: { maxFileBytes: MiB, maxGrowthBytes: 1024 * MiB, maxNewFiles: 10 } });
      await mkdir(join(dir, 'many'));
      for (let i = 0; i < 11; i++) await writeFile(join(dir, 'many', `f${i}`), `${i}`);
      await commit(dir, 'many');
      await expectRejected(w, /^Eitri's work adds more than 10 files/);
    });

    it('accepts work at exactly the file-count limit', async () => {
      const { w, dir } = await setup({ checkoutLimits: { maxFileBytes: MiB, maxGrowthBytes: 1024 * MiB, maxNewFiles: 2 } });
      await commit(dir, 'one');
      await commit(dir, 'two');
      await w.importEitriWork('t1', 'heimdall/1-x', 'main');
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(await head(dir));
    });

    it('rejects, never accepts, when the size listing fails', async () => {
      const failing: GitRunner = (cwd, args, opts) =>
        args.includes('ls-tree') || args.includes('cat-file')
          ? Promise.reject(new Error('git printed more than 64 MB'))
          : git(cwd, args, opts);
      const { w, dir } = await setup({}, failing);
      await commit(dir, 'work');
      await expectRejected(w, /^Eitri's work is too large to check: git printed more than 64 MB/);
    });

    it('does not count a big file the base already has and Eitri left unchanged', async () => {
      const seed = join(root, 'seed');
      await writeFile(join(seed, 'big.bin'), Buffer.alloc(2 * MiB));
      await git(seed, ['add', '.']);
      await git(seed, [...ID, 'commit', '-m', 'big']);
      await git(seed, ['push', bare, 'main']);
      const { w, dir } = await setup({ checkoutLimits: { maxFileBytes: MiB, maxGrowthBytes: 1024 * MiB, maxNewFiles: 1000 } });
      await commit(dir, 'work');
      await w.importEitriWork('t1', 'heimdall/1-x', 'main');
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(await head(dir));
    });

    it('does not let gitlinks fail the listing or count as bytes', async () => {
      const { w, dir } = await setup({ checkoutLimits: { maxFileBytes: MiB, maxGrowthBytes: 10, maxNewFiles: 1000 } });
      await git(dir, ['update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`]);
      await git(dir, [...ID, 'commit', '-m', 'gitlink']);
      await w.importEitriWork('t1', 'heimdall/1-x', 'main');
      expect(await head(trustedOf(), 'refs/heads/heimdall/1-x')).toBe(await head(dir));
    });
  });

  it('a new workspace for a branch with accepted work starts from that work', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    const accepted = await head(dir);
    await rm(dir, { recursive: true, force: true });
    const again = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    expect(await head(again)).toBe(accepted);
  });

  it('a workspace build that dies half-way leaves no workspace; a stale .partial is cleared (m6)', async () => {
    const dir = join(home, 'workspaces', 'acme-app', 't1');
    const failing: GitRunner = (cwd, args, opts) => (args[0] === 'checkout' ? Promise.reject(new Error('crash')) : git(cwd, args, opts));
    const w = mk(failing);
    await expect(w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main')).rejects.toThrow('crash');
    expect(await exists(dir)).toBe(false);
    // As if Heimdall had crashed mid-build: a leftover .partial must not count, and is replaced.
    await mkdir(`${dir}.partial`, { recursive: true });
    await writeFile(join(`${dir}.partial`, 'junk'), 'x');
    const built = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    expect(built).toBe(dir);
    expect(await exists(join(dir, 'junk'))).toBe(false);
    expect(await exists(`${dir}.partial`)).toBe(false);
    expect((await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()).toBe('heimdall/1-x');
  });

  describe.skipIf(!jailAvailable)('with the real jailed exporter', () => {
    it('importEitriWork refuses a bundle over the size cap and leaves nothing behind (R12)', async () => {
      const w = mk(git, { exportBundle, exportLimits: { maxBytes: 64, timeoutMs: 60_000 } });
      const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      await commit(dir, 'work');
      await expect(w.importEitriWork('t1', 'heimdall/1-x', 'main'))
        .rejects.toThrow(/^Could not export Eitri's work from his workspace: the bundle is larger than the 64-byte import limit$/);
      expect(await exists(join(home, 'import', 't1'))).toBe(false);
      expect(await exists(join(trustedOf(), '.git', 'refs', 'heads', 'heimdall', '1-x'))).toBe(false);
    });

    it('importEitriWork times out on a workspace that hangs git (a FIFO at .git/HEAD) (m4)', async () => {
      const w = mk(git, { exportBundle, exportLimits: { maxBytes: 1 << 30, timeoutMs: 500 } });
      const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
      await rm(join(dir, '.git', 'HEAD'));
      execFileSync('mkfifo', [join(dir, '.git', 'HEAD')]);
      await expect(w.importEitriWork('t1', 'heimdall/1-x', 'main'))
        .rejects.toThrow(/^Could not export Eitri's work from his workspace: timed out after 0\.5s$/);
      expect(await exists(join(home, 'import', 't1'))).toBe(false);
    });
  });

  it('importEitriWork rejects an export that is not a git bundle, e.g. a `gitdir:` file (n1)', async () => {
    const foreign = join(root, 'foreign');
    await git(root, ['init', '-q', '-b', 'main', foreign]);
    await commit(foreign, 'secret');
    const secret = await head(foreign);
    // As if code running in the jail wrote this instead of a bundle: `git fetch <file>` would follow it unjailed.
    const forger: WorkspacesOptions['exportBundle'] = async (_repo, outFile) => writeFile(outFile, `gitdir: ${join(foreign, '.git')}\n`);
    const w = mk(git, { exportBundle: forger });
    const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    await expect(w.importEitriWork('t1', 'heimdall/1-x', 'main'))
      .rejects.toThrow(/^Could not export Eitri's work from his workspace: the export is not a git bundle$/);
    await expect(git(trustedOf(), ['cat-file', '-e', secret])).rejects.toThrow();
    expect(await exists(join(home, 'import', 't1'))).toBe(false);
  });

  it('remove also deletes a leftover .partial workspace (n5)', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await mkdir(`${dir}.partial`);
    await ws.remove('t1');
    expect(await exists(`${dir}.partial`)).toBe(false);
  });

  it('push refuses non-heimdall branch', async () => {
    await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await expect(ws.push('t1', 'main')).rejects.toThrow(/heimdall/);
  });

  it('push runs in the trusted clone with the token and never uses --force; nothing else carries the token', async () => {
    const calls: Array<{ cwd: string; args: string[]; token?: string }> = [];
    const spy: GitRunner = (cwd, args, opts) => {
      calls.push({ cwd, args, token: opts?.token });
      return git(cwd, args, opts);
    };
    const w = mk(spy);
    const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    await w.importEitriWork('t1', 'heimdall/1-x', 'main');
    await w.push('t1', 'heimdall/1-x');
    const push = calls.find((c) => c.args[0] === 'push')!;
    expect(push.cwd).toBe(trustedOf());
    expect(push.token).toBe('tok');
    expect(push.args.some((a) => a.includes('force') || a === '-f' || a.startsWith('+'))).toBe(false);
    expect(push.args).toContain('--set-upstream');
    // Only the GitHub-facing clone and push carry the token; the import fetch from Eitri's workspace does not.
    expect(calls.filter((c) => c.token).map((c) => c.args[0])).toEqual(['clone', 'push']);
    expect(calls.filter((c) => c.cwd.startsWith(dir) && c.token)).toEqual([]);
  });

  it('pushed branch appears in bare repo at Eitri\'s commit', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    await ws.push('t1', 'heimdall/1-x');
    expect(await head(bare, 'heimdall/1-x')).toBe(await head(dir));
  });

  it('token goes only in the child env and never in any .git/config', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    expect(await readFile(join(dir, '.git', 'config'), 'utf8')).not.toContain('tok-secret');
    expect(await readFile(join(trustedOf(), '.git', 'config'), 'utf8')).not.toContain('tok-secret');
    const b64 = Buffer.from('x-access-token:tok-secret').toString('base64');
    const out = await git(dir, ['config', '--get', 'http.https://github.com/.extraheader'], { token: 'tok-secret' });
    expect(out.stdout.trim()).toBe(`AUTHORIZATION: basic ${b64}`);
    await expect(git(dir, ['config', '--get', 'http.https://github.com/.extraheader'])).rejects.toThrow();
  });

  it('reviewedSha is the full SHA of refs/heimdall/eitri in the trusted clone, and follows it', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'one');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    const first = await ws.reviewedSha('t1');
    expect(first).toMatch(/^[0-9a-f]{40}$/);
    expect(first).toBe(await head(dir));
    expect(first).toBe(await head(trustedOf(), 'refs/heimdall/eitri'));
    await commit(dir, 'two');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    const second = await ws.reviewedSha('t1');
    expect(second).toBe(await head(dir));
    expect(second).not.toBe(first);
  });

  it('a trusted clone that has only the old refs/heimdall/thor gets the work moved to refs/heimdall/eitri before it is used', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    const sha = await head(trustedOf(), 'refs/heimdall/eitri');
    // What a clone made before the rename looks like: the accepted HEAD only under the old name.
    await git(trustedOf(), ['update-ref', 'refs/heimdall/thor', sha]);
    await git(trustedOf(), ['update-ref', '-d', 'refs/heimdall/eitri']);
    const has = (ref: string) => git(trustedOf(), ['rev-parse', '--verify', '--quiet', ref]).then(() => true, () => false);

    expect(await ws.hasNewCommits('t1')).toBe(true);
    expect(await head(trustedOf(), 'refs/heimdall/eitri')).toBe(sha);
    expect(await has('refs/heimdall/thor')).toBe(false);
    expect(await ws.reviewedSha('t1')).toBe(sha);
  });

  it('a trusted clone with both refs keeps the new one and leaves the old alone', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'one');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    const first = await head(trustedOf(), 'refs/heimdall/eitri');
    await git(trustedOf(), ['update-ref', 'refs/heimdall/thor', first]);
    await commit(dir, 'two');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    const second = await head(trustedOf(), 'refs/heimdall/eitri');

    expect(await ws.reviewedSha('t1')).toBe(second);
    expect(await head(trustedOf(), 'refs/heimdall/thor')).toBe(first);
  });

  it('reviewWorktree checks out the imported work from the trusted clone, unique per run', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    const a = await ws.reviewWorktree('t1');
    const b = await ws.reviewWorktree('t1');
    expect(a.path.startsWith(join(home, 'reviews', 't1'))).toBe(true);
    expect(a.path).not.toBe(b.path);
    expect(a.gitDir).toBe(join(trustedOf(), '.git'));
    expect(await head(a.path)).toBe(await head(dir));
    expect(await readFile(join(a.path, 'work.txt'), 'utf8')).toBe('work');
    expect(await ws.reviewDiff('t1')).toContain('+work');
    // Removing one run's worktree leaves another run's alone.
    await ws.removeReviewWorktree('t1', a.path);
    expect(await exists(a.path)).toBe(false);
    expect(await exists(b.path)).toBe(true);
    await ws.removeReviewWorktree('t1', b.path);
    const list = (await git(trustedOf(), ['worktree', 'list', '--porcelain'])).stdout;
    expect(list).not.toContain(join(home, 'reviews'));
  });

  it('removeReviewWorktree removes a worktree whose .git pointer was tampered with', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    const rv = await ws.reviewWorktree('t1');
    await writeFile(join(rv.path, '.git'), `gitdir: ${join(dir, '.git')}\n`);
    await ws.removeReviewWorktree('t1', rv.path);
    expect(await exists(rv.path)).toBe(false);
    expect((await git(trustedOf(), ['worktree', 'list', '--porcelain'])).stdout).not.toContain(rv.path);
    expect(await exists(join(dir, '.git'))).toBe(true);
  });

  it('mirrorFor clones and resets to the default branch', async () => {
    const m = await ws.mirrorFor('acme/app');
    expect(m).toBe(join(home, 'repos', 'acme-app'));
    await writeFile(join(m, 'a.txt'), 'dirty');
    await ws.mirrorFor('acme/app');
    expect(await readFile(join(m, 'a.txt'), 'utf8')).toBe('hello\n');
  });

  it('mirrorFor refreshes the default branch with the token, so private repos work', async () => {
    const calls: Array<{ args: string[]; token?: string }> = [];
    const spy = mk(async (cwd, args, opts) => { calls.push({ args, token: opts?.token }); return git(cwd, args, opts); });
    await spy.mirrorFor('acme/app');
    await spy.mirrorFor('acme/app');
    // `remote set-head -a` asks GitHub for its default branch: without the token a private repo prompts for a username.
    const setHead = calls.find((c) => c.args[0] === 'remote' && c.args[1] === 'set-head');
    expect(setHead?.token).toBe('tok');
  });

  it('tmpDir creates a per-task dir and remove deletes the workspace, trusted clone and reviews', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await ws.importEitriWork('t1', 'heimdall/1-x', 'main');
    await ws.reviewWorktree('t1');
    expect(await exists(ws.tmpDir('t1'))).toBe(true);
    await ws.remove('t1');
    expect(await exists(dir)).toBe(false);
    expect(await exists(trustedOf())).toBe(false);
    expect(await exists(join(home, 'reviews', 't1'))).toBe(false);
    expect(await exists(join(home, 'tmp', 't1'))).toBe(false);
  });
});
