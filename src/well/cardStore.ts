import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { decodeCursor, pageOf } from '../db/cursor.ts';
import { MIN_POSITION_GAP, POSITION_STEP, positionBetween } from './types.ts';
import type { Card, CardOrigin } from './types.ts';

export class CardInvalid extends Error {}
export class CardNotFound extends Error {}
export class CardLinked extends Error {}

const repoName = z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'must be "owner/name"');
const title = z.string().trim().min(1, 'must not be empty').max(200, 'must be at most 200 characters');
const notes = z.string().max(20_000, 'must be at most 20000 characters');

export const newCardSchema = z.object({ repo: repoName, title, notes: notes.default('') }).strict();
export const cardPatchSchema = z.object({
  title: title.optional(),
  notes: notes.optional(),
  before: z.string().min(1).optional(), // the card that will sit directly above the moved card
  after: z.string().min(1).optional(), // the card that will sit directly below it
}).strict().refine((p) => Object.keys(p).length > 0, 'nothing to change');
const listQuery = z.object({
  repo: repoName.optional(),
  limit: z.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});

/** The one definition of "the token can reach this repo": the message, used by every check. */
const unreachable = (allowed: readonly string[]): string =>
  `must be one of the repos your GitHub token can reach: ${allowed.join(', ') || '(none)'}`;

/** Throws CardInvalid unless `repo` is shaped "owner/name" (no lookup of what the token can reach). */
export function checkRepoName(repo: string): void {
  parse(z.object({ repo: repoName }), { repo });
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new CardInvalid(r.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`).join('; '));
  return r.data;
}

type Row = {
  id: string; repo: string; title: string; notes: string; position: number; origin: string;
  task_id: string | null; created_at: string; updated_at: string;
};
const toCard = (r: Row): Card => ({
  id: r.id, repo: r.repo, title: r.title, notes: r.notes, position: r.position, origin: r.origin as CardOrigin,
  ...(r.task_id === null ? {} : { taskId: r.task_id }), createdAt: r.created_at, updatedAt: r.updated_at,
});

/** Urd's Well cards. The one path every card is created and changed through (UI, CLI and import alike). */
export class CardStore {
  private readonly db: DatabaseSync;
  private readonly repos: () => readonly string[];
  private readonly now: () => string;

  constructor(db: DatabaseSync, repos: () => readonly string[], now: () => string = () => new Date().toISOString()) {
    this.db = db;
    this.repos = repos;
    this.now = now;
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

  private row(id: string): Row | undefined {
    return this.db.prepare('SELECT * FROM cards WHERE id = ?').get(id) as Row | undefined;
  }

  private need(id: string): Row {
    const r = this.row(id);
    if (!r) throw new CardNotFound(`unknown card ${id}`);
    return r;
  }

  add(input: unknown, origin: CardOrigin): Card {
    return this.addAll([input], origin)[0]!;
  }

  /** Throws CardInvalid (the same error `add` gives) unless the GitHub token can reach `repo`. */
  checkRepo(repo: string): void {
    checkRepoName(repo);
    const allowed = this.repos();
    if (!allowed.includes(repo)) throw new CardInvalid(`repo: ${unreachable(allowed)}`);
  }

  /** Adds every card or none: all inputs are validated first, then inserted in one transaction, in order. */
  addAll(inputs: unknown[], origin: CardOrigin): Card[] {
    const allowed = this.repos();
    const schema = newCardSchema.refine((c) => allowed.includes(c.repo), {
      path: ['repo'], message: unreachable(allowed),
    });
    const valid = inputs.map((input, i) => {
      try {
        return parse(schema, input);
      } catch (e) {
        throw inputs.length > 1 && e instanceof CardInvalid ? new CardInvalid(`item ${i + 1}: ${e.message}`) : e;
      }
    });
    return this.tx(() => valid.map((c) => {
      const last = this.db.prepare('SELECT MAX(position) AS p FROM cards WHERE repo = ?').get(c.repo) as { p: number | null };
      const ts = this.now();
      const id = randomUUID();
      this.db.prepare(`INSERT INTO cards (id, repo, title, notes, position, origin, task_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
        .run(id, c.repo, c.title, c.notes, positionBetween(last.p ?? undefined), origin, ts, ts);
      return toCard(this.need(id));
    }));
  }

  get(id: string): Card | undefined {
    const r = this.row(id);
    return r ? toCard(r) : undefined;
  }

  /** Skuld cards: no task yet, or linked to a task that no longer exists (an orphaned link never hides a card). */
  list(q: { repo?: string; limit?: number; cursor?: string }): { items: Card[]; nextCursor?: string } {
    const { repo, limit, cursor } = parse(listQuery, q);
    const offset = decodeCursor(cursor);
    if (offset === null) throw new CardInvalid('cursor: invalid');
    return pageOf(offset, limit, (l, o) => (this.db.prepare(`SELECT c.* FROM cards c LEFT JOIN tasks t ON t.id = c.task_id
      WHERE (c.task_id IS NULL OR t.id IS NULL) ${repo ? 'AND c.repo = ?' : ''}
      ORDER BY c.repo, c.position LIMIT ? OFFSET ?`)
      .all(...(repo ? [repo] : []), l, o) as Row[]).map(toCard));
  }

  update(id: string, patch: unknown): Card {
    const p = parse(cardPatchSchema, patch);
    return this.tx(() => {
      const card = this.need(id);
      if (card.task_id !== null) throw new CardLinked(`card ${id} was sent to Mímir and can no longer change`);
      const sets: string[] = [];
      const args: Array<string | number> = [];
      if (p.title !== undefined) { sets.push('title = ?'); args.push(p.title); }
      if (p.notes !== undefined) { sets.push('notes = ?'); args.push(p.notes); }
      if (p.before !== undefined || p.after !== undefined) { sets.push('position = ?'); args.push(this.movePosition(card, p.before, p.after)); }
      sets.push('updated_at = ?');
      args.push(this.now(), id);
      this.db.prepare(`UPDATE cards SET ${sets.join(', ')} WHERE id = ?`).run(...args);
      return toCard(this.need(id));
    });
  }

  // The new position for `card` between its future neighbours, renumbering the repo when the gap is too small.
  private movePosition(card: Row, beforeId?: string, afterId?: string): number {
    const neighbour = (nid: string): Row => {
      if (nid === card.id) throw new CardInvalid('before/after: must be another card');
      const n = this.need(nid);
      if (n.repo !== card.repo) throw new CardInvalid('before/after: must be a card in the same repo');
      return n;
    };
    const resolve = (): [number | undefined, number | undefined] => {
      const before = beforeId === undefined ? undefined : neighbour(beforeId);
      const after = afterId === undefined ? undefined : neighbour(afterId);
      const others = 'FROM cards WHERE repo = ? AND id != ?';
      const lo = before?.position
        ?? (after ? (this.db.prepare(`SELECT MAX(position) AS p ${others} AND position < ?`).get(card.repo, card.id, after.position) as { p: number | null }).p ?? undefined : undefined);
      const hi = after?.position
        ?? (before ? (this.db.prepare(`SELECT MIN(position) AS p ${others} AND position > ?`).get(card.repo, card.id, before.position) as { p: number | null }).p ?? undefined : undefined);
      if (lo !== undefined && hi !== undefined && lo >= hi) throw new CardInvalid('before/after: before must sit above after');
      return [lo, hi];
    };
    let [lo, hi] = resolve();
    if (lo !== undefined && hi !== undefined && hi - lo < MIN_POSITION_GAP * 2) {
      this.renumber(card.repo);
      [lo, hi] = resolve();
    }
    return positionBetween(lo, hi);
  }

  private renumber(repo: string): void {
    const ids = this.db.prepare('SELECT id FROM cards WHERE repo = ? ORDER BY position').all(repo) as Array<{ id: string }>;
    const set = this.db.prepare('UPDATE cards SET position = ? WHERE id = ?');
    ids.forEach((r, i) => set.run((i + 1) * POSITION_STEP, r.id));
  }

  remove(id: string): void {
    this.tx(() => {
      const card = this.need(id);
      if (card.task_id !== null) throw new CardLinked(`card ${id} was sent to Mímir and can no longer be deleted`);
      this.db.prepare('DELETE FROM cards WHERE id = ?').run(id);
    });
  }

  /** Links the card to its task. Only an unlinked card can be linked: this is the guard against a double send. */
  linkTask(id: string, taskId: string): void {
    this.need(id);
    const r = this.db.prepare('UPDATE cards SET task_id = ?, updated_at = ? WHERE id = ? AND task_id IS NULL').run(taskId, this.now(), id);
    if (r.changes === 0) throw new CardLinked(`card ${id} was already sent to Mímir`);
  }

  byTaskIds(taskIds: string[]): Map<string, Card> {
    if (taskIds.length === 0) return new Map();
    const rows = this.db.prepare(`SELECT * FROM cards WHERE task_id IN (${taskIds.map(() => '?').join(',')})`).all(...taskIds) as Row[];
    return new Map(rows.map((r) => [r.task_id!, toCard(r)]));
  }

  hasOrigin(repo: string, origin: CardOrigin): boolean {
    return this.db.prepare('SELECT 1 FROM cards WHERE repo = ? AND origin = ? LIMIT 1').get(repo, origin) !== undefined;
  }
}
