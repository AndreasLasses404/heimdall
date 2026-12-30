import { useState } from 'react';
import type { DragEvent, KeyboardEvent } from 'react';
import type { BoardItem, Card } from '../api.ts';
import { ConfirmButton } from './ConfirmButton.tsx';
import { MergeButton } from './MergeButton.tsx';
import { RepoTag, RunningDot } from './ui.tsx';

/** Alt+↑/↓ reorder within the column; Alt+←/→ move to the next agent. Only on the card itself, not its buttons. */
export type CardKeys = { onKeyMove?: (direction: -1 | 1) => void; onKeyShift?: (direction: -1 | 1) => void };

function onAltArrow(keys: CardKeys) {
  return (e: KeyboardEvent<HTMLLIElement>) => {
    if (!e.altKey || e.target !== e.currentTarget) return;
    const map = { ArrowUp: [keys.onKeyMove, -1], ArrowDown: [keys.onKeyMove, 1], ArrowLeft: [keys.onKeyShift, -1], ArrowRight: [keys.onKeyShift, 1] } as const;
    const hit = map[e.key as keyof typeof map];
    if (!hit?.[0]) return;
    e.preventDefault();
    hit[0](hit[1]);
  };
}

function startDrag(id: string, onDragStart: () => void) {
  return (e: DragEvent<HTMLLIElement>) => { e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'move'; onDragStart(); };
}

export type TaskCardActions = CardKeys & {
  onDragStart: () => void;
  onDragEnd: () => void;
  /** Set while a queued task is dragged (the queue reorders): the pointer is over this card. */
  onDragOverHere?: (e: DragEvent<HTMLLIElement>) => void;
  /** Set together with onDragOverHere: a drop on this card stays on it. */
  onDropHere?: () => void;
};

/** The states in which an agent is running: their label gets a pulsing dot. */
const LIVE_STATES: ReadonlySet<string> = new Set(['refining', 'building', 'reviewing']);

/** A task in Verdandi. Draggable when the owner can move it: to the next agent, or within the queue. */
export function TaskCard({ item, actions, onMerged }: { item: BoardItem; actions?: TaskCardActions; onMerged?: () => void }) {
  return (
    <li
      className={`board-card${item.needsYou ? ' needs-you' : ''}`} tabIndex={0} draggable={actions ? true : undefined}
      onDragStart={actions && startDrag(item.taskId, actions.onDragStart)}
      onDragEnd={actions?.onDragEnd}
      onDragOver={actions?.onDragOverHere}
      onDrop={actions?.onDropHere && ((e) => { e.preventDefault(); e.stopPropagation(); actions.onDropHere!(); })}
      onKeyDown={actions && onAltArrow(actions)}
    >
      <a className="card-title" href={`#/task/${encodeURIComponent(item.taskId)}`}>{item.title}</a>
      <div className="card-meta">
        <RepoTag>{item.repo}</RepoTag>
        <span className="task-state" data-state={item.state}>
          {item.state}
          {LIVE_STATES.has(item.state) && <RunningDot />}
        </span>
      </div>
      {item.needsYou && <span className="badge needs">Needs you</span>}
      {onMerged && <div className="card-actions"><MergeButton taskId={item.taskId} onMerged={onMerged} /></div>}
    </li>
  );
}

/** A finished task in Urd: a compact chip that links to the task. Not draggable. */
export function DoneChip({ item }: { item: BoardItem }) {
  return (
    <li className="done-chip">
      <span className="done-chip-rune" aria-hidden="true">ᛞ</span>
      <a href={`#/task/${encodeURIComponent(item.taskId)}`}>{item.title}</a>
      <span className="done-chip-repo">{item.repo}</span>
    </li>
  );
}

export type SkuldCardActions = CardKeys & {
  onSave: (patch: { title: string; notes: string }) => void;
  onDelete: () => void;
  onSend: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  /** Accepts the drag (preventDefault) only when a card can be reordered here, and tracks where it would land. */
  onDragOver: (e: DragEvent<HTMLLIElement>) => void;
  onDrop: () => void;
};

/** A Skuld card: editable, deletable, reorderable (drag or Alt+↑/↓) until it is sent to Mímir (button, drag or Alt+→). */
export function SkuldCard({ card, actions }: { card: Card; actions: SkuldCardActions }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(card.title);
  const [notes, setNotes] = useState(card.notes);
  return (
    <li
      className="board-card skuld-card" tabIndex={0} draggable
      onDragStart={startDrag(card.id, actions.onDragStart)}
      onDragEnd={actions.onDragEnd}
      onDragOver={actions.onDragOver}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); actions.onDrop(); }}
      onKeyDown={onAltArrow(actions)}
    >
      {editing ? (
        <>
          <label>Card title<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>Card notes<textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <div className="card-actions">
            <button className="primary" disabled={!title.trim()} onClick={() => { setEditing(false); actions.onSave({ title, notes }); }}>Save</button>
            <button onClick={() => { setEditing(false); setTitle(card.title); setNotes(card.notes); }}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <div className="card-head">
            <span className="card-grip" aria-hidden="true">⠿</span>
            <strong className="card-title">{card.title}</strong>
          </div>
          {card.notes && <p className="muted card-notes">{card.notes}</p>}
          <div className="card-meta">
            <RepoTag>{card.repo}</RepoTag>
            {card.origin === 'cli' && <span className="cli-tag">from CLI</span>}
          </div>
          <div className="card-actions">
            <button className="send-mimir" onClick={actions.onSend}><span className="send-mimir-rune" aria-hidden="true">ᚨ</span> Send to Mímir</button>
            <button onClick={() => setEditing(true)}>Edit</button>
            <ConfirmButton label="Delete" confirmLabel="Confirm delete" onConfirm={actions.onDelete} />
          </div>
        </>
      )}
    </li>
  );
}
