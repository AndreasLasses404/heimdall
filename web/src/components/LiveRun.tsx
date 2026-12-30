import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { StreamEvent, TaskWithSpend } from '../api.ts';
import { mergeEvents, useEventStream } from '../ws.ts';
import { StreamPane } from './StreamPane.tsx';
import { taskLabel } from '../tasks.ts';
import { MAX_FIX_ROUNDS } from '../../../src/tasks/types.ts';
import { API_EQUIVALENT_HINT, money } from './CostBadge.tsx';
import { RepoTag } from './ui.tsx';

/** A task being worked on by one agent: link, state, and that agent's live output. */
export function LiveRun({ task, agent, apiEquivalent = false }: { task: TaskWithSpend; agent: 'eitri' | 'forseti'; apiEquivalent?: boolean }) {
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [failed, setFailed] = useState(false);
  const id = task.id;
  useEffect(() => {
    api.stream(id)
      .then((e) => { setEvents((cur) => mergeEvents(cur, e.filter((x) => x.agent === agent))); setFailed(false); })
      .catch(() => setFailed(true));
  }, [id, agent]);
  useEventStream((ev) => {
    if (ev.taskId === id && ev.agent === agent) setEvents((cur) => mergeEvents(cur, [ev]));
  });
  return (
    <article className={`forge-run forge-run-${agent}`}>
      <header className="forge-run-head">
        <a className="forge-run-title" href={`#/task/${id}`}>{taskLabel(task)}</a>
        <RepoTag>{task.repo}</RepoTag>
        <span className="forge-run-state">{task.state}{task.fixRound > 0 ? ` · fix ${task.fixRound}/${MAX_FIX_ROUNDS}` : ''}</span>
        <span className="forge-run-cost" title={apiEquivalent ? API_EQUIVALENT_HINT : undefined}>{money(task.spend, apiEquivalent)}</span>
      </header>
      {failed && <p className="muted forge-run-note">Output unavailable</p>}
      <StreamPane events={events} apiEquivalent={apiEquivalent} />
    </article>
  );
}
