import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../api.ts';
import type { BoardItem, Card, CardPatch, Task } from '../api.ts';
import { useBoard } from '../useBoard.ts';
import type { BoardSection } from '../useBoard.ts';
import { SkuldCard, TaskCard } from '../components/BoardCard.tsx';
import { BOARD_ORDER, moveConfirm, moveFor, nextTarget } from '../../../src/well/moves.ts';
import type { Dragged, Move } from '../../../src/well/moves.ts';
import type { Column as BoardColumn } from '../../../src/well/types.ts';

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

const asDragged = (i: BoardItem): Dragged =>
  ({ kind: 'task', id: i.taskId, title: i.title, column: i.column, state: i.state, hasRefined: i.hasRefined });
const cardDragged = (c: Card): Dragged => ({ kind: 'card', id: c.id, title: c.title, column: 'backlog' });
const movable = (d: Dragged) => BOARD_ORDER.some((c) => moveFor(d, c));

/** A drop target: `ok` while the dragged card can go here. */
type Drop = { ok: boolean; onDrop: () => void };

function Column({ id, title, drop, children }: { id: string; title: string; drop?: Drop; children: ReactNode }) {
  const ok = drop?.ok ?? false;
  return (
    <section className={`board-column${ok ? ' drop-ok' : ''}`} aria-labelledby={id}
      onDragOver={(e) => { if (ok) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
      onDrop={(e) => { if (ok) { e.preventDefault(); drop!.onDrop(); } }}>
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

function ConfirmMove({ text, onConfirm, onCancel }: { text: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div role="alertdialog" aria-label="Confirm move" className="panel confirm-move"
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}>
      <p>{text}</p>
      <div className="row">
        <button className="primary" autoFocus onClick={onConfirm}>Confirm</button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function AddCardDialog({ repos, initialRepo, onSubmit, onClose }: {
  repos: string[]; initialRepo: string;
  onSubmit: (card: { repo: string; title: string; notes?: string }) => Promise<unknown>; onClose: () => void;
}) {
  const [repo, setRepo] = useState(initialRepo);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Never a silent default: picking the first repo sent cards to the wrong repo.
  const selected = repo;

  const submit = () => {
    const t = title.trim();
    if (!t || !selected || busy) return;
    setBusy(true);
    setError('');
    onSubmit({ repo: selected, title: t, ...(notes.trim() ? { notes } : {}) })
      .catch((e: Error) => { setError(e.message); setBusy(false); });
  };

  return (
    <div role="dialog" aria-label="Add card" className="panel add-card"
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <label>Repo for the new card
        <select value={selected} onChange={(e) => setRepo(e.target.value)}>
          <option value="" disabled>Choose a repo…</option>
          {repos.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </label>
      <label>Title<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></label>
      <label>Notes<textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="primary" disabled={!title.trim() || !selected || busy} onClick={submit}>Add</button>
        <button onClick={onClose}>Cancel</button>
      </div>
    </div>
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
  const [adding, setAdding] = useState(false);
  const [dragged, setDragged] = useState<Dragged | undefined>(undefined);
  const [pending, setPending] = useState<{ move: Move; text: string } | undefined>(undefined);

  useEffect(() => {
    api.repos().then(setRepos).catch((e: Error) => setError(e.message));
  }, []);

  const act = (p: Promise<unknown>) => p.then(() => { setError(''); refresh(); }).catch((e: Error) => setError(e.message));
  const skuld = board?.skuld.items ?? [];
  const ids = skuld.map((c) => c.id);
  const move = (card: Card, patch: CardPatch) => { if (patch.before || patch.after) act(api.updateCard(card.id, patch)); };
  const showMore = (section: BoardSection) => () => more(section);
  const endDrag = () => setDragged(undefined);

  // Every move to another agent starts or queues a run, so it waits for a confirm.
  const propose = (d: Dragged, target: BoardColumn | undefined) => {
    const m = target && moveFor(d, target);
    if (m) setPending({ move: m, text: moveConfirm(m, d.title) });
  };
  const runMove = (m: Move) => {
    setPending(undefined);
    act(m.action === 'send_to_saga' ? api.createTask({ cardId: m.cardId })
      : m.action === 'handoff' ? api.handoff(m.taskId) : api.decide(m.taskId, m.choice));
  };
  const dropOn = (target: BoardColumn): Drop => ({
    ok: !!dragged && !!moveFor(dragged, target),
    onDrop: () => { if (dragged) propose(dragged, target); endDrag(); },
  });

  // The queue spans every repo, so a reorder starts from the whole queue, not the board's filtered view.
  const reorderQueue = (moving: string, at: (rest: string[], full: string[]) => number) =>
    act(api.queue().then((q) => {
      const full = q.map((t) => t.id);
      const rest = full.filter((id) => id !== moving);
      const i = at(rest, full);
      if (i < 0 || i > rest.length) return;
      rest.splice(i, 0, moving);
      return api.reorder(rest);
    }));
  const verdandi = (column: BoardColumn) => {
    const items = (board?.verdandi.items ?? []).filter((i) => i.column === column);
    return column === 'queued' ? items.sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0)) : items;
  };
  const taskActions = (i: BoardItem) => {
    const d = asDragged(i);
    const queued = i.state === 'queued';
    if (!queued && !movable(d)) return undefined;
    return {
      onDragStart: () => setDragged(d),
      onDragEnd: endDrag,
      onKeyShift: (dir: -1 | 1) => propose(d, nextTarget(d, dir)),
      ...(queued ? {
        onKeyMove: (dir: -1 | 1) => reorderQueue(i.taskId, (_rest, full) => full.indexOf(i.taskId) + dir),
        onDropHere: () => {
          const moving = dragged;
          endDrag();
          if (moving?.kind === 'task' && moving.state === 'queued' && moving.id !== i.taskId) {
            reorderQueue(moving.id, (rest) => rest.indexOf(i.taskId));
          }
        },
      } : {}),
    };
  };

  // Rejects when the add fails, so the dialog can stay open and show the error.
  const submitCard = (card: { repo: string; title: string; notes?: string }) =>
    api.addCard(card).then(() => { setError(''); setAdding(false); refresh(); });

  return (
    <div className="urds-well">
      <div className="well-toolbar">
        <button className="primary" aria-haspopup="dialog" onClick={() => setAdding(true)}>Add card</button>
        <label>Show repo
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">All repos</option>
            {repos.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
      </div>
      {(error || boardError) && <p className="error">{error || boardError}</p>}
      {pending && <ConfirmMove text={pending.text} onConfirm={() => runMove(pending.move)} onCancel={() => setPending(undefined)} />}
      {adding && <AddCardDialog repos={repos} initialRepo={filter} onSubmit={submitCard} onClose={() => setAdding(false)} />}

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
              onKeyShift: (d) => propose(cardDragged(card), nextTarget(cardDragged(card), d)),
              onDragStart: () => setDragged(cardDragged(card)),
              onDragEnd: endDrag,
              onDrop: () => {
                const moving = dragged;
                endDrag();
                const source = moving?.kind === 'card' ? skuld.find((c) => c.id === moving.id) : undefined;
                if (!source || source.id === card.id) return;
                const target = ids.filter((id) => id !== source.id).indexOf(card.id);
                move(source, neighboursFor(ids, source.id, target));
              },
            }} />
          ))}
        </Column>
        <ShowMore label="Show more backlog" visible={!!board?.skuld.nextCursor} onClick={showMore('skuld')} />
      </Norn>

      <Norn name="Verdandi" stage="In Progress" subtitle="what is becoming">
        {VERDANDI_COLUMNS.map(([column, label]) => (
          <Column key={column} id={`col-${column}`} title={label} drop={dropOn(column)}>
            {verdandi(column).map((i) => (
              <TaskCard key={i.taskId} item={i} actions={taskActions(i)} onMerged={column === 'awaiting_merge' ? refresh : undefined} />
            ))}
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
