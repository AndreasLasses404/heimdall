import { Octokit } from '@octokit/rest';
import type { FailingCheck, MergeMethod } from '../tasks/types.ts';

export type Issue = { number: number; title: string; body: string; url: string; labels: string[] };
export type PrState = { state: 'open' | 'closed'; merged: boolean };

/** A PR as GitHub reports it right now. `mergeable` is null while GitHub is still computing it. */
export type PrDetails = {
  state: 'open' | 'closed'; merged: boolean; draft: boolean; mergeable: boolean | null; mergeableState: string;
  headSha: string; headRef: string; base: string; url: string; title: string;
};
/** An open PR as listed for the repo (any author, any head repo). */
export type OpenPr = {
  number: number; title: string; body: string; author: string; url: string; headRef: string; headSha: string; base: string;
  draft: boolean;
  /** The head lives in a different repo than the base (a fork PR). */
  isFork: boolean;
};
export type { MergeMethod, FailingCheck };
export const MERGE_METHODS: readonly MergeMethod[] = ['squash', 'merge', 'rebase']; // in order of preference
/** Check-run conclusions that count as a failure (success, neutral, skipped, stale and unfinished runs do not). */
export const FAILING_CHECK_CONCLUSIONS: readonly string[] = ['failure', 'timed_out', 'cancelled', 'action_required'];
/** Commit-status states that count as a failure (pending and success do not). */
export const FAILING_STATUS_STATES: readonly string[] = ['failure', 'error'];

export interface GitHubClient {
  listRepos(): Promise<string[]>;
  listOpenIssues(repo: string): Promise<Issue[]>;
  getIssue(repo: string, n: number): Promise<Issue>;
  createIssue(repo: string, title: string, body: string): Promise<Issue>;
  comment(repo: string, issueOrPr: number, body: string): Promise<void>;
  addLabel(repo: string, n: number, label: string): Promise<void>;
  defaultBranch(repo: string): Promise<string>;
  findOpenPr(repo: string, branch: string): Promise<number | undefined>;
  openPr(repo: string, args: { branch: string; base: string; title: string; body: string }): Promise<number>;
  updatePrBody(repo: string, pr: number, body: string): Promise<void>;
  postReview(repo: string, pr: number, body: string): Promise<void>;
  prState(repo: string, pr: number): Promise<PrState>;
  prDetails(repo: string, pr: number): Promise<PrDetails>;
  /** All open PRs of the repo (paginated), whoever opened them. Read-only. */
  listOpenPrs(repo: string): Promise<OpenPr[]>;
  /**
   * The first page of the PR's changed file paths (at most `limit`, up to 100) and the PR's total number of changed files.
   * Read-only; one request for the page and one for the PR's `changed_files`.
   */
  listPrFiles(repo: string, pr: number, limit: number): Promise<{ files: string[]; total: number }>;
  /** The merge methods the repo allows, in preference order (squash, merge, rebase). */
  allowedMergeMethods(repo: string): Promise<MergeMethod[]>;
  /** PUT /pulls/{n}/merge. GitHub refuses (409) when the PR head is no longer `sha`. Returns the merge commit's SHA. */
  mergePullRequest(repo: string, pr: number, args: { method: MergeMethod; sha: string }): Promise<{ sha: string }>;
  /**
   * The checks on commit `sha` that failed: check runs (conclusion failure, timed_out, cancelled, action_required) and
   * commit statuses (state failure, error). Read-only; needs the token's Checks and Commit statuses read access.
   */
  listFailingChecks(repo: string, sha: string): Promise<FailingCheck[]>;
  closePr(repo: string, pr: number): Promise<void>;
  deleteBranch(repo: string, branch: string): Promise<void>;
}

export const BRANCH_PREFIX = 'heimdall/';

export function assertHeimdallBranch(branch: string): void {
  if (!branch.startsWith(BRANCH_PREFIX)) {
    throw new Error(`refusing to delete branch "${branch}": only ${BRANCH_PREFIX}* branches may be deleted`);
  }
}

function split(repo: string): { owner: string; repo: string } {
  const [owner, name] = repo.split('/');
  if (!owner || !name) throw new Error(`invalid repo "${repo}", expected "owner/name"`);
  return { owner, repo: name };
}

type RawIssue = { number: number; title: string; body?: string | null; html_url: string; labels?: Array<string | { name?: string }> };

function toIssue(i: RawIssue): Issue {
  return {
    number: i.number,
    title: i.title,
    body: i.body ?? '',
    url: i.html_url,
    labels: (i.labels ?? []).map((l) => (typeof l === 'string' ? l : (l.name ?? ''))).filter(Boolean),
  };
}

const status = (e: unknown): number | undefined => (e as { status?: number } | null)?.status;

export function createGitHubClient(token: string, opts: { fetch?: typeof fetch } = {}): GitHubClient {
  const octokit = new Octokit({ auth: token, ...(opts.fetch ? { request: { fetch: opts.fetch } } : {}) });

  const findOpenPr = async (repo: string, branch: string): Promise<number | undefined> => {
    const r = split(repo);
    const { data } = await octokit.rest.pulls.list({ ...r, head: `${r.owner}:${branch}`, state: 'open' });
    return data[0]?.number;
  };

  return {
    async listRepos() {
      const repos = await octokit.paginate(octokit.rest.repos.listForAuthenticatedUser, { per_page: 100 });
      return repos.map((r) => r.full_name);
    },
    async listOpenIssues(repo) {
      const items = await octokit.paginate(octokit.rest.issues.listForRepo, { ...split(repo), state: 'open', per_page: 100 });
      return items.filter((i) => !('pull_request' in i && i.pull_request)).map((i) => toIssue(i as RawIssue));
    },
    async getIssue(repo, n) {
      const { data } = await octokit.rest.issues.get({ ...split(repo), issue_number: n });
      return toIssue(data as RawIssue);
    },
    async createIssue(repo, title, body) {
      const { data } = await octokit.rest.issues.create({ ...split(repo), title, body });
      return toIssue(data as RawIssue);
    },
    async comment(repo, issueOrPr, body) {
      await octokit.rest.issues.createComment({ ...split(repo), issue_number: issueOrPr, body });
    },
    async addLabel(repo, n, label) {
      const r = split(repo);
      try {
        await octokit.rest.issues.getLabel({ ...r, name: label });
      } catch (e) {
        if (status(e) !== 404) throw e;
        await octokit.rest.issues.createLabel({ ...r, name: label, color: '888888' });
      }
      await octokit.rest.issues.addLabels({ ...r, issue_number: n, labels: [label] });
    },
    async defaultBranch(repo) {
      const { data } = await octokit.rest.repos.get(split(repo));
      return data.default_branch;
    },
    findOpenPr,
    async openPr(repo, args) {
      try {
        const { data } = await octokit.rest.pulls.create({
          ...split(repo), head: args.branch, base: args.base, title: args.title, body: args.body,
        });
        return data.number;
      } catch (e) {
        if (status(e) === 422) {
          const existing = await findOpenPr(repo, args.branch);
          if (existing !== undefined) return existing;
        }
        throw e;
      }
    },
    async updatePrBody(repo, pr, body) {
      await octokit.rest.pulls.update({ ...split(repo), pull_number: pr, body });
    },
    async postReview(repo, pr, body) {
      await octokit.rest.pulls.createReview({ ...split(repo), pull_number: pr, body, event: 'COMMENT' });
    },
    async prState(repo, pr) {
      const { data } = await octokit.rest.pulls.get({ ...split(repo), pull_number: pr });
      return { state: data.state as 'open' | 'closed', merged: Boolean(data.merged) };
    },
    async prDetails(repo, pr) {
      const { data } = await octokit.rest.pulls.get({ ...split(repo), pull_number: pr });
      return {
        state: data.state as 'open' | 'closed', merged: Boolean(data.merged), draft: Boolean(data.draft),
        mergeable: data.mergeable ?? null, mergeableState: data.mergeable_state,
        headSha: data.head.sha, headRef: data.head.ref, base: data.base.ref, url: data.html_url, title: data.title,
      };
    },
    async listOpenPrs(repo) {
      const items = await octokit.paginate(octokit.rest.pulls.list, { ...split(repo), state: 'open', per_page: 100 });
      return items.map((p) => ({
        number: p.number, title: p.title, body: p.body ?? '', author: p.user?.login ?? '', url: p.html_url,
        headRef: p.head.ref, headSha: p.head.sha, base: p.base.ref, draft: Boolean(p.draft),
        // A PR whose fork was deleted has no head repo: that is a fork PR too.
        isFork: (p.head.repo?.full_name ?? '') !== repo,
      }));
    },
    async listPrFiles(repo, pr, limit) {
      const r = { ...split(repo), pull_number: pr };
      const perPage = Math.max(1, Math.min(Math.floor(limit), 100));
      const [page, details] = await Promise.all([
        limit > 0 ? octokit.rest.pulls.listFiles({ ...r, per_page: perPage, page: 1 }) : Promise.resolve(undefined),
        octokit.rest.pulls.get(r),
      ]);
      const files = (page?.data ?? []).slice(0, Math.max(0, limit)).map((f) => f.filename);
      return { files, total: Math.max(details.data.changed_files, files.length) };
    },
    async allowedMergeMethods(repo) {
      const { data } = await octokit.rest.repos.get(split(repo));
      const allowed: Record<MergeMethod, boolean | undefined> = {
        squash: data.allow_squash_merge, merge: data.allow_merge_commit, rebase: data.allow_rebase_merge,
      };
      return MERGE_METHODS.filter((m) => allowed[m]);
    },
    async mergePullRequest(repo, pr, args) {
      const { data } = await octokit.rest.pulls.merge({ ...split(repo), pull_number: pr, merge_method: args.method, sha: args.sha });
      return { sha: data.sha };
    },
    async listFailingChecks(repo, sha) {
      const r = split(repo);
      const failing: FailingCheck[] = [];
      const runs = await octokit.paginate(octokit.rest.checks.listForRef, { ...r, ref: sha, per_page: 100 });
      for (const run of runs) {
        if (!run.conclusion || !FAILING_CHECK_CONCLUSIONS.includes(run.conclusion)) continue;
        failing.push({
          name: run.name, conclusion: run.conclusion,
          ...(run.details_url || run.html_url ? { detailsUrl: (run.details_url ?? run.html_url)! } : {}),
          ...(run.output?.title ? { title: run.output.title } : {}),
          ...(run.output?.summary ? { summary: run.output.summary } : {}),
        });
      }
      // The combined status holds the latest status of every context; its statuses are paginated on their own.
      for await (const page of octokit.paginate.iterator(octokit.rest.repos.getCombinedStatusForRef, { ...r, ref: sha, per_page: 100 })) {
        // Octokit leaves this response un-flattened (it also carries the combined state), so read `statuses` off each page.
        type Status = { context: string; state: string; target_url?: string | null; description?: string | null };
        const data = page.data as unknown as Status[] | { statuses?: Status[] };
        for (const s of Array.isArray(data) ? data : (data.statuses ?? [])) {
          if (!FAILING_STATUS_STATES.includes(s.state)) continue;
          failing.push({
            name: s.context, conclusion: s.state,
            ...(s.target_url ? { detailsUrl: s.target_url } : {}),
            ...(s.description ? { summary: s.description } : {}),
          });
        }
      }
      return failing;
    },
    async closePr(repo, pr) {
      await octokit.rest.pulls.update({ ...split(repo), pull_number: pr, state: 'closed' });
    },
    async deleteBranch(repo, branch) {
      assertHeimdallBranch(branch);
      await octokit.rest.git.deleteRef({ ...split(repo), ref: `heads/${branch}` });
    },
  };
}
