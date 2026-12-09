import { useEffect, useRef, useState } from 'react';
import type { DragEvent, ReactNode, RefObject } from 'react';
import { useDragAutoScroll } from '../useDragAutoScroll.ts';
import { api } from '../api.ts';
import type { BoardItem, Card, CardPatch, Task } from '../api.ts';
import { useBoard } from '../useBoard.ts';
import type { BoardSection } from '../useBoard.ts';
import { DoneChip, SkuldCard, TaskCard } from '../components/BoardCard.tsx';
import { Modal } from '../components/Modal.tsx';
import { BOARD_ORDER, moveConfirm, moveFor, nextTarget } from '../../../src/well/moves.ts';
import type { Dragged, Move } from '../../../src/well/moves.ts';
import type { Column as BoardColumn } from '../../../src/well/types.ts';

/** The Verdandi columns: id, title, rune and the tone (a styles.css .tone-* class) the rune is drawn in. */
const VERDANDI_COLUMNS: Array<[BoardItem['column'], string, string, string]> = [
  ['saga', 'Mímir', 'ᚨ', 'tone-saga'], ['queued', 'Queued', 'ᛁ', 'tone-muted'], ['thor', 'Eitri', 'ᚲ', 'tone-thor'],
  ['forseti', 'Forseti', 'ᛏ', 'tone-forseti'], ['awaiting_merge', 'Awaiting your merge', 'ᛉ', 'tone-success'],
];

/** What the confirm modal says for each move: the title, the rune, and the primary button. The body is moveConfirm(). */
function moveCopy(m: Move): { rune: string; tone: string; title: string; cta: string } {
  switch (m.action) {
    case 'send_to_saga': return { rune: 'ᚨ', tone: 'tone-saga', title: 'Send to Mímir?', cta: 'Start Mímir' };
    case 'handoff': return { rune: 'ᚲ', tone: 'tone-thor', title: 'Hand to Eitri?', cta: 'Hand to Eitri' };
    case 'decision': return m.choice === 'saga'
      ? { rune: 'ᚨ', tone: 'tone-saga', title: 'Send back to Mímir?', cta: 'Send back to Mímir' }
      : { rune: 'ᚲ', tone: 'tone-thor', title: 'Send to Eitri?', cta: 'Send to Eitri' };
  }
}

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

const asDraggedTask = (d: Dragged | undefined) => (d?.kind === 'task' && d.state === 'queued' ? d : undefined);

/** Where a dragged item would land in a reorderable list. `index` is the insertion index in the list without the dragged item. */
type Hover = { list: 'backlog' | 'queued'; index: number; targetId: string; after: boolean };
const sameHover = (a: Hover | undefined, b: Hover | undefined) =>
  a === b || (!!a && !!b && a.list === b.list && a.index === b.index && a.targetId === b.targetId && a.after === b.after);

/** Where `moving` lands when dropped on `targetId` in `ids`, or undefined when that leaves it where it is. */
export function hoverFor(list: Hover['list'], ids: string[], moving: string, targetId: string, after: boolean): Hover | undefined {
  if (targetId === moving || !ids.includes(moving)) return undefined;
  const at = ids.filter((id) => id !== moving).indexOf(targetId);
  if (at < 0) return undefined;
  const index = at + (after ? 1 : 0);
  return index === ids.indexOf(moving) ? undefined : { list, index, targetId, after };
}

/** True when the pointer is in the lower half of the element the event is on. */
const inLowerHalf = (e: DragEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect();
  return !(e.clientY < r.top + r.height / 2);
};

/** `cards` with the drop indicator at the place before `rest[index]` (the list without the dragged item). */
function withIndicator(cards: ReactNode[], ids: string[], moving: string | undefined, hover: Hover | undefined, onDrop: () => void) {
  if (!hover || !moving) return cards;
  const rest = ids.filter((id) => id !== moving);
  const at = hover.index < rest.length ? ids.indexOf(rest[hover.index]!) : ids.length;
  const indicator = (
    <li key="drop-indicator" className="drop-indicator" aria-hidden="true"
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); onDrop(); }} />
  );
  return [...cards.slice(0, at), indicator, ...cards.slice(at)];
}

/** A drop target: `ok` while the dragged card can go here, `over` while the pointer is on it. */
type Drop = { ok: boolean; over: boolean; onOver: () => void; onLeave: () => void; onDrop: () => void };
/** A reorderable list: `active` while an indicator is shown, so the gaps between cards accept the drop too. */
type ListDrop = { active: boolean; onLeave: () => void; onDrop: () => void };

type ColumnHead = { rune: string; tone: string; count: number };

/**
 * A board column: a labelled region. With `head` it is a framed Verdandi column with its rune and card count; without, it is
 * a bare list (Skuld, Urd) whose title is only there for assistive tech. `listClass` shapes the list (a grid, chips).
 */
function Column({ id, title, head, drop, list, listClass, children }: {
  id: string; title: string; head?: ColumnHead; drop?: Drop; list?: ListDrop; listClass?: string; children: ReactNode;
}) {
  const ok = drop?.ok ?? false;
  const over = ok && !!drop?.over;
  return (
    <section className={`board-column${head ? '' : ' board-column-bare'}${ok ? ' drop-ok' : ''}${over ? ' drop-over' : ''}`} aria-labelledby={id}
      onDragOver={(e) => {
        if (ok) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; drop!.onOver(); }
        else if (list?.active) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        drop?.onLeave();
        list?.onLeave();
      }}
      onDrop={(e) => {
        if (ok) { e.preventDefault(); drop!.onDrop(); }
        else if (list?.active) { e.preventDefault(); list.onDrop(); }
      }}>
      {head ? (
        <div className="column-head">
          <span className={`column-rune ${head.tone}`} aria-hidden="true">{head.rune}</span>
          <h3 id={id}>{title}</h3>
          <span className="column-count">{head.count}</span>
        </div>
      ) : <h3 id={id} className="sr-only">{title}</h3>}
      <ul className={`board-list${listClass ? ` ${listClass}` : ''}`}>{children}</ul>
    </section>
  );
}

/** One of the three stacked Norn sections: rune, "Name · Stage" heading, italic quote and an optional note at the right. */
function Norn({ id, name, stage, rune, tone, quote, note, children }: {
  id: string; name: string; stage: string; rune: string; tone: string; quote: string; note?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="norn" aria-labelledby={id}>
      <div className="norn-head">
        <span className={`norn-rune ${tone}`} aria-hidden="true">{rune}</span>
        <h2 id={id}>{name} <span className="norn-stage">· {stage}</span></h2>
        <span className="norn-quote">{quote}</span>
        {note && <span className="norn-note">{note}</span>}
      </div>
      {children}
    </section>
  );
}

function ConfirmMove({ move, text, onConfirm, onCancel }: { move: Move; text: string; onConfirm: () => void; onCancel: () => void }) {
  const copy = moveCopy(move);
  return (
    <Modal role="alertdialog" label="Confirm move" describedBy="confirm-move-text" onClose={onCancel}>
      <div className="modal-head">
        <span className={`modal-rune ${copy.tone}`} aria-hidden="true">{copy.rune}</span>
        <h2 className="modal-title">{copy.title}</h2>
      </div>
      <p id="confirm-move-text" className="modal-body">{text}</p>
      <div className="modal-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" autoFocus onClick={onConfirm}>{copy.cta}</button>
      </div>
    </Modal>
  );
}

function AddCardDialog({ repos, initialRepo, returnFocus, onSubmit, onClose }: {
  repos: string[]; initialRepo: string; returnFocus: RefObject<HTMLElement | null>;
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
    <Modal labelledBy="add-card-title" className="add-card" onClose={onClose} returnFocus={returnFocus}>
      <h2 id="add-card-title" className="modal-title">Carve a new card into Skuld</h2>
      <label>Repo for the new card
        <select value={selected} onChange={(e) => setRepo(e.target.value)}>
          <option value="" disabled>Choose a repo…</option>
          {repos.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </label>
      <label>Title<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></label>
      <label>Notes<textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!title.trim() || !selected || busy} onClick={submit}>Add card</button>
      </div>
    </Modal>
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
  const addButton = useRef<HTMLButtonElement>(null);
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
  // Where the dragged item would land. The ref is the source of truth for a drop; the state only draws the indicator,
  // and is set only when the value changes, as dragover fires continuously.
  const [hover, setHoverState] = useState<Hover | undefined>(undefined);
  const hoverRef = useRef<Hover | undefined>(undefined);
  const setHover = (h: Hover | undefined) => {
    if (sameHover(hoverRef.current, h)) return;
    hoverRef.current = h;
    setHoverState(h);
  };
  const [overColumn, setOverColumn] = useState<string | undefined>(undefined);
  const endDrag = () => { setDragged(undefined); setHover(undefined); setOverColumn(undefined); };
  useDragAutoScroll(!!dragged);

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
  const dropOn = (target: BoardColumn): Drop => {
    const id = `col-${target}`;
    return {
      ok: !!dragged && !!moveFor(dragged, target),
      over: overColumn === id,
      onOver: () => setOverColumn(id),
      onLeave: () => setOverColumn((c) => (c === id ? undefined : c)),
      onDrop: () => { if (dragged) propose(dragged, target); endDrag(); },
    };
  };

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
  const queuedIds = verdandi('queued').map((i) => i.taskId);

  // A drop lands where the indicator was shown (the hover), never recomputed from the card it happens on.
  const commitHover = () => {
    const h = hoverRef.current;
    const moving = dragged;
    endDrag();
    if (!h || !moving) return;
    if (h.list === 'backlog' && moving.kind === 'card') {
      const source = skuld.find((c) => c.id === moving.id);
      if (source) move(source, neighboursFor(ids, source.id, h.index));
    } else if (h.list === 'queued' && asDraggedTask(moving)) {
      // Relative to the target in the whole queue: the board may be filtered by repo.
      reorderQueue(moving.id, (rest) => {
        const at = rest.indexOf(h.targetId);
        return at < 0 ? -1 : at + (h.after ? 1 : 0);
      });
    }
  };
  const accept = (e: DragEvent<HTMLElement>) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'; };
  const movingTask = asDraggedTask(dragged);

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
        // Only a queued task dragged over the queue reorders it; any other drag goes on to the column.
        ...(movingTask ? {
          onDragOverHere: (e: DragEvent<HTMLLIElement>) => {
            accept(e);
            setHover(hoverFor('queued', queuedIds, movingTask.id, i.taskId, inLowerHalf(e)));
          },
          onDropHere: commitHover,
        } : {}),
      } : {}),
    };
  };

  // Rejects when the add fails, so the dialog can stay open and show the error.
  const submitCard = (card: { repo: string; title: string; notes?: string }) =>
    api.addCard(card).then(() => { setError(''); setAdding(false); refresh(); });

  return (
    <div className="urds-well">
      <header className="well-header">
        <div className="well-rune" aria-hidden="true">ᛚ</div>
        <div className="well-title">
          <h1>Urd's Well</h1>
          <p className="muted">Where the three Norns weave every task. Drag a card to start an agent; every drop asks first.</p>
        </div>
        <label className="well-filter"><span className="sr-only">Show repo</span>
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">All repos</option>
            {repos.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <button ref={addButton} className="primary well-add" aria-haspopup="dialog" onClick={() => setAdding(true)}>
          <span aria-hidden="true">+</span> Add card
        </button>
      </header>
      {(error || boardError) && <p className="error">{error || boardError}</p>}
      {pending && <ConfirmMove move={pending.move} text={pending.text} onConfirm={() => runMove(pending.move)} onCancel={() => setPending(undefined)} />}
      {adding && <AddCardDialog repos={repos} initialRepo={filter} returnFocus={addButton} onSubmit={submitCard} onClose={() => setAdding(false)} />}

      <div className="norns" data-testid="norns">
      <Norn id="norn-skuld" name="Skuld" stage="To Do" rune="ᛊ" tone="tone-well" quote="what shall be" note="Reorder by drag or Alt+↑/↓">
        <Column id="col-backlog" title="Backlog" listClass="skuld-grid"
          list={{ active: hover?.list === 'backlog', onLeave: () => setHover(undefined), onDrop: commitHover }}>
          {withIndicator(skuld.map((card, i) => (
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
              onDragOver: (e) => {
                if (dragged?.kind !== 'card') return;
                accept(e);
                setHover(hoverFor('backlog', ids, dragged.id, card.id, inLowerHalf(e)));
              },
              onDrop: commitHover,
            }} />
          )), ids, dragged?.kind === 'card' ? dragged.id : undefined, hover?.list === 'backlog' ? hover : undefined, commitHover)}
        </Column>
        <ShowMore label="Show more backlog" visible={!!board?.skuld.nextCursor} onClick={showMore('skuld')} />
      </Norn>

      <Norn id="norn-verdandi" name="Verdandi" stage="In Progress" rune="ᛇ" tone="tone-gold" quote="what is becoming">
        <div className="verdandi-scroll">
          <div className="verdandi-grid">
            {VERDANDI_COLUMNS.map(([column, label, rune, tone]) => {
              const items = verdandi(column);
              const cards = items.map((i) => (
                <TaskCard key={i.taskId} item={i} actions={taskActions(i)} onMerged={column === 'awaiting_merge' ? refresh : undefined} />
              ));
              return (
                <Column key={column} id={`col-${column}`} title={label} head={{ rune, tone, count: items.length }} drop={dropOn(column)}
                  list={column === 'queued' ? { active: hover?.list === 'queued', onLeave: () => setHover(undefined), onDrop: commitHover } : undefined}>
                  {column === 'queued'
                    ? withIndicator(cards, queuedIds, movingTask?.id, hover?.list === 'queued' ? hover : undefined, commitHover)
                    : cards}
                </Column>
              );
            })}
          </div>
        </div>
        <ShowMore label="Show more in progress" visible={!!board?.verdandi.nextCursor} onClick={showMore('verdandi')} />
      </Norn>

      <Norn id="norn-urd" name="Urd" stage="Done" rune="ᚢ" tone="tone-success" quote="what was"
        note={board && `Discarded: ${board.urd.collapsed.discarded} · Closed: ${board.urd.collapsed.closed}`}>
        <Column id="col-done" title="Done" listClass="done-chips">
          {(board?.urd.items ?? []).map((i) => <DoneChip key={i.taskId} item={i} />)}
        </Column>
        <ShowMore label="Show more done" visible={!!board?.urd.nextCursor} onClick={showMore('urd')} />
      </Norn>
      </div>
    </div>
  );
}
