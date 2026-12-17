import { describe, it, expect } from 'vitest';
import { FakeGitHub } from './fakeGitHub.ts';

describe('FakeGitHub', () => {
  it('seeds issues, records calls, and excludes PRs from open issues', async () => {
    const gh = new FakeGitHub();
    const issue = gh.seedIssue('o/r', { title: 't', body: 'b' });
    await gh.addLabel('o/r', issue.number, 'x');
    await gh.comment('o/r', issue.number, 'hi');
    expect((await gh.getIssue('o/r', issue.number)).labels).toEqual(['x']);
    expect(await gh.listOpenIssues('o/r')).toHaveLength(1);
    expect(gh.calls.map((c) => c.method)).toEqual(['addLabel', 'comment', 'getIssue', 'listOpenIssues']);
  });

  it('PR lifecycle: open, find, merge, close externally', async () => {
    const gh = new FakeGitHub();
    const n = await gh.openPr('o/r', { branch: 'heimdall/1-a', base: 'main', title: 't', body: 'b' });
    expect(await gh.openPr('o/r', { branch: 'heimdall/1-a', base: 'main', title: 't', body: 'b' })).toBe(n);
    expect(await gh.findOpenPr('o/r', 'heimdall/1-a')).toBe(n);
    gh.mergePr('o/r', n);
    expect(await gh.prState('o/r', n)).toEqual({ state: 'closed', merged: true });
    expect(await gh.findOpenPr('o/r', 'heimdall/1-a')).toBeUndefined();
    const m = await gh.openPr('o/r', { branch: 'heimdall/2-b', base: 'main', title: 't', body: 'b' });
    gh.closePrExternally('o/r', m);
    expect(await gh.prState('o/r', m)).toEqual({ state: 'closed', merged: false });
  });

  it('prDetails, allowedMergeMethods and mergePullRequest: the merge enforces the sha like GitHub', async () => {
    const gh = new FakeGitHub();
    const n = await gh.openPr('o/r', { branch: 'heimdall/1-a', base: 'main', title: 't', body: 'b' });
    gh.seedPr('o/r', n, { headSha: 'a'.repeat(40) });
    expect(await gh.prDetails('o/r', n)).toMatchObject({
      state: 'open', merged: false, draft: false, mergeable: true, mergeableState: 'clean', headSha: 'a'.repeat(40),
      headRef: 'heimdall/1-a', base: 'main', title: 't', url: `https://github.com/o/r/pull/${n}`,
    });
    expect(await gh.allowedMergeMethods('o/r')).toEqual(['squash', 'merge', 'rebase']);
    gh.allowMergeMethods('o/r', ['rebase', 'merge']);
    expect(await gh.allowedMergeMethods('o/r')).toEqual(['merge', 'rebase']);

    await expect(gh.mergePullRequest('o/r', n, { method: 'merge', sha: 'b'.repeat(40) })).rejects.toMatchObject({ status: 409 });
    expect(await gh.prState('o/r', n)).toEqual({ state: 'open', merged: false });
    const merged = await gh.mergePullRequest('o/r', n, { method: 'merge', sha: 'a'.repeat(40) });
    expect(merged.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(await gh.prState('o/r', n)).toEqual({ state: 'closed', merged: true });
    await expect(gh.mergePullRequest('o/r', n, { method: 'merge', sha: 'a'.repeat(40) })).rejects.toMatchObject({ status: 405 });
  });

  it('prDetails reports mergeable null for the seeded number of reads', async () => {
    const gh = new FakeGitHub();
    const n = await gh.openPr('o/r', { branch: 'heimdall/1-a', base: 'main', title: 't', body: 'b' });
    gh.seedPr('o/r', n, { nullReads: 2 });
    expect((await gh.prDetails('o/r', n)).mergeable).toBeNull();
    expect((await gh.prDetails('o/r', n)).mergeable).toBeNull();
    expect((await gh.prDetails('o/r', n)).mergeable).toBe(true);
  });

  it('ciStatus: nothing by default, seeded failures count as failing checks, and seedCi wins and can progress step by step', async () => {
    const gh = new FakeGitHub();
    const sha = 'a'.repeat(40);
    expect(await gh.ciStatus('o/r', sha)).toEqual({ sha, state: 'none', checks: [] });
    gh.seedFailingChecks('o/r', sha, [{ name: 'build', conclusion: 'failure', summary: 'boom' }]);
    expect(await gh.ciStatus('o/r', sha)).toMatchObject({ state: 'failing', checks: [{ kind: 'check_run', name: 'build', status: 'completed', conclusion: 'failure', summary: 'boom' }] });
    expect(await gh.listFailingChecks('o/r', sha)).toHaveLength(1); // still works
    const run = (status: string, conclusion?: string) => ({ kind: 'check_run' as const, name: 'ci', status, ...(conclusion ? { conclusion } : {}) });
    gh.seedCi('o/r', sha, [run('in_progress')], [run('completed', 'success')]);
    expect((await gh.ciStatus('o/r', sha)).state).toBe('pending');
    expect((await gh.ciStatus('o/r', sha)).state).toBe('passing');
    expect((await gh.ciStatus('o/r', sha)).state).toBe('passing'); // the last step stays
    gh.seedCi('o/r', '*', [run('completed', 'timed_out')]);
    expect((await gh.ciStatus('o/r', 'b'.repeat(40))).state).toBe('failing');
    gh.failNext('ciStatus', Object.assign(new Error('forbidden'), { status: 403 }));
    await expect(gh.ciStatus('o/r', sha)).rejects.toMatchObject({ status: 403 });
  });

  it('ciJobLog: seeded Actions logs are cut like the real client, other checks and missing logs are unavailable', async () => {
    const gh = new FakeGitHub();
    const job = { kind: 'check_run' as const, name: 'build', status: 'completed', conclusion: 'failure', id: 9, app: 'github-actions' };
    expect(await gh.ciJobLog('o/r', job)).toMatchObject({ available: false });
    gh.seedJobLog('o/r', 9, '\u001b[31mred\u001b[0m\n'.repeat(300));
    const got = await gh.ciJobLog('o/r', job);
    expect(got).toMatchObject({ available: true, truncated: true });
    expect((got as { text: string }).text.split('\n')).toHaveLength(200);
    expect(await gh.ciJobLog('o/r', job, { maxBytes: 10 })).toMatchObject({ available: true, truncated: true });
    gh.seedJobLog('o/r', 9, { reason: 'no Actions access (403)' });
    expect(await gh.ciJobLog('o/r', job)).toEqual({ available: false, reason: 'no Actions access (403)' });
    expect(await gh.ciJobLog('o/r', { ...job, app: 'circleci' })).toMatchObject({ available: false });
  });

  it('listFailingChecks reports the seeded failures per commit, a copy each time, and nothing by default', async () => {
    const gh = new FakeGitHub();
    const sha = 'a'.repeat(40);
    expect(await gh.listFailingChecks('o/r', sha)).toEqual([]);
    gh.seedFailingChecks('o/r', sha, [{ name: 'build', conclusion: 'failure', detailsUrl: 'https://ci/1', summary: 'boom' }]);
    const got = await gh.listFailingChecks('o/r', sha);
    expect(got).toEqual([{ name: 'build', conclusion: 'failure', detailsUrl: 'https://ci/1', summary: 'boom' }]);
    got[0]!.name = 'changed';
    expect((await gh.listFailingChecks('o/r', sha))[0]!.name).toBe('build');
    expect(await gh.listFailingChecks('o/r', 'b'.repeat(40))).toEqual([]);
    gh.failNext('listFailingChecks', Object.assign(new Error('forbidden'), { status: 403 }));
    await expect(gh.listFailingChecks('o/r', sha)).rejects.toMatchObject({ status: 403 });
  });

  it('deleteBranch refuses non-heimdall branches', async () => {
    const gh = new FakeGitHub();
    await expect(gh.deleteBranch('o/r', 'main')).rejects.toThrow(/heimdall\//);
    await gh.deleteBranch('o/r', 'heimdall/1-a');
  });

  it('listPrFiles returns at most `limit` seeded paths and the total; failNext makes it throw', async () => {
    const gh = new FakeGitHub();
    const n = gh.seedForeignPr('o/r');
    expect(await gh.listPrFiles('o/r', n, 5)).toEqual({ files: [], total: 0 });
    gh.seedPrFiles('o/r', n, ['a', 'b', 'c']);
    expect(await gh.listPrFiles('o/r', n, 2)).toEqual({ files: ['a', 'b'], total: 3 });
    expect(await gh.listPrFiles('o/r', n, 10)).toEqual({ files: ['a', 'b', 'c'], total: 3 });
    gh.failNext('listPrFiles', new Error('nope'));
    await expect(gh.listPrFiles('o/r', n, 2)).rejects.toThrow('nope');
    gh.failNext('listOpenPrs', new Error('down'));
    await expect(gh.listOpenPrs('o/r')).rejects.toThrow('down');
  });

  it('failNext makes only the next call of that method throw', async () => {
    const gh = new FakeGitHub();
    gh.failNext('comment', new Error('boom'));
    await expect(gh.comment('o/r', 1, 'x')).rejects.toThrow('boom');
    await gh.comment('o/r', 1, 'x');
  });
});
