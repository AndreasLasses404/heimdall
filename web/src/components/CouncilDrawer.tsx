import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { api } from '../api.ts';
import type { DialogueEntry, TaskWithSpend } from '../api.ts';
import { useEventStream } from '../ws.ts';
import { relativeTime, taskLabel } from '../tasks.ts';

const NAMES = { owner: 'You', saga: 'Saga', thor: 'Thor', forseti: 'Forseti', heimdall: 'Heimdall' } as const;
const TERMINAL = new Set(['merged', 'closed', 'discarded']);

const Agent = ({ who }: { who: keyof typeof NAMES }) => <span className={`agent agent-${who}`}>{NAMES[who]}</span>;

export function DialogueList({ entries }: { entries: DialogueEntry[] }) {
  if (entries.length === 0) return <p className="muted">No exchanges yet.</p>;
  return (
    <ol className="exchanges">
      {entries.map((e, i) => (
        <li key={i} className={`exchange${e.tone ? ` tone-${e.tone}` : ''}`}>
          <div className="exchange-head">
            <span><Agent who={e.from} />{e.to && <> <span aria-label="to">→</span> <Agent who={e.to} /></>}</span>
            <time className="muted" dateTime={e.ts} title={new Date(e.ts).toLocaleString()}>{relativeTime(e.ts)}</time>
          </div>
          <div className="exchange-title">{e.title}</div>
          {e.body && <p className="exchange-body">{e.body}</p>}
          {e.items && e.items.length > 0 && <ul>{e.items.map((it, j) => <li key={j}>{it}</li>)}</ul>}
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
  const [tasks, setTasks] = useState<TaskWithSpend[]>([]);
  const [picked, setPicked] = useState<string>();
  const [entries, setEntries] = useState<DialogueEntry[]>([]);
  const [error, setError] = useState('');

  const loadTasks = useCallback(() => {
    api.tasks().then(setTasks).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(loadTasks, [loadTasks]);

  const newest = [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const taskId = routeTaskId ?? (picked && tasks.some((t) => t.id === picked) ? picked : defaultTaskId(tasks));

  const loadDialogue = useCallback(() => {
    if (!taskId) { setEntries([]); return; }
    api.dialogue(taskId).then((d) => { setEntries(d); setError(''); }).catch((e: Error) => setError(e.message));
  }, [taskId]);
  useEffect(loadDialogue, [loadDialogue]);
  useEventStream((ev) => {
    if (ev.kind !== 'state') return;
    loadTasks();
    if (ev.taskId === taskId) loadDialogue();
  });

  const routed = routeTaskId ? tasks.find((t) => t.id === routeTaskId) : undefined;
  return (
    <>
      {routeTaskId ? (
        <p className="muted">{routed ? taskLabel(routed) : 'This task'}</p>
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
      {open && <div className="drawer-backdrop" data-testid="drawer-backdrop" onClick={onClose} />}
      <aside id={COUNCIL_ID} className={`drawer${open ? ' open' : ''}`} aria-label="Council" inert={!open}>
        <div className="drawer-head">
          <h2>Council</h2>
          <button ref={closeRef} onClick={onClose} aria-label="Close council">Close</button>
        </div>
        <div className="drawer-body">
          {open && <CouncilBody routeTaskId={routeTaskId} />}
        </div>
      </aside>
    </>
  );
}
