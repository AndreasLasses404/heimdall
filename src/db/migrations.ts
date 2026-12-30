// Ordered, append-only list. Index + 1 is the schema version.
export const migrations: string[] = [
  `
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    json TEXT NOT NULL,
    state TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_tasks_state ON tasks(state);
  CREATE TABLE transitions (
    task_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    event TEXT NOT NULL,
    from_state TEXT,
    to_state TEXT NOT NULL
  );
  CREATE INDEX idx_transitions_task ON transitions(task_id);
  CREATE TABLE stream_events (
    task_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    agent TEXT NOT NULL,
    ts TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (task_id, run_id, seq)
  );
  CREATE TABLE costs (
    task_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    usd REAL NOT NULL,
    ts TEXT NOT NULL
  );
  CREATE INDEX idx_costs_task ON costs(task_id);
  CREATE INDEX idx_costs_ts ON costs(ts);
  CREATE TABLE session_costs (
    session_id TEXT PRIMARY KEY,
    total_usd REAL NOT NULL
  );
  `,
  `
  CREATE TABLE budget_extras (
    task_id TEXT PRIMARY KEY,
    usd REAL NOT NULL
  );
  CREATE TABLE daily_extras (
    day TEXT PRIMARY KEY,
    usd REAL NOT NULL
  );
  `,
  `
  ALTER TABLE costs ADD COLUMN estimated INTEGER NOT NULL DEFAULT 0;
  `,
  `
  ALTER TABLE transitions ADD COLUMN payload TEXT;
  `,
  `
  CREATE TABLE cards (
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    position REAL NOT NULL,
    origin TEXT NOT NULL,
    task_id TEXT UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_cards_repo_position ON cards(repo, position);
  CREATE INDEX idx_cards_task ON cards(task_id);
  `,
  `
  CREATE TABLE pr_reviews (
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    pr_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    state TEXT NOT NULL,
    reviewed_sha TEXT,
    verdict TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_pr_reviews_repo_pr ON pr_reviews(repo, pr_number);
  CREATE INDEX idx_pr_reviews_state ON pr_reviews(state);
  `,
  `
  -- The repos the GitHub token can reach, as last fetched (see RepoRegistry).
  CREATE TABLE repos (
    name TEXT PRIMARY KEY,
    synced_at TEXT NOT NULL
  );
  `,
  `
  -- Saga and Thor are now Mímir and Eitri: the agent names stored with stream events and costs.
  UPDATE stream_events SET agent = 'mimir' WHERE agent = 'saga';
  UPDATE stream_events SET agent = 'eitri' WHERE agent = 'thor';
  UPDATE costs SET agent = 'mimir' WHERE agent = 'saga';
  UPDATE costs SET agent = 'eitri' WHERE agent = 'thor';
  `,
];
