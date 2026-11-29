import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../api.ts';
import type { BoardItem, Card, CardPatch, Task } from '../api.ts';
import { useBoard } from '../useBoard.ts';
import type { BoardSection } from '../useBoard.ts';
import { SkuldCard, TaskCard } from '../components/BoardCard.tsx';

const VERDANDI_COLUMNS: Array<[BoardItem['column'], string]> = [
  ['saga', 'Saga'], ['queued', 'Queued'], ['thor', 'Thor'], ['forseti', 'Forseti'], ['awaiting_merge', 'Awaiting your merge'],
];

/** The before/after patch that puts `moving` at `targetIndex` of the list without it (0 = top). */
export function neighboursFor(ids: string[], moving: string, targetIndex: number): CardPatch {
  const rest = ids.filter((id) => id !== moving);
  const before = rest[targetIndex - 1];
  const after = rest[targetIndex];
  return { ...(before ? { before } : {}), ...(after ? { after } : {}) };
}

function Column({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="board-column" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      <ul className="board-list">{children}</ul>
    </section>
  );
}

function Norn({ name, stage, subtitle, children }: { name: string; stage: string; subtitle: string; children: ReactNode }) {
  return (
    <section className="panel norn">
      <h2>{name} ({stage})</h2>
      <p className="muted norn-subtitle">{subtitle}</p>
      <div className="board-columns">{children}</div>
    </section>
  );
}

function ShowMore({ label, visible, onClick }: { label: string; visible: boolean; onClick: () => void }) {
  return visible ? <button onClick={onClick}>{label}</button> : null;
}

export function UrdsWell() {
  const [repos, setRepos] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const { board, error: boardError, refresh, more } = useBoard(filter || undefined);
  const [error, setError] = useState('');
  const [newRepo, setNewRepo] = useState('');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const dragging = useRef<string | undefined>(undefined);

  useEffect(() => {
    api.repos().then((r) => { setRepos(r); setNewRepo((cur) => cur || r[0] || ''); }).catch((e: Error) => setError(e.message));
  }, []);

  const act = (p: Promise<unknown>) => p.then(() => { setError(''); refresh(); }).catch((e: Error) => setError(e.message));
  const skuld = board?.skuld.items ?? [];
  const ids = skuld.map((c) => c.id);
  const move = (card: Card, patch: CardPatch) => { if (patch.before || patch.after) act(api.updateCard(card.id, patch)); };
  const showMore = (section: BoardSection) => () => more(section);

  const addCard = () => {
    const t = title.trim();
    if (!t || !newRepo) return;
    act(api.addCard({ repo: newRepo, title: t, ...(notes.trim() ? { notes } : {}) }).then(() => { setTitle(''); setNotes(''); }));
  };

  return (
    <div className="urds-well">
      <section className="panel">
        <h2>Urd's Well</h2>
        <p className="muted">Everything planned, across your repos. Send a Backlog card to Saga to start it.</p>
        {(error || boardError) && <p className="error">{error || boardError}</p>}
        <label>Show repo
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">All repos</option>
            {repos.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
      </section>

      <div className="norns" data-testid="norns">
      <Norn name="Skuld" stage="To Do" subtitle="what shall be">
        <Column id="col-backlog" title="Backlog">
          {skuld.map((card, i) => (
            <SkuldCard key={`${card.id}:${card.updatedAt}`} card={card} actions={{
              onSave: (patch) => act(api.updateCard(card.id, patch)),
              onDelete: () => act(api.deleteCard(card.id)),
              onSend: () => {
                api.createTask({ cardId: card.id })
                  .then((t: Task) => { location.hash = `#/task/${encodeURIComponent(t.id)}`; })
                  .catch((e: Error) => setError(e.message));
              },
              onKeyMove: (d) => {
                const to = i + d;
                if (to < 0 || to >= skuld.length) return;
                move(card, neighboursFor(ids, card.id, to));
              },
              onDragStart: () => { dragging.current = card.id; },
              onDrop: () => {
                const moving = dragging.current;
                dragging.current = undefined;
                const dragged = skuld.find((c) => c.id === moving);
                if (!dragged || moving === card.id) return;
                const target = ids.filter((id) => id !== moving).indexOf(card.id);
                move(dragged, neighboursFor(ids, dragged.id, target));
              },
            }} />
          ))}
        </Column>
        <ShowMore label="Show more backlog" visible={!!board?.skuld.nextCursor} onClick={showMore('skuld')} />
        <div className="add-card">
          <h3>Add card</h3>
          <label>Repo for the new card
            <select value={newRepo} onChange={(e) => setNewRepo(e.target.value)}>
              {repos.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
          <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></label>
          <label>Notes<textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <button className="primary" disabled={!title.trim() || !newRepo} onClick={addCard}>Add card</button>
        </div>
      </Norn>

      <Norn name="Verdandi" stage="In Progress" subtitle="what is becoming">
        {VERDANDI_COLUMNS.map(([column, label]) => (
          <Column key={column} id={`col-${column}`} title={label}>
            {(board?.verdandi.items ?? []).filter((i) => i.column === column).map((i) => <TaskCard key={i.taskId} item={i} />)}
          </Column>
        ))}
        <ShowMore label="Show more in progress" visible={!!board?.verdandi.nextCursor} onClick={showMore('verdandi')} />
      </Norn>

      <Norn name="Urd" stage="Done" subtitle="what was">
        <Column id="col-done" title="Done">
          {(board?.urd.items ?? []).map((i) => <TaskCard key={i.taskId} item={i} />)}
        </Column>
        <ShowMore label="Show more done" visible={!!board?.urd.nextCursor} onClick={showMore('urd')} />
        {board && <p className="muted">Discarded: {board.urd.collapsed.discarded} · Closed: {board.urd.collapsed.closed}</p>}
      </Norn>
      </div>
    </div>
  );
}
