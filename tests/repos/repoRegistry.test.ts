import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../../src/db/db.ts';
import { RepoRegistry } from '../../src/repos/repoRegistry.ts';

describe('RepoRegistry', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'heimdall-repos-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const db = () => openDb(join(dir, 'h.db'));
  const lister = (repos: string[] | Error) => ({
    calls: 0,
    async listRepos() { this.calls++; if (repos instanceof Error) throw repos; return repos; },
  });

  it('is empty until the first refresh, then lists the token repos sorted', async () => {
    const reg = new RepoRegistry(db(), lister(['o/zeta', 'o/alpha']));
    expect(reg.list()).toEqual([]);
    expect(await reg.refresh()).toEqual(['o/alpha', 'o/zeta']);
    expect(reg.list()).toEqual(['o/alpha', 'o/zeta']);
    expect(reg.includes('o/alpha')).toBe(true);
    expect(reg.includes('o/other')).toBe(false);
  });

  it('keeps the list in the database, so another process reads it without GitHub', async () => {
    await new RepoRegistry(db(), lister(['o/a', 'o/b'])).refresh();
    const offline = lister(new Error('no network'));
    const reg = new RepoRegistry(db(), offline);
    expect(reg.list()).toEqual(['o/a', 'o/b']);
    expect(offline.calls).toBe(0);
  });

  it('a refresh replaces the list: repos removed from the token disappear', async () => {
    const d = db();
    await new RepoRegistry(d, lister(['o/a', 'o/b'])).refresh();
    await new RepoRegistry(d, lister(['o/b', 'o/c'])).refresh();
    expect(new RepoRegistry(d, lister([])).list()).toEqual(['o/b', 'o/c']);
  });

  it('a failed refresh keeps the last list and rethrows', async () => {
    const d = db();
    await new RepoRegistry(d, lister(['o/a'])).refresh();
    const reg = new RepoRegistry(d, lister(new Error('GitHub down')));
    await expect(reg.refresh()).rejects.toThrow('GitHub down');
    expect(reg.list()).toEqual(['o/a']);
  });

  it('ensure fetches only when nothing is cached yet', async () => {
    const d = db();
    const first = lister(['o/a']);
    expect(await new RepoRegistry(d, first).ensure()).toEqual(['o/a']);
    const second = lister(['o/b']);
    expect(await new RepoRegistry(d, second).ensure()).toEqual(['o/a']);
    expect([first.calls, second.calls]).toEqual([1, 0]);
  });

  it('ignores names that are not owner/name', async () => {
    const reg = new RepoRegistry(db(), lister(['o/a', 'weird', '']));
    expect(await reg.refresh()).toEqual(['o/a']);
  });
});
