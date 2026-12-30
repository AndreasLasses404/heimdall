// Which drops on Urd's Well start which owner action. Pure rules: the board UI asks, the server enforces.
import type { BoardItem } from './board.ts';
import type { Column } from './types.ts';

/** What is being dragged: a backlog card, or a task on the board. */
export type Dragged =
  | { kind: 'card'; id: string; title: string; column: 'backlog' }
  | { kind: 'task'; id: string; title: string; column: Column; state: BoardItem['state']; hasRefined: boolean };

/** An owner action a drop starts. Each one maps to an existing API call. */
export type Move =
  | { action: 'send_to_mimir'; cardId: string }
  | { action: 'handoff'; taskId: string }
  | { action: 'decision'; taskId: string; choice: 'mimir' | 'eitri' };

/** The board's columns, left to right. */
export const BOARD_ORDER: readonly Column[] = ['backlog', 'mimir', 'queued', 'eitri', 'forseti', 'awaiting_merge', 'done'];

const TO_EITRI: ReadonlySet<Column> = new Set(['queued', 'eitri']);

/** The move a drop of `d` on `target` starts, or undefined when that column does not take it. */
export function moveFor(d: Dragged, target: Column): Move | undefined {
  if (d.kind === 'card') return target === 'mimir' ? { action: 'send_to_mimir', cardId: d.id } : undefined;
  if (d.state === 'refinement_review') {
    return d.hasRefined && TO_EITRI.has(target) ? { action: 'handoff', taskId: d.id } : undefined;
  }
  if (d.state === 'awaiting_decision') {
    if (target === 'mimir') return { action: 'decision', taskId: d.id, choice: 'mimir' };
    if (d.hasRefined && TO_EITRI.has(target)) return { action: 'decision', taskId: d.id, choice: 'eitri' };
  }
  return undefined;
}

/** The nearest other column in `direction` (-1 left, 1 right) that takes `d`: the keyboard equivalent of a drag. */
export function nextTarget(d: Dragged, direction: -1 | 1): Column | undefined {
  for (let i = BOARD_ORDER.indexOf(d.column) + direction; i >= 0 && i < BOARD_ORDER.length; i += direction) {
    const c = BOARD_ORDER[i]!;
    if (moveFor(d, c)) return c;
  }
  return undefined;
}

/** The confirmation shown before a move: every move starts or queues an agent run. */
export function moveConfirm(m: Move, title: string): string {
  const mimir = 'This starts a Mímir run on your Pro usage.';
  const eitri = 'This queues an Eitri run on your Pro usage.';
  switch (m.action) {
    case 'send_to_mimir': return `Send “${title}” to Mímir? ${mimir}`;
    case 'handoff': return `Hand “${title}” to Eitri? ${eitri}`;
    case 'decision': return m.choice === 'mimir' ? `Send “${title}” back to Mímir? ${mimir}` : `Send “${title}” to Eitri? ${eitri}`;
  }
}
