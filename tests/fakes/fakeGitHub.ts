import { assertHeimdallBranch } from '../../src/github/githubClient.ts';
import type { GitHubClient, Issue, PrState } from '../../src/github/githubClient.ts';

type FakePr = { number: number; branch: string; base: string; title: string; body: string; state: 'open' | 'closed'; merged: boolean; reviews: string[] };
type FakeIssue = Issue & { comments: string[] };

export class FakeGitHub implements GitHubClient {
  calls: { method: string; args: unknown[] }[] = [];
  repos: string[] = [];
  issues = new Map<string, FakeIssue[]>();
  prs = new Map<string, FakePr[]>();
  branches = new Map<string, Set<string>>();
  defaultBranches = new Map<string, string>();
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
      const pr: FakePr = { number: this.number(repo), ...args, state: 'open', merged: false, reviews: [] };
      this.list(this.prs, repo).push(pr);
      return pr.number;
    });
  }
  async updatePrBody(repo: string, pr: number, body: string) { return this.enter('updatePrBody', [repo, pr, body], () => { this.pr(repo, pr).body = body; }); }
  async postReview(repo: string, pr: number, body: string) { return this.enter('postReview', [repo, pr, body], () => { this.pr(repo, pr).reviews.push(body); }); }
  async prState(repo: string, pr: number): Promise<PrState> {
    return this.enter('prState', [repo, pr], () => { const p = this.pr(repo, pr); return { state: p.state, merged: p.merged }; });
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
