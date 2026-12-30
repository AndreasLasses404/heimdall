import type { Task } from '../tasks/types.ts';

/** Where a card came from. An open set: a later card-improving agent adds its own value. */
export type CardOrigin = 'ui' | 'cli' | 'import';

/** A to-do item in Urd's Well. Its column is derived from its task (see columnOf), never stored. */
export type Card = {
  id: string; repo: string; title: string; notes: string; position: number; origin: CardOrigin;
  taskId?: string; createdAt: string; updatedAt: string;
};

export type Column = 'backlog' | 'mimir' | 'queued' | 'eitri' | 'forseti' | 'awaiting_merge' | 'done' | 'discarded' | 'closed';
export type Norn = 'skuld' | 'verdandi' | 'urd';

export const NORN_OF: Record<Column, Norn> = {
  backlog: 'skuld',
  mimir: 'verdandi', queued: 'verdandi', eitri: 'verdandi', forseti: 'verdandi', awaiting_merge: 'verdandi',
  done: 'urd', discarded: 'urd', closed: 'urd',
};

const PAUSED_COLUMN = { refining: 'mimir', building: 'eitri', reviewing: 'forseti' } as const;

export function columnOf(task: Pick<Task, 'state' | 'pausedFrom' | 'lastVerdict' | 'lastReport'>): { column: Column; needsYou: boolean } {
  switch (task.state) {
    case 'refining': return { column: 'mimir', needsYou: false };
    case 'refinement_review': return { column: 'mimir', needsYou: true };
    case 'queued': return { column: 'queued', needsYou: false };
    case 'building': return { column: 'eitri', needsYou: false };
    case 'reviewing': return { column: 'forseti', needsYou: false };
    case 'approved': return { column: 'awaiting_merge', needsYou: false };
    case 'merged': return { column: 'done', needsYou: false };
    case 'discarded': return { column: 'discarded', needsYou: false };
    case 'closed': return { column: 'closed', needsYou: false };
    // Paused by the usage window: it resumes by itself when the window resets.
    case 'paused_budget': return { column: PAUSED_COLUMN[task.pausedFrom ?? 'refining'], needsYou: false };
    case 'awaiting_decision': {
      const column = task.lastVerdict ? 'forseti' : task.lastReport ? 'eitri' : 'mimir';
      return { column, needsYou: true };
    }
  }
}

export const POSITION_STEP = 1024;
/** Below this gap between neighbours, the repo's positions are renumbered. */
export const MIN_POSITION_GAP = 1e-6;

export function positionBetween(before?: number, after?: number): number {
  if (before !== undefined && after !== undefined) return (before + after) / 2;
  if (before !== undefined) return before + POSITION_STEP;
  if (after !== undefined) return after - POSITION_STEP;
  return POSITION_STEP;
}
