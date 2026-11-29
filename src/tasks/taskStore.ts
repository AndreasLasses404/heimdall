import { decodeCursor, pageOf } from '../db/cursor.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Task, TaskEvent, TaskState, TransitionWithPayload } from './types.ts';

export type StreamEvent = {
  taskId: string; runId: string; agent: 'saga' | 'thor' | 'forseti' | 'heimdall'; seq: number; ts: string;
  kind: 'text' | 'text_delta' | 'thinking' | 'tool_use' | 'tool_result' | 'subagent' | 'blocked' | 'result' | 'error' | 'state' | 'rate_limit';
  payload: unknown;
};

type StreamRow = {
  task_id: string; run_id: string; agent: StreamEvent['agent']; seq: number; ts: string;
  kind: StreamEvent['kind']; payload: string;
};

/** Tasks stored before `conversation` existed read back with an empty one. */
function parseTask(json: string): Task {
  const t = JSON.parse(json) as Task;
  return { ...t, conversation: t.conversation ?? [] };
}

/** The event as stored for the dialogue view: never the SDK session id; `created` carries none. */
function eventPayload(event: TaskEvent | { type: 'created' }): string | null {
  if (event.type === 'created') return null;
  const { sessionId: _sessionId, ...rest } = event as TaskEvent & { sessionId?: string };
  return JSON.stringify(rest);
}

function parsePayload(json: string | null): unknown {
  if (json === null) return undefined;
  try { return JSON.parse(json); } catch { return undefined; }
}

export class InvalidCursor extends Error {}

export class TaskStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  insert(task: Task): void {
    this.db.prepare('INSERT INTO tasks (id, json, state, updated_at) VALUES (?, ?, ?, ?)')
      .run(task.id, JSON.stringify(task), task.state, task.updatedAt);
  }

  get(id: string): Task | undefined {
    const row = this.db.prepare('SELECT json FROM tasks WHERE id = ?').get(id) as { json: string } | undefined;
    return row ? parseTask(row.json) : undefined;
  }

  list(filter?: { states?: TaskState[] }): Task[] {
    let rows: Array<{ json: string }>;
    if (filter?.states) {
      if (filter.states.length === 0) return [];
      const marks = filter.states.map(() => '?').join(',');
      rows = this.db.prepare(`SELECT json FROM tasks WHERE state IN (${marks}) ORDER BY rowid`).all(...filter.states) as typeof rows;
    } else {
      rows = this.db.prepare('SELECT json FROM tasks ORDER BY rowid').all() as typeof rows;
    }
    return rows.map((r) => parseTask(r.json));
  }

  // WHERE clause for page/count: optional state set and repo (the repo lives in the task's JSON).
  private filter(q: { states?: TaskState[]; repo?: string }): { where: string; args: string[] } {
    const parts: string[] = [];
    const args: string[] = [];
    if (q.states) {
      parts.push(q.states.length === 0 ? '0' : `state IN (${q.states.map(() => '?').join(',')})`);
      args.push(...q.states);
    }
    if (q.repo !== undefined) { parts.push("json_extract(json, '$.repo') = ?"); args.push(q.repo); }
    return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', args };
  }

  /** One page of tasks, newest first. An invalid cursor throws InvalidCursor. */
  page(q: { states?: TaskState[]; repo?: string; limit: number; cursor?: string }): { items: Task[]; nextCursor?: string } {
    const offset = decodeCursor(q.cursor);
    if (offset === null) throw new InvalidCursor('cursor: invalid');
    const { where, args } = this.filter(q);
    return pageOf(offset, q.limit, (l, o) => (this.db.prepare(`SELECT json FROM tasks ${where} ORDER BY rowid DESC LIMIT ? OFFSET ?`)
      .all(...args, l, o) as Array<{ json: string }>).map((r) => parseTask(r.json)));
  }

  count(q: { states?: TaskState[]; repo?: string }): number {
    const { where, args } = this.filter(q);
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM tasks ${where}`).get(...args) as { n: number }).n;
  }

  save(task: Task, event: TaskEvent | { type: 'created' }): void {
    this.tx(() => {
      const prev = this.db.prepare('SELECT state FROM tasks WHERE id = ?').get(task.id) as { state: string } | undefined;
      if (event.type === 'created') {
        if (!prev) this.insert(task);
        else this.write(task);
      } else {
        if (!prev) throw new Error(`save: unknown task ${task.id}`);
        this.write(task);
      }
      const from = event.type === 'created' ? null : prev?.state ?? null;
      this.db.prepare('INSERT INTO transitions (task_id, ts, event, from_state, to_state, payload) VALUES (?, ?, ?, ?, ?, ?)')
        .run(task.id, task.updatedAt, event.type, from, task.state, eventPayload(event));
    });
  }

  /** Rewrite a task's row without recording a transition (for effect-produced fields like branch or prNumber). */
  update(task: Task): void {
    this.tx(() => {
      if (!this.get(task.id)) throw new Error(`update: unknown task ${task.id}`);
      this.write(task);
    });
  }

  private write(task: Task): void {
    this.db.prepare('UPDATE tasks SET json = ?, state = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(task), task.state, task.updatedAt, task.id);
  }

  transitions(taskId: string): TransitionWithPayload[] {
    const rows = this.db.prepare(
      'SELECT ts, event, from_state, to_state, payload FROM transitions WHERE task_id = ? ORDER BY rowid',
    ).all(taskId) as Array<{ ts: string; event: string; from_state: string | null; to_state: string; payload: string | null }>;
    return rows.map((r) => {
      const payload = parsePayload(r.payload);
      return {
        ts: r.ts, event: r.event, fromState: r.from_state, toState: r.to_state,
        ...(payload === undefined ? {} : { payload }),
      };
    });
  }

  appendStream(ev: Omit<StreamEvent, 'seq'>): StreamEvent {
    return this.tx(() => {
      const r = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM stream_events WHERE task_id = ? AND run_id = ?')
        .get(ev.taskId, ev.runId) as { m: number };
      const seq = r.m + 1;
      this.db.prepare(
        'INSERT INTO stream_events (task_id, run_id, seq, agent, ts, kind, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(ev.taskId, ev.runId, seq, ev.agent, ev.ts, ev.kind, JSON.stringify(ev.payload ?? null));
      return { ...ev, seq };
    });
  }

  stream(taskId: string, opts?: { runId?: string; afterSeq?: number }): StreamEvent[] {
    const where = ['task_id = ?'];
    const args: Array<string | number> = [taskId];
    if (opts?.runId !== undefined) { where.push('run_id = ?'); args.push(opts.runId); }
    if (opts?.afterSeq !== undefined) { where.push('seq > ?'); args.push(opts.afterSeq); }
    const rows = this.db.prepare(
      `SELECT * FROM stream_events WHERE ${where.join(' AND ')} ORDER BY rowid`,
    ).all(...args) as StreamRow[];
    return rows.map((r) => ({
      taskId: r.task_id, runId: r.run_id, agent: r.agent, seq: r.seq, ts: r.ts, kind: r.kind,
      payload: JSON.parse(r.payload),
    }));
  }

  /** `estimated`: priced by Heimdall from token usage because the SDK reported no cost (aborted/crashed run). */
  recordCost(c: { taskId: string; runId: string; agent: string; usd: number; ts: string; estimated?: boolean }): void {
    this.db.prepare('INSERT INTO costs (task_id, run_id, agent, usd, ts, estimated) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.taskId, c.runId, c.agent, c.usd, c.ts, c.estimated ? 1 : 0);
  }

  /** True when any of the task's spend is an estimate. */
  taskSpendEstimated(taskId: string): boolean {
    return this.db.prepare('SELECT 1 FROM costs WHERE task_id = ? AND estimated = 1 AND usd > 0 LIMIT 1').get(taskId) !== undefined;
  }

  taskSpend(taskId: string): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(usd), 0) AS s FROM costs WHERE task_id = ?').get(taskId) as { s: number };
    return r.s;
  }

  spendSince(isoTs: string): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(usd), 0) AS s FROM costs WHERE ts >= ?').get(isoTs) as { s: number };
    return r.s;
  }

  nextQueued(): Task | undefined {
    const row = this.db.prepare(
      `SELECT json FROM tasks WHERE state = 'queued'
       ORDER BY COALESCE(json_extract(json, '$.queuePosition'), 9007199254740991), rowid LIMIT 1`,
    ).get() as { json: string } | undefined;
    return row ? parseTask(row.json) : undefined;
  }

  enqueue(taskId: string, front: boolean): void {
    this.tx(() => {
      const task = this.get(taskId);
      if (!task) throw new Error(`enqueue: unknown task ${taskId}`);
      const r = this.db.prepare(
        `SELECT MIN(json_extract(json, '$.queuePosition')) AS lo, MAX(json_extract(json, '$.queuePosition')) AS hi
         FROM tasks WHERE state = 'queued' AND id != ?`,
      ).get(taskId) as { lo: number | null; hi: number | null };
      const pos = r.lo === null || r.hi === null ? 0 : front ? r.lo - 1 : r.hi + 1;
      this.write({ ...task, queuePosition: pos });
    });
  }

  lastSessionCost(sessionId: string): number {
    const r = this.db.prepare('SELECT total_usd FROM session_costs WHERE session_id = ?').get(sessionId) as { total_usd: number } | undefined;
    return r?.total_usd ?? 0;
  }

  setSessionCost(sessionId: string, totalUsd: number): void {
    this.db.prepare(
      'INSERT INTO session_costs (session_id, total_usd) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET total_usd = excluded.total_usd',
    ).run(sessionId, totalUsd);
  }

  getTaskExtra(taskId: string): number {
    const r = this.db.prepare('SELECT usd FROM budget_extras WHERE task_id = ?').get(taskId) as { usd: number } | undefined;
    return r?.usd ?? 0;
  }

  addTaskExtra(taskId: string, usd: number): void {
    this.db.prepare(
      'INSERT INTO budget_extras (task_id, usd) VALUES (?, ?) ON CONFLICT(task_id) DO UPDATE SET usd = usd + excluded.usd',
    ).run(taskId, usd);
  }

  /** `day` is a local calendar day key, e.g. 2026-11-26. */
  getDailyExtra(day: string): number {
    const r = this.db.prepare('SELECT usd FROM daily_extras WHERE day = ?').get(day) as { usd: number } | undefined;
    return r?.usd ?? 0;
  }

  addDailyExtra(day: string, usd: number): void {
    this.db.prepare(
      'INSERT INTO daily_extras (day, usd) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET usd = usd + excluded.usd',
    ).run(day, usd);
  }
}
