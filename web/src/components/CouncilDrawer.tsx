import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { api } from '../api.ts';
import type { DialogueEntry, TaskWithSpend } from '../api.ts';
import { useEventStream } from '../ws.ts';
import { relativeTime, taskLabel } from '../tasks.ts';
import { useTasks } from '../useTasks.ts';

const NAMES = { owner: 'You', saga: 'Saga', thor: 'Thor', forseti: 'Forseti', heimdall: 'Heimdall' } as const;
/** The rune each sender carries on their avatar (same runes as the sidebar). */
const RUNES = { owner: 'ᛗ', saga: 'ᚨ', thor: 'ᚦ', forseti: 'ᛏ', heimdall: 'ᚺ' } as const;
const TERMINAL = new Set(['merged', 'closed', 'discarded']);

const Agent = ({ who }: { who: keyof typeof NAMES }) => <span className={`agent agent-${who}`}>{NAMES[who]}</span>;

export function DialogueList({ entries }: { entries: DialogueEntry[] }) {
  if (entries.length === 0) return <p className="muted">No exchanges yet.</p>;
  return (
    <ol className="exchanges">
      {[...entries].reverse().map((e, i) => (
        <li key={i} className={`exchange${e.tone ? ` tone-${e.tone}` : ''}`}>
          <span className={`exchange-avatar agent-${e.from}`} aria-hidden="true">{RUNES[e.from]}</span>
          <div className="exchange-main">
            <div className="exchange-head">
              <span><Agent who={e.from} />{e.to && <> <span aria-hidden="true">→</span> <span className="sr-only">to</span> <Agent who={e.to} /></>}</span>
              <time className="muted" dateTime={e.ts} title={new Date(e.ts).toLocaleString()}>{relativeTime(e.ts)}</time>
            </div>
            <div className="exchange-title">{e.title}</div>
            {e.body && <p className="exchange-body">{e.body}</p>}
            {e.items && e.items.length > 0 && <ul>{e.items.map((it, j) => <li key={j}>{it}</li>)}</ul>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The task to show when none is picked: the most recently updated unfinished one, else the newest. */
export function defaultTaskId(tasks: TaskWithSpend[]): string | undefined {
  const byUpdated = [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (byUpdated.find((t) => !TERMINAL.has(t.state)) ?? [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0])?.id;
}

function CouncilBody({ routeTaskId }: { routeTaskId?: string }) {
  const { tasks, error: tasksError } = useTasks();
  const [picked, setPicked] = useState<string>();
  // Entries are tagged with their task, so a slow answer for another task is never shown.
  const [loaded, setLoaded] = useState<{ taskId: string; entries: DialogueEntry[] }>();
  const [tick, setTick] = useState(0);
  const [dialogueError, setDialogueError] = useState('');
  const error = tasksError || dialogueError;

  const newest = [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const taskId = routeTaskId ?? (picked && tasks.some((t) => t.id === picked) ? picked : defaultTaskId(tasks));

  useEffect(() => {
    if (!taskId) return;
    let stale = false;
    setDialogueError('');
    api.dialogue(taskId)
      .then((entries) => { if (!stale) { setLoaded({ taskId, entries }); setDialogueError(''); } })
      .catch((e: Error) => { if (!stale) setDialogueError(e.message); });
    return () => { stale = true; };
  }, [taskId, tick]);
  useEventStream((ev) => { if (ev.kind === 'state' && ev.taskId === taskId) setTick((n) => n + 1); });
  const entries = loaded && loaded.taskId === taskId ? loaded.entries : [];

  const routed = routeTaskId ? tasks.find((t) => t.id === routeTaskId) : undefined;
  return (
    <>
      {routeTaskId ? (
        <>
          <p className="drawer-sub">Following this task · newest first</p>
          <p className="muted">{routed ? taskLabel(routed) : 'This task'}</p>
        </>
      ) : (
        <label>Task
          <select value={taskId ?? ''} onChange={(e) => setPicked(e.target.value)} disabled={newest.length === 0}>
            {newest.length === 0 && <option value="">No tasks</option>}
            {newest.map((t) => <option key={t.id} value={t.id}>{taskLabel(t)} ({t.state})</option>)}
          </select>
        </label>
      )}
      {error && <p className="error">{error}</p>}
      <DialogueList entries={entries} />
    </>
  );
}

export const COUNCIL_ID = 'council-drawer';

/** Right-side drawer showing the agents' exchange for one task. Closed: nothing inside is mounted or fetched. */
export function CouncilDrawer({ open, onClose, routeTaskId }: { open: boolean; onClose: () => void; routeTaskId?: string }) {
  const closeRef: RefObject<HTMLButtonElement | null> = useRef(null);
  const mounted = useRef(false);
  useEffect(() => {
    // Move focus in when the drawer opens, but not when the page loads with it already open.
    if (open && mounted.current) closeRef.current?.focus();
    mounted.current = true;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  return (
    <>
      <aside id={COUNCIL_ID} className={`drawer${open ? ' open' : ''}`} aria-label="Council" inert={!open}>
        <div className="drawer-head">
          <span className="drawer-rune" aria-hidden="true">ᛗ</span>
          <h2>The Council</h2>
          <button ref={closeRef} className="drawer-close" onClick={onClose} aria-label="Close council"><span aria-hidden="true">✕</span></button>
        </div>
        <div className="drawer-body">
          {open && <CouncilBody routeTaskId={routeTaskId} />}
        </div>
      </aside>
    </>
  );
}
