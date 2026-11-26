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

  it('deleteBranch refuses non-heimdall branches', async () => {
    const gh = new FakeGitHub();
    await expect(gh.deleteBranch('o/r', 'main')).rejects.toThrow(/heimdall\//);
    await gh.deleteBranch('o/r', 'heimdall/1-a');
  });

  it('failNext makes only the next call of that method throw', async () => {
    const gh = new FakeGitHub();
    gh.failNext('comment', new Error('boom'));
    await expect(gh.comment('o/r', 1, 'x')).rejects.toThrow('boom');
    await gh.comment('o/r', 1, 'x');
  });
});
