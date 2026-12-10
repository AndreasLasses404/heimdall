import type { Task, TaskState } from '../tasks/types.ts';
import type { TaskStore } from '../tasks/taskStore.ts';
import type { CardStore } from './cardStore.ts';
import { columnOf } from './types.ts';
import type { Card, Column } from './types.ts';

/** A task as the board shows it, in Verdandi or Urd. */
export type BoardItem = {
  taskId: string; cardId?: string; repo: string; title: string; state: TaskState; column: Column; needsYou: boolean; spend: number;
  /** Mímir has proposed a refined task, so Eitri can build it. */
  hasRefined: boolean;
  /** Eitri's run order, for queued tasks. */
  queuePosition?: number;
};
type Section<T> = { items: T[]; nextCursor?: string };
export type Board = {
  skuld: Section<Card>;
  verdandi: Section<BoardItem>;
  urd: Section<BoardItem> & { collapsed: { discarded: number; closed: number } };
};
export type BoardQuery = {
  repo?: string; limit?: number; skuldCursor?: string; verdandiCursor?: string; urdCursor?: string;
};

const URD_DONE: TaskState[] = ['merged'];
/** The non-terminal states: every task that is not merged, closed or discarded. */
export const VERDANDI: TaskState[] = [
  'refining', 'refinement_review', 'queued', 'building', 'reviewing', 'awaiting_decision', 'paused_budget', 'approved',
];

export function buildBoardItem(task: Task, card: Card | undefined, spend: number): BoardItem {
  const { column, needsYou } = columnOf(task);
  return {
    taskId: task.id, ...(card ? { cardId: card.id } : {}), repo: task.repo,
    title: task.refined?.title ?? card?.title ?? task.repo, state: task.state, column, needsYou, spend,
    hasRefined: task.refined !== undefined,
    ...(task.state === 'queued' && task.queuePosition !== undefined ? { queuePosition: task.queuePosition } : {}),
  };
}

/** The whole board: Skuld's cards, then every task by the column its state maps to. Each section is paged. */
export function buildBoard(deps: { tasks: TaskStore; cards: CardStore }, q: BoardQuery): Board {
  const { tasks, cards } = deps;
  const limit = q.limit ?? 50;
  const items = (page: { items: Task[]; nextCursor?: string }): Section<BoardItem> => {
    const byTask = cards.byTaskIds(page.items.map((t) => t.id));
    const out = page.items.map((t) => buildBoardItem(t, byTask.get(t.id), tasks.taskSpend(t.id)));
    return page.nextCursor ? { items: out, nextCursor: page.nextCursor } : { items: out };
  };
  return {
    skuld: cards.list({ repo: q.repo, limit, cursor: q.skuldCursor }),
    verdandi: items(tasks.page({ states: VERDANDI, repo: q.repo, limit, cursor: q.verdandiCursor })),
    urd: {
      ...items(tasks.page({ states: URD_DONE, repo: q.repo, limit, cursor: q.urdCursor })),
      collapsed: {
        discarded: tasks.count({ states: ['discarded'], repo: q.repo }),
        closed: tasks.count({ states: ['closed'], repo: q.repo }),
      },
    },
  };
}
