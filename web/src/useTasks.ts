import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import type { TaskWithSpend } from './api.ts';
import { useEventStream } from './ws.ts';

/** All tasks, reloaded whenever any task changes state. */
export function useTasks(): { tasks: TaskWithSpend[]; error: string; refresh: () => void; setError: (e: string) => void } {
  const [tasks, setTasks] = useState<TaskWithSpend[]>([]);
  const [error, setError] = useState('');
  const refresh = useCallback(() => {
    api.tasks().then((t) => { setTasks(t); setError(''); }).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEventStream((ev) => { if (ev.kind === 'state') refresh(); });
  return { tasks, error, refresh, setError };
}
