import { assertHeimdallBranch } from '../../src/github/githubClient.ts';
import { MERGE_METHODS, overallCiState, tailLog } from '../../src/github/githubClient.ts';
import type { CiCheck, CiJobLog, CiStatus, FailingCheck, GitHubClient, Issue, MergeMethod, OpenPr, PrDetails, PrState } from '../../src/github/githubClient.ts';

type FakePr = {
  number: number; branch: string; base: string; title: string; body: string; state: 'open' | 'closed'; merged: boolean; reviews: string[];
  headSha: string; mergeable: boolean | null; mergeableState: string; draft: boolean; author: string; isFork: boolean;
  nullReads: number; // prDetails reports `mergeable: null` this many more times (GitHub still computing)
};
export type PrSeed = Partial<Pick<FakePr, 'headSha' | 'mergeable' | 'mergeableState' | 'draft' | 'author' | 'isFork' | 'title' | 'body'>> & { nullReads?: number };
const fakeSha = (n: number) => n.toString(16).padStart(40, '0');
const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });
type FakeIssue = Issue & { comments: string[] };

export class FakeGitHub implements GitHubClient {
  calls: { method: string; args: unknown[] }[] = [];
  repos: string[] = [];
  issues = new Map<string, FakeIssue[]>();
  prs = new Map<string, FakePr[]>();
  branches = new Map<string, Set<string>>();
  defaultBranches = new Map<string, string>();
  mergeMethods = new Map<string, MergeMethod[]>(); // per repo; default: all three allowed
  failingChecks = new Map<string, FailingCheck[]>(); // by `${repo}@${sha}`; default: none fail
  prFiles = new Map<string, string[]>(); // by `${repo}#${n}`; default: no changed files
  ciChecks = new Map<string, CiCheck[][]>(); // by `${repo}@${sha}`: what successive ciStatus calls see (the last one repeats)
  jobLogs = new Map<string, string | { reason: string }>(); // by `${repo}#${checkRunId}`
  private nextNumber = new Map<string, number>();
  private failures = new Map<string, Error[]>();

  // ---- test helpers ----
  failNext(method: string, error: Error): void {
    this.failures.set(method, [...(this.failures.get(method) ?? []), error]);
  }
  seedIssue(repo: string, i: { title: string; body: string }): Issue {
    const issue: FakeIssue = { number: this.number(repo), title: i.title, body: i.body, url: `https://github.com/${repo}/issues/${this.peek(repo)}`, labels: [], comments: [] };
    this.list(this.issues, repo).push(issue);
    return issue;
  }
  mergePr(repo: string, n: number): void {
    const pr = this.pr(repo, n);
    pr.state = 'closed';
    pr.merged = true;
  }
  /** Set what GitHub reports about a PR: head commit, mergeability, draft. */
  seedPr(repo: string, n: number, s: PrSeed): void {
    const { nullReads, ...rest } = s;
    const pr = this.pr(repo, n);
    Object.assign(pr, rest);
    if (nullReads !== undefined) pr.nullReads = nullReads;
  }
  /** An open PR somebody else opened (not through openPr): returns its number. */
  seedForeignPr(repo: string, s: { title?: string; body?: string; author?: string; branch?: string; base?: string } & PrSeed = {}): number {
    const n = this.number(repo);
    const { nullReads, title, body, author, branch, base, ...rest } = s;
    this.list(this.prs, repo).push({
      number: n, branch: branch ?? `feature/${n}`, base: base ?? 'main', title: title ?? `PR ${n}`, body: body ?? '', state: 'open', merged: false,
      reviews: [], headSha: fakeSha(0xe00 + n), mergeable: true, mergeableState: 'clean', draft: false, author: author ?? 'someone', isFork: false,
      nullReads: nullReads ?? 0, ...rest,
    });
    return n;
  }
  /** Set the changed files GitHub reports on a PR. */
  seedPrFiles(repo: string, n: number, files: string[]): void {
    this.prFiles.set(`${repo}#${n}`, [...files]);
  }
  allowMergeMethods(repo: string, methods: MergeMethod[]): void {
    this.mergeMethods.set(repo, methods);
  }
  /** Set the failing checks GitHub reports on a commit (an empty list: everything passes). */
  seedFailingChecks(repo: string, sha: string, checks: FailingCheck[]): void {
    this.failingChecks.set(`${repo}@${sha}`, checks.map((c) => ({ ...c })));
  }
  /**
   * Set the check runs and commit statuses GitHub reports on a commit. Several lists simulate CI progressing: each
   * ciStatus call sees the next list, and the last one stays. Takes precedence over seedFailingChecks.
   * sha '*' applies to every commit of the repo that has no seed of its own.
   */
  seedCi(repo: string, sha: string, ...steps: CiCheck[][]): void {
    this.ciChecks.set(`${repo}@${sha}`, steps.map((s) => s.map((c) => ({ ...c }))));
  }
  /** The log of a GitHub Actions job (check run id), or the reason it cannot be downloaded. */
  seedJobLog(repo: string, checkRunId: number, log: string | { reason: string }): void {
    this.jobLogs.set(`${repo}#${checkRunId}`, log);
  }
  closePrExternally(repo: string, n: number): void {
    const pr = this.pr(repo, n);
    pr.state = 'closed';
  }

  // ---- GitHubClient ----
  async listRepos() { return this.enter('listRepos', [], () => [...this.repos]); }
  async listOpenIssues(repo: string) { return this.enter('listOpenIssues', [repo], () => this.list(this.issues, repo).map(copy)); }
  async getIssue(repo: string, n: number) { return this.enter('getIssue', [repo, n], () => copy(this.issue(repo, n))); }
  async createIssue(repo: string, title: string, body: string) {
    return this.enter('createIssue', [repo, title, body], () => copy(this.seedIssue(repo, { title, body }) as FakeIssue));
  }
  async comment(repo: string, n: number, body: string) {
    return this.enter('comment', [repo, n, body], () => {
      const target = this.list(this.issues, repo).find((i) => i.number === n);
      if (target) target.comments.push(body);
    });
  }
  async addLabel(repo: string, n: number, label: string) {
    return this.enter('addLabel', [repo, n, label], () => {
      const i = this.issue(repo, n);
      if (!i.labels.includes(label)) i.labels.push(label);
    });
  }
  async defaultBranch(repo: string) { return this.enter('defaultBranch', [repo], () => this.defaultBranches.get(repo) ?? 'main'); }
  async findOpenPr(repo: string, branch: string) {
    return this.enter('findOpenPr', [repo, branch], () => this.list(this.prs, repo).find((p) => p.branch === branch && p.state === 'open')?.number);
  }
  async openPr(repo: string, args: { branch: string; base: string; title: string; body: string }) {
    return this.enter('openPr', [repo, args], () => {
      const existing = this.list(this.prs, repo).find((p) => p.branch === args.branch && p.state === 'open');
      if (existing) return existing.number;
      const pr: FakePr = { number: this.number(repo), ...args, state: 'open', merged: false, reviews: [], headSha: fakeSha(0xf00 + this.peek(repo)), mergeable: true, mergeableState: 'clean', draft: false, author: 'heimdall', isFork: false, nullReads: 0 };
      this.list(this.prs, repo).push(pr);
      return pr.number;
    });
  }
  async updatePrBody(repo: string, pr: number, body: string) { return this.enter('updatePrBody', [repo, pr, body], () => { this.pr(repo, pr).body = body; }); }
  async postReview(repo: string, pr: number, body: string) { return this.enter('postReview', [repo, pr, body], () => { this.pr(repo, pr).reviews.push(body); }); }
  async prState(repo: string, pr: number): Promise<PrState> {
    return this.enter('prState', [repo, pr], () => { const p = this.pr(repo, pr); return { state: p.state, merged: p.merged }; });
  }
  async prDetails(repo: string, pr: number): Promise<PrDetails> {
    return this.enter('prDetails', [repo, pr], () => {
      const p = this.pr(repo, pr);
      let mergeable = p.mergeable;
      if (p.nullReads > 0) { p.nullReads -= 1; mergeable = null; }
      return {
        state: p.state, merged: p.merged, draft: p.draft, mergeable, mergeableState: mergeable === null ? 'unknown' : p.mergeableState,
        headSha: p.headSha, headRef: p.branch, base: p.base, url: `https://github.com/${repo}/pull/${p.number}`, title: p.title,
      };
    });
  }
  async listOpenPrs(repo: string): Promise<OpenPr[]> {
    return this.enter('listOpenPrs', [repo], () => this.list(this.prs, repo).filter((p) => p.state === 'open').map((p) => ({
      number: p.number, title: p.title, body: p.body, author: p.author, url: `https://github.com/${repo}/pull/${p.number}`,
      headRef: p.branch, headSha: p.headSha, base: p.base, draft: p.draft, isFork: p.isFork,
    })));
  }
  async listPrFiles(repo: string, pr: number, limit: number): Promise<{ files: string[]; total: number }> {
    return this.enter('listPrFiles', [repo, pr, limit], () => {
      const all = this.prFiles.get(`${repo}#${pr}`) ?? [];
      return { files: all.slice(0, Math.max(0, limit)), total: all.length };
    });
  }
  async allowedMergeMethods(repo: string): Promise<MergeMethod[]> {
    return this.enter('allowedMergeMethods', [repo], () => MERGE_METHODS.filter((m) => (this.mergeMethods.get(repo) ?? MERGE_METHODS).includes(m)));
  }
  async mergePullRequest(repo: string, pr: number, args: { method: MergeMethod; sha: string }) {
    return this.enter('mergePullRequest', [repo, pr, args], () => {
      const p = this.pr(repo, pr);
      if (p.state !== 'open') throw httpError(405, 'Pull Request is not mergeable');
      if (args.sha !== p.headSha) throw httpError(409, 'Head branch was modified. Review and try the merge again.');
      p.state = 'closed';
      p.merged = true;
      return { sha: fakeSha(0xabc000 + p.number) };
    });
  }
  async listFailingChecks(repo: string, sha: string): Promise<FailingCheck[]> {
    return this.enter('listFailingChecks', [repo, sha], () => (this.failingChecks.get(`${repo}@${sha}`) ?? []).map((c) => ({ ...c })));
  }
  async ciStatus(repo: string, sha: string): Promise<CiStatus> {
    return this.enter('ciStatus', [repo, sha], () => {
      const steps = this.ciChecks.get(`${repo}@${sha}`) ?? this.ciChecks.get(`${repo}@*`);
      let checks: CiCheck[];
      if (steps) {
        checks = (steps.length > 1 ? steps.shift()! : steps[0] ?? []).map((c) => ({ ...c }));
      } else {
        // Without a CI seed, the commit's failing checks (if any) are its only checks.
        checks = (this.failingChecks.get(`${repo}@${sha}`) ?? []).map((f): CiCheck => ({
          kind: 'check_run', name: f.name, status: 'completed', conclusion: f.conclusion,
          ...(f.detailsUrl ? { detailsUrl: f.detailsUrl } : {}), ...(f.title ? { title: f.title } : {}), ...(f.summary ? { summary: f.summary } : {}),
        }));
      }
      return { sha, state: overallCiState(checks), checks };
    });
  }
  async ciJobLog(repo: string, check: CiCheck, opts: { maxBytes?: number } = {}): Promise<CiJobLog> {
    return this.enter('ciJobLog', [repo, check.name], () => {
      if (check.kind !== 'check_run' || check.app !== 'github-actions' || check.id === undefined) {
        return { available: false, reason: 'not a GitHub Actions job, so its log cannot be downloaded (see the details link)' };
      }
      const log = this.jobLogs.get(`${repo}#${check.id}`);
      if (log === undefined) return { available: false, reason: 'GitHub has no log for this job (404)' };
      if (typeof log !== 'string') return { available: false, reason: log.reason };
      return { available: true, ...tailLog(log, opts.maxBytes) };
    });
  }
  async closePr(repo: string, pr: number) { return this.enter('closePr', [repo, pr], () => { this.pr(repo, pr).state = 'closed'; }); }
  async deleteBranch(repo: string, branch: string) {
    return this.enter('deleteBranch', [repo, branch], () => {
      assertHeimdallBranch(branch);
      this.list(this.branches, repo, () => new Set<string>()).delete(branch);
    });
  }

  // ---- internals ----
  private async enter<T>(method: string, args: unknown[], fn: () => T): Promise<T> {
    this.calls.push({ method, args });
    const err = this.failures.get(method)?.shift();
    if (err) throw err;
    return fn();
  }
  private list<T, C extends T[] | Set<string>>(m: Map<string, C>, repo: string, make: () => C = () => [] as unknown as C): C {
    let v = m.get(repo);
    if (!v) { v = make(); m.set(repo, v); }
    return v;
  }
  private peek(repo: string) { return this.nextNumber.get(repo) ?? 0; }
  private number(repo: string) { const n = this.peek(repo) + 1; this.nextNumber.set(repo, n); return n; }
  private issue(repo: string, n: number) {
    const i = this.list(this.issues, repo).find((x) => x.number === n);
    if (!i) throw new Error(`issue ${repo}#${n} not found`);
    return i;
  }
  private pr(repo: string, n: number) {
    const p = this.list(this.prs, repo).find((x) => x.number === n);
    if (!p) throw new Error(`PR ${repo}#${n} not found`);
    return p;
  }
}

function copy(i: FakeIssue): Issue {
  return { number: i.number, title: i.title, body: i.body, url: i.url, labels: [...i.labels] };
}
