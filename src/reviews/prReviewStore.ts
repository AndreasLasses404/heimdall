import type { DatabaseSync } from 'node:sqlite';
import type { Verdict } from '../tasks/types.ts';

export type PrReviewState = 'running' | 'done' | 'failed' | 'stopped';

/** A standalone Forseti review of one PR (one that need not belong to any Heimdall task). */
export type PrReview = {
  id: string; repo: string; prNumber: number; title: string; state: PrReviewState;
  /** The full SHA Heimdall fetched as the PR head: exactly what Forseti reviewed. */
  reviewedSha?: string;
  verdict?: Verdict;
  error?: string;
  createdAt: string; updatedAt: string;
};

type Row = {
  id: string; repo: string; pr_number: number; title: string; state: PrReviewState; reviewed_sha: string | null;
  verdict: string | null; error: string | null; created_at: string; updated_at: string;
};

function fromRow(r: Row): PrReview {
  return {
    id: r.id, repo: r.repo, prNumber: r.pr_number, title: r.title, state: r.state,
    ...(r.reviewed_sha !== null ? { reviewedSha: r.reviewed_sha } : {}),
    ...(r.verdict !== null ? { verdict: JSON.parse(r.verdict) as Verdict } : {}),
    ...(r.error !== null ? { error: r.error } : {}),
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

/** The pr_reviews table. Standalone reviews live only here: they are never tasks. */
export class PrReviewStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  insert(r: PrReview): void {
    this.db.prepare(
      `INSERT INTO pr_reviews (id, repo, pr_number, title, state, reviewed_sha, verdict, error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(r.id, r.repo, r.prNumber, r.title, r.state, r.reviewedSha ?? null,
      r.verdict ? JSON.stringify(r.verdict) : null, r.error ?? null, r.createdAt, r.updatedAt);
  }

  get(id: string): PrReview | undefined {
    const row = this.db.prepare('SELECT * FROM pr_reviews WHERE id = ?').get(id) as Row | undefined;
    return row ? fromRow(row) : undefined;
  }

  /** Newest first. */
  list(): PrReview[] {
    return (this.db.prepare('SELECT * FROM pr_reviews ORDER BY rowid DESC').all() as Row[]).map(fromRow);
  }

  running(): PrReview[] {
    return (this.db.prepare("SELECT * FROM pr_reviews WHERE state = 'running' ORDER BY rowid").all() as Row[]).map(fromRow);
  }

  /** The newest review of each PR of the repo, keyed by PR number. */
  latestByPr(repo: string): Map<number, PrReview> {
    const rows = this.db.prepare('SELECT * FROM pr_reviews WHERE repo = ? ORDER BY rowid').all(repo) as Row[];
    const out = new Map<number, PrReview>();
    for (const r of rows) out.set(r.pr_number, fromRow(r)); // later rows win
    return out;
  }

  /** Apply `changes` only while the review is still `running` (a stopped review stays stopped). Returns whether it applied. */
  finishIfRunning(id: string, changes: { state: Exclude<PrReviewState, 'running'>; verdict?: Verdict; error?: string }, updatedAt: string): boolean {
    const r = this.db.prepare(
      "UPDATE pr_reviews SET state = ?, verdict = ?, error = ?, updated_at = ? WHERE id = ? AND state = 'running'",
    ).run(changes.state, changes.verdict ? JSON.stringify(changes.verdict) : null, changes.error ?? null, updatedAt, id);
    return Number(r.changes) > 0;
  }

  setReviewedSha(id: string, sha: string, updatedAt: string): void {
    this.db.prepare('UPDATE pr_reviews SET reviewed_sha = ?, updated_at = ? WHERE id = ?').run(sha, updatedAt, id);
  }

  /** Reviews a crash or restart left running cannot be resumed. Returns how many were marked. */
  failRunning(error: string, updatedAt: string): number {
    const r = this.db.prepare("UPDATE pr_reviews SET state = 'failed', error = ?, updated_at = ? WHERE state = 'running'").run(error, updatedAt);
    return Number(r.changes);
  }
}
