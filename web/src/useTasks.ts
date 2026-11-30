import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import type { TaskWithSpend } from './api.ts';
import { useEventStream } from './ws.ts';

/**
 * Every active (non-terminal) task, however many tasks exist (all pages of `active` are followed),
 * merged with the newest page of up to this many tasks of any state. Older finished tasks live in Urd's Well.
 */
const HOME_TASK_LIMIT = 200;

async function loadActive(): Promise<TaskWithSpend[]> {
  const out: TaskWithSpend[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.taskPage({ limit: HOME_TASK_LIMIT, active: true, ...(cursor ? { cursor } : {}) });
    out.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

/** All active tasks plus the newest ones, reloaded whenever any task changes state. */
export function useTasks(): { tasks: TaskWithSpend[]; error: string; refresh: () => void; setError: (e: string) => void } {
  const [tasks, setTasks] = useState<TaskWithSpend[]>([]);
  const [error, setError] = useState('');
  const latest = useRef(0);
  const refresh = useCallback(() => {
    const seq = ++latest.current;
    Promise.all([loadActive(), api.taskPage({ limit: HOME_TASK_LIMIT })])
      .then(([active, newest]) => {
        if (seq !== latest.current) return; // a newer refresh superseded this one
        const byId = new Map<string, TaskWithSpend>();
        for (const t of [...newest.items, ...active]) byId.set(t.id, t);
        setTasks([...byId.values()]);
        setError('');
      })
      .catch((e: Error) => { if (seq === latest.current) setError(e.message); });
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEventStream((ev) => { if (ev.kind === 'state') refresh(); });
  return { tasks, error, refresh, setError };
}
