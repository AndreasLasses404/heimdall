import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { StreamEvent, TaskWithSpend } from '../api.ts';
import { mergeEvents, useEventStream } from '../ws.ts';
import { StreamPane } from './StreamPane.tsx';
import { taskLabel } from '../tasks.ts';

/** A task being worked on by one agent: link, state, and that agent's live output. */
export function LiveRun({ task, agent }: { task: TaskWithSpend; agent: 'thor' | 'forseti' }) {
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const id = task.id;
  useEffect(() => {
    api.stream(id)
      .then((e) => setEvents((cur) => mergeEvents(cur, e.filter((x) => x.agent === agent))))
      .catch(() => { /* the pane just stays empty; the page-level error line reports task loading */ });
  }, [id, agent]);
  useEventStream((ev) => {
    if (ev.taskId === id && ev.agent === agent) setEvents((cur) => mergeEvents(cur, [ev]));
  });
  return (
    <div className="item">
      <a href={`#/task/${id}`}>{taskLabel(task)}</a> <span className="badge">{task.state}</span>
      <StreamPane events={events} />
    </div>
  );
}
