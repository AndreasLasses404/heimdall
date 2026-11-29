import type { DatabaseSync } from 'node:sqlite';

/** Where the repo list comes from: the repos the GitHub token can reach. */
export interface RepoLister {
  listRepos(): Promise<string[]>;
}

/** What the rest of Heimdall needs to know about repos: which ones it may work on. */
export interface Repos {
  list(): string[];
  includes(repo: string): boolean;
}

/** Repos plus a way to fetch the list again from GitHub. */
export interface RepoSource extends Repos {
  refresh(): Promise<string[]>;
}

const OWNER_NAME =/^[^/\s]+\/[^/\s]+$/;

/**
 * The repos Heimdall may work on: exactly those the fine-grained GitHub token can reach. The list is cached in the
 * database, so the CLI and a restart read it without GitHub, and a failed refresh keeps the last good list.
 */
export class RepoRegistry implements RepoSource {
  private readonly db: DatabaseSync;
  private readonly lister: RepoLister;
  private readonly now: () => string;

  constructor(db: DatabaseSync, lister: RepoLister, now: () => string = () => new Date().toISOString()) {
    this.db = db;
    this.lister = lister;
    this.now = now;
  }

  list(): string[] {
    return (this.db.prepare('SELECT name FROM repos ORDER BY name').all() as Array<{ name: string }>).map((r) => r.name);
  }

  includes(repo: string): boolean {
    return this.db.prepare('SELECT 1 FROM repos WHERE name = ?').get(repo) !== undefined;
  }

  /** Fetches the token's repos and replaces the cached list. On failure the cached list stays and the error is rethrown. */
  async refresh(): Promise<string[]> {
    const names = [...new Set((await this.lister.listRepos()).filter((n) => OWNER_NAME.test(n)))];
    const ts = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM repos');
      const insert = this.db.prepare('INSERT INTO repos (name, synced_at) VALUES (?, ?)');
      for (const n of names) insert.run(n, ts);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.list();
  }

  /** The cached list, fetching it first when nothing has been cached yet. */
  async ensure(): Promise<string[]> {
    const cached = this.list();
    return cached.length > 0 ? cached : this.refresh();
  }
}
