import { useState } from 'react';
import type { BoardItem, Card } from '../api.ts';
import { ConfirmButton } from './ConfirmButton.tsx';

/** A task in Verdandi or Urd: read-only, moved by the agents and the owner's buttons, never by dragging. */
export function TaskCard({ item }: { item: BoardItem }) {
  return (
    <li className={`board-card${item.needsYou ? ' needs-you' : ''}`} tabIndex={0}>
      <a href={`#/task/${encodeURIComponent(item.taskId)}`}>{item.title}</a>
      <div className="row">
        <span className="badge">{item.repo}</span>
        {item.needsYou && <span className="badge needs">Needs you</span>}
      </div>
    </li>
  );
}

export type SkuldCardActions = {
  onSave: (patch: { title: string; notes: string }) => void;
  onDelete: () => void;
  onSend: () => void;
  onKeyMove: (direction: -1 | 1) => void;
  onDragStart: () => void;
  onDrop: () => void;
};

/** A Skuld card: editable, deletable, reorderable (drag or Alt+↑/↓) until it is sent to Saga. */
export function SkuldCard({ card, actions }: { card: Card; actions: SkuldCardActions }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(card.title);
  const [notes, setNotes] = useState(card.notes);
  return (
    <li
      className="board-card" tabIndex={0} draggable
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', card.id); e.dataTransfer.effectAllowed = 'move'; actions.onDragStart(); }}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
      onDrop={(e) => { e.preventDefault(); actions.onDrop(); }}
      onKeyDown={(e) => {
        if (!e.altKey || e.target !== e.currentTarget) return;
        if (e.key === 'ArrowUp') { e.preventDefault(); actions.onKeyMove(-1); }
        if (e.key === 'ArrowDown') { e.preventDefault(); actions.onKeyMove(1); }
      }}
    >
      {editing ? (
        <>
          <label>Card title<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>Card notes<textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <div className="row">
            <button className="primary" disabled={!title.trim()} onClick={() => { setEditing(false); actions.onSave({ title, notes }); }}>Save</button>
            <button onClick={() => { setEditing(false); setTitle(card.title); setNotes(card.notes); }}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <strong>{card.title}</strong>
          {card.notes && <p className="muted card-notes">{card.notes}</p>}
          <div className="row">
            <span className="badge">{card.repo}</span>
            <button className="primary" onClick={actions.onSend}>Send to Saga</button>
            <button onClick={() => setEditing(true)}>Edit</button>
            <ConfirmButton label="Delete" confirmLabel="Confirm delete" onConfirm={actions.onDelete} />
          </div>
        </>
      )}
    </li>
  );
}
