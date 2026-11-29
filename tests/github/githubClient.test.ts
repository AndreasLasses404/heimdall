import { describe, it, expect } from 'vitest';
import { createGitHubClient } from '../../src/github/githubClient.ts';

type Req = { method: string; url: string; headers: Record<string, string>; body?: any };
type Reply = { status?: number; json?: unknown; headers?: Record<string, string> };

function setup(handler: (req: Req) => Reply) {
  const requests: Req[] = [];
  const fakeFetch = (async (input: any, init: any = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
    const req: Req = {
      method: (init.method ?? 'GET').toUpperCase(),
      url: String(input instanceof Request ? input.url : input),
      headers,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    requests.push(req);
    const r = handler(req);
    const status = r.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(r.json ?? {}), {
      status,
      headers: { 'content-type': 'application/json', ...r.headers },
    });
  }) as typeof fetch;
  return { requests, client: createGitHubClient('tok123', { fetch: fakeFetch }) };
}

const path = (r: Req) => new URL(r.url).pathname;

describe('githubClient', () => {
  it('listOpenIssues filters out pull requests', async () => {
    const { client } = setup(() => ({
      json: [
        { number: 1, title: 'a', body: 'x', html_url: 'u1', labels: [{ name: 'bug' }, 'plain'] },
        { number: 2, title: 'pr', body: null, html_url: 'u2', labels: [], pull_request: {} },
      ],
    }));
    const issues = await client.listOpenIssues('o/r');
    expect(issues).toEqual([{ number: 1, title: 'a', body: 'x', url: 'u1', labels: ['bug', 'plain'] }]);
  });

  it('listOpenPrs follows pagination and flags fork PRs', async () => {
    const raw = (n: number, headRepo: string | null) => ({
      number: n, title: `pr ${n}`, body: n === 1 ? null : 'text', html_url: `https://github.com/o/r/pull/${n}`, draft: n === 2,
      user: { login: `user${n}` },
      head: { ref: `branch-${n}`, sha: `${n}`.repeat(40), repo: headRepo === null ? null : { full_name: headRepo } },
      base: { ref: 'main' },
    });
    const { client, requests } = setup((req) => {
      const u = new URL(req.url);
      if (u.searchParams.get('page') === '2') return { json: [raw(3, null)] };
      return {
        json: [raw(1, 'o/r'), raw(2, 'fork/r')],
        headers: { link: '<https://api.github.com/repositories/1/pulls?state=open&per_page=100&page=2>; rel="next"' },
      };
    });
    const prs = await client.listOpenPrs('o/r');
    expect(requests.map((r) => path(r))).toEqual(['/repos/o/r/pulls', '/repositories/1/pulls']);
    expect(new URL(requests[0]!.url).searchParams.get('state')).toBe('open');
    expect(prs.map((p) => [p.number, p.isFork, p.draft])).toEqual([[1, false, false], [2, true, true], [3, true, false]]);
    expect(prs[0]).toEqual({
      number: 1, title: 'pr 1', body: '', author: 'user1', url: 'https://github.com/o/r/pull/1',
      headRef: 'branch-1', headSha: '1'.repeat(40), base: 'main', draft: false, isFork: false,
    });
  });

  it('listRepos returns owner/name for visible repos', async () => {
    const { client, requests } = setup(() => ({ json: [{ full_name: 'o/a' }, { full_name: 'o/b' }] }));
    expect(await client.listRepos()).toEqual(['o/a', 'o/b']);
    expect(path(requests[0])).toBe('/user/repos');
  });

  it('postReview sends event COMMENT', async () => {
    const { client, requests } = setup(() => ({ json: {} }));
    await client.postReview('o/r', 5, 'looks fine');
    const r = requests[0];
    expect(r.method).toBe('POST');
    expect(path(r)).toBe('/repos/o/r/pulls/5/reviews');
    expect(r.body).toMatchObject({ event: 'COMMENT', body: 'looks fine' });
  });

  it('deleteBranch refuses main without a request', async () => {
    const { client, requests } = setup(() => ({}));
    await expect(client.deleteBranch('o/r', 'main')).rejects.toThrow(/heimdall\//);
    expect(requests).toHaveLength(0);
  });

  it('deleteBranch deletes heimdall branches', async () => {
    const { client, requests } = setup(() => ({ status: 204 }));
    await client.deleteBranch('o/r', 'heimdall/1-x');
    expect(requests[0].method).toBe('DELETE');
    expect(decodeURIComponent(path(requests[0]))).toBe('/repos/o/r/git/refs/heads/heimdall/1-x');
  });

  it('addLabel creates missing label', async () => {
    const { client, requests } = setup((req) => {
      if (req.method === 'GET') return { status: 404, json: { message: 'Not Found' } };
      return { status: 201, json: [] };
    });
    await client.addLabel('o/r', 3, 'heimdall:abandoned');
    expect(requests.map((r) => `${r.method} ${path(r)}`)).toEqual([
      'GET /repos/o/r/labels/heimdall%3Aabandoned',
      'POST /repos/o/r/labels',
      'POST /repos/o/r/issues/3/labels',
    ]);
    expect(requests[1].body).toMatchObject({ name: 'heimdall:abandoned', color: '888888' });
    expect(requests[2].body).toEqual({ labels: ['heimdall:abandoned'] });
  });

  it('addLabel skips creation when label exists', async () => {
    const { client, requests } = setup(() => ({ json: [] }));
    await client.addLabel('o/r', 3, 'x');
    expect(requests.map((r) => r.method)).toEqual(['GET', 'POST']);
  });

  it('auth header uses token', async () => {
    const { client, requests } = setup(() => ({ json: { default_branch: 'main' } }));
    expect(await client.defaultBranch('o/r')).toBe('main');
    expect(requests[0].headers.authorization).toMatch(/^(token|bearer) tok123$/i);
  });

  it('findOpenPr queries by owner:branch head', async () => {
    const { client, requests } = setup(() => ({ json: [{ number: 9 }] }));
    expect(await client.findOpenPr('o/r', 'heimdall/1-x')).toBe(9);
    const u = new URL(requests[0].url);
    expect(u.pathname).toBe('/repos/o/r/pulls');
    expect(u.searchParams.get('head')).toBe('o:heimdall/1-x');
    expect(u.searchParams.get('state')).toBe('open');
  });

  it('openPr returns existing PR number on 422', async () => {
    const { client, requests } = setup((req) => {
      if (req.method === 'POST') return { status: 422, json: { message: 'Validation Failed' } };
      return { json: [{ number: 12 }] };
    });
    const n = await client.openPr('o/r', { branch: 'heimdall/1-x', base: 'main', title: 't', body: 'b' });
    expect(n).toBe(12);
    expect(requests[0].body).toMatchObject({ head: 'heimdall/1-x', base: 'main', title: 't', body: 'b' });
  });

  it('prState reports merged', async () => {
    const { client } = setup(() => ({ json: { state: 'closed', merged: true } }));
    expect(await client.prState('o/r', 4)).toEqual({ state: 'closed', merged: true });
  });

  describe('merging', () => {
    const rawPr = {
      number: 4, state: 'open', merged: false, draft: false, mergeable: true, mergeable_state: 'clean', title: 'Add flag',
      html_url: 'https://github.com/o/r/pull/4', head: { sha: 'a'.repeat(40), ref: 'heimdall/1-x' }, base: { ref: 'main' },
    };

    it('prDetails maps the PR fields', async () => {
      const { client, requests } = setup(() => ({ json: rawPr }));
      expect(await client.prDetails('o/r', 4)).toEqual({
        state: 'open', merged: false, draft: false, mergeable: true, mergeableState: 'clean', headSha: 'a'.repeat(40),
        headRef: 'heimdall/1-x', base: 'main', url: 'https://github.com/o/r/pull/4', title: 'Add flag',
      });
      expect(requests[0].method).toBe('GET');
      expect(path(requests[0])).toBe('/repos/o/r/pulls/4');
    });

    it('prDetails reports mergeable null (still computing) as null and a missing draft as false', async () => {
      const { draft: _draft, ...noDraft } = rawPr;
      const { client } = setup(() => ({ json: { ...noDraft, mergeable: null, mergeable_state: 'unknown' } }));
      expect(await client.prDetails('o/r', 4)).toMatchObject({ mergeable: null, mergeableState: 'unknown', draft: false });
    });

    it('allowedMergeMethods lists the allowed methods in the order squash, merge, rebase', async () => {
      const { client, requests } = setup(() => ({ json: { allow_squash_merge: false, allow_merge_commit: true, allow_rebase_merge: true } }));
      expect(await client.allowedMergeMethods('o/r')).toEqual(['merge', 'rebase']);
      expect(path(requests[0])).toBe('/repos/o/r');
    });

    it('allowedMergeMethods is empty when the repo allows none', async () => {
      const { client } = setup(() => ({ json: { allow_squash_merge: false, allow_merge_commit: false, allow_rebase_merge: false } }));
      expect(await client.allowedMergeMethods('o/r')).toEqual([]);
    });

    it('mergePullRequest PUTs merge_method and sha and returns the merge commit sha', async () => {
      const { client, requests } = setup(() => ({ json: { merged: true, sha: 'b'.repeat(40), message: 'Pull Request successfully merged' } }));
      expect(await client.mergePullRequest('o/r', 4, { method: 'squash', sha: 'a'.repeat(40) })).toEqual({ sha: 'b'.repeat(40) });
      expect(requests[0].method).toBe('PUT');
      expect(path(requests[0])).toBe('/repos/o/r/pulls/4/merge');
      expect(requests[0].body).toEqual({ merge_method: 'squash', sha: 'a'.repeat(40) });
    });

    it('mergePullRequest surfaces GitHub errors with their status', async () => {
      const { client } = setup(() => ({ status: 409, json: { message: 'Head branch was modified. Review and try the merge again.' } }));
      await expect(client.mergePullRequest('o/r', 4, { method: 'merge', sha: 'a'.repeat(40) }))
        .rejects.toMatchObject({ status: 409, message: expect.stringContaining('Head branch was modified') });
    });
  });
});
