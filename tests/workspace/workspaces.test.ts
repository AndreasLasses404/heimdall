import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '../../src/workspace/git.ts';
import type { GitRunner } from '../../src/workspace/git.ts';
import { Workspaces, branchName } from '../../src/workspace/workspaces.ts';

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
    ws = new Workspaces(home, 'tok-secret', () => `file://${bare}`);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const commit = async (dir: string, msg: string) => {
    await writeFile(join(dir, `${msg}.txt`), msg);
    await git(dir, ['add', '.']);
    await git(dir, [...ID, 'commit', '-m', msg]);
  };

  it('taskWorkspace clones and checks out branch', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    expect(dir).toBe(join(home, 'workspaces', 'acme-app', 't1'));
    expect((await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()).toBe('heimdall/1-x');
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('hello\n');
  });

  it('taskWorkspace reuses existing workspace without losing commits', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    const again = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    expect(again).toBe(dir);
    expect(await exists(join(dir, 'work.txt'))).toBe(true);
    expect(await ws.hasNewCommits('t1', 'main')).toBe(true);
  });

  it('hasNewCommits is false on a fresh branch', async () => {
    await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    expect(await ws.hasNewCommits('t1', 'main')).toBe(false);
  });

  it('push refuses non-heimdall branch', async () => {
    await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await expect(ws.push('t1', 'main')).rejects.toThrow(/heimdall/);
  });

  it('push never uses --force', async () => {
    const calls: string[][] = [];
    const spy: GitRunner = (cwd, args, opts) => {
      calls.push(args);
      return git(cwd, args, opts);
    };
    const w = new Workspaces(home, 'tok', () => `file://${bare}`, spy);
    const dir = await w.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    await w.push('t1', 'heimdall/1-x');
    const push = calls.find((c) => c[0] === 'push')!;
    expect(push).toBeDefined();
    expect(push.some((a) => a.includes('force') || a === '-f' || a.startsWith('+'))).toBe(false);
    expect(push).toContain('--set-upstream');
  });

  it('pushed branch appears in bare repo', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    await ws.push('t1', 'heimdall/1-x');
    const refs = (await git(bare, ['branch', '--list'])).stdout;
    expect(refs).toContain('heimdall/1-x');
  });

  it('token goes only in the child env and never in .git/config', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    expect(await readFile(join(dir, '.git', 'config'), 'utf8')).not.toContain('tok-secret');
    const b64 = Buffer.from('x-access-token:tok-secret').toString('base64');
    const out = await git(dir, ['config', '--get', 'http.https://github.com/.extraheader'], { token: 'tok-secret' });
    expect(out.stdout.trim()).toBe(`AUTHORIZATION: basic ${b64}`);
    await expect(git(dir, ['config', '--get', 'http.https://github.com/.extraheader'])).rejects.toThrow();
  });

  it('reviewWorktree is a separate dir at same commit', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    await commit(dir, 'work');
    const rv = await ws.reviewWorktree('t1');
    expect(rv).toBe(`${dir}-review`);
    expect(rv).not.toBe(dir);
    const head = (d: string) => git(d, ['rev-parse', 'HEAD']).then((r) => r.stdout.trim());
    expect(await head(rv)).toBe(await head(dir));
    await ws.reviewWorktree('t1'); // fresh again, no error
    await ws.removeReviewWorktree('t1');
    expect(await exists(rv)).toBe(false);
  });

  it('mirrorFor clones and resets to the default branch', async () => {
    const m = await ws.mirrorFor('acme/app');
    expect(m).toBe(join(home, 'repos', 'acme-app'));
    await writeFile(join(m, 'a.txt'), 'dirty');
    await ws.mirrorFor('acme/app');
    expect(await readFile(join(m, 'a.txt'), 'utf8')).toBe('hello\n');
  });

  it('tmpDir creates a per-task dir and remove deletes the workspace', async () => {
    const dir = await ws.taskWorkspace('t1', 'acme/app', 'heimdall/1-x', 'main');
    expect(await exists(ws.tmpDir('t1'))).toBe(true);
    await ws.remove('t1');
    expect(await exists(dir)).toBe(false);
    expect(await exists(join(home, 'tmp', 't1'))).toBe(false);
  });
});
