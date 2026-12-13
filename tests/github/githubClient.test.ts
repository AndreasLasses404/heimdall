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
    const res = new Response(status === 204 ? null : JSON.stringify(r.json ?? {}), {
      status,
      headers: { 'content-type': 'application/json', ...r.headers },
    });
    // A real response knows its URL; Octokit's paginator reads it when it flattens a list response.
    Object.defineProperty(res, 'url', { value: req.url });
    return res;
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

  it('listPrFiles fetches one page of at most `limit` paths and takes the total from changed_files', async () => {
    const { client, requests } = setup((req) => {
      if (path(req).endsWith('/files')) {
        return {
          json: Array.from({ length: 3 }, (_, i) => ({ filename: `src/f${i}.ts` })),
          // More pages exist; they must not be followed.
          headers: { link: '<https://api.github.com/repositories/1/pulls/7/files?page=2>; rel="next"' },
        };
      }
      return { json: { number: 7, changed_files: 45 } };
    });
    const r = await client.listPrFiles('o/r', 7, 3);
    expect(r).toEqual({ files: ['src/f0.ts', 'src/f1.ts', 'src/f2.ts'], total: 45 });
    const filesReqs = requests.filter((q) => path(q) === '/repos/o/r/pulls/7/files');
    expect(filesReqs).toHaveLength(1);
    expect(filesReqs[0]!.method).toBe('GET');
    expect(new URL(filesReqs[0]!.url).searchParams.get('per_page')).toBe('3');
    expect(requests.filter((q) => path(q) === '/repos/o/r/pulls/7')).toHaveLength(1);
    expect(requests).toHaveLength(2);
  });

  it('listPrFiles never returns more than `limit` paths and caps the page size at 100', async () => {
    const { client, requests } = setup((req) => (path(req).endsWith('/files')
      ? { json: [{ filename: 'a' }, { filename: 'b' }, { filename: 'c' }] }
      : { json: { changed_files: 3 } }));
    expect(await client.listPrFiles('o/r', 7, 2)).toEqual({ files: ['a', 'b'], total: 3 });
    await client.listPrFiles('o/r', 7, 500);
    const perPages = requests.filter((q) => path(q).endsWith('/files')).map((q) => new URL(q.url).searchParams.get('per_page'));
    expect(perPages).toEqual(['2', '100']);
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

  describe('listFailingChecks', () => {
    const sha = 'a'.repeat(40);
    const run = (name: string, conclusion: string | null, extra: Record<string, unknown> = {}) => ({
      id: 1, name, status: conclusion ? 'completed' : 'in_progress', conclusion, details_url: `https://ci.example/${name}`,
      html_url: `https://github.com/o/r/runs/${name}`, output: { title: null, summary: null }, ...extra,
    });
    const status = (context: string, state: string, extra: Record<string, unknown> = {}) => ({
      context, state, target_url: `https://status.example/${context}`, description: `${context} ${state}`, ...extra,
    });

    it('combines failing check runs and failing commit statuses, and drops everything that is not a failure', async () => {
      const { client, requests } = setup((req) => path(req).endsWith('/check-runs')
        ? { json: { total_count: 8, check_runs: [
          run('build', 'failure', { output: { title: 'Build failed', summary: '2 errors' } }),
          run('slow', 'timed_out'), run('stopped', 'cancelled'), run('manual', 'action_required'),
          run('lint', 'success'), run('docs', 'neutral'), run('opt', 'skipped'), run('running', null),
        ] } }
        : { json: { state: 'failure', sha, total_count: 4, url: 'u', statuses: [
          status('ci/legacy', 'failure'), status('ci/broken', 'error', { target_url: null, description: null }),
          status('ci/ok', 'success'), status('ci/wait', 'pending'),
        ] } });
      const failing = await client.listFailingChecks('o/r', sha);
      expect(failing).toEqual([
        { name: 'build', conclusion: 'failure', detailsUrl: 'https://ci.example/build', title: 'Build failed', summary: '2 errors' },
        { name: 'slow', conclusion: 'timed_out', detailsUrl: 'https://ci.example/slow' },
        { name: 'stopped', conclusion: 'cancelled', detailsUrl: 'https://ci.example/stopped' },
        { name: 'manual', conclusion: 'action_required', detailsUrl: 'https://ci.example/manual' },
        { name: 'ci/legacy', conclusion: 'failure', detailsUrl: 'https://status.example/ci/legacy', summary: 'ci/legacy failure' },
        { name: 'ci/broken', conclusion: 'error' },
      ]);
      expect(requests.every((r) => r.method === 'GET')).toBe(true);
      expect(requests.map(path)).toEqual([`/repos/o/r/commits/${sha}/check-runs`, `/repos/o/r/commits/${sha}/status`]);
    });

    it('falls back to the check run page when it has no details URL, and is empty when everything passes', async () => {
      const { client } = setup((req) => path(req).endsWith('/check-runs')
        ? { json: { total_count: 1, check_runs: [run('build', 'failure', { details_url: null })] } }
        : { json: { state: 'success', sha, total_count: 0, url: 'u', statuses: [] } });
      expect(await client.listFailingChecks('o/r', sha)).toEqual([{ name: 'build', conclusion: 'failure', detailsUrl: 'https://github.com/o/r/runs/build' }]);
      const clean = setup((req) => path(req).endsWith('/check-runs')
        ? { json: { total_count: 0, check_runs: [] } }
        : { json: { state: 'success', sha, total_count: 0, url: 'u', statuses: [] } });
      expect(await clean.client.listFailingChecks('o/r', sha)).toEqual([]);
    });

    it('follows pagination of check runs and of statuses', async () => {
      const { client, requests } = setup((req) => {
        const page = new URL(req.url).searchParams.get('page');
        if (path(req).endsWith('/check-runs') || req.url.includes('check-runs')) {
          if (page === '2') return { json: { total_count: 2, check_runs: [run('second', 'failure')] } };
          return {
            json: { total_count: 2, check_runs: [run('first', 'failure')] },
            headers: { link: '<https://api.github.com/repositories/1/commits/x/check-runs?per_page=100&page=2>; rel="next"' },
          };
        }
        if (page === '2') return { json: { state: 'failure', sha, total_count: 2, url: 'u', statuses: [status('s2', 'error')] } };
        return {
          json: { state: 'failure', sha, total_count: 2, url: 'u', statuses: [status('s1', 'failure')] },
          headers: { link: '<https://api.github.com/repositories/1/commits/x/status?per_page=100&page=2>; rel="next"' },
        };
      });
      expect((await client.listFailingChecks('o/r', sha)).map((c) => c.name)).toEqual(['first', 'second', 's1', 's2']);
      expect(requests).toHaveLength(4);
    });

    it('surfaces GitHub errors (a token without Checks access) with their status', async () => {
      const { client } = setup(() => ({ status: 403, json: { message: 'Resource not accessible by personal access token' } }));
      await expect(client.listFailingChecks('o/r', sha)).rejects.toMatchObject({ status: 403 });
    });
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
