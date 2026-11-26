import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { TaskDetail, StreamEvent } from '../api.ts';
import { mergeEvents, useEventStream } from '../ws.ts';
import { CostBadge } from '../components/CostBadge.tsx';
import { StreamPane } from '../components/StreamPane.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { DecisionPanel } from '../components/DecisionPanel.tsx';

const RUNNING = ['refining', 'building', 'reviewing'];

function sagaText(events: StreamEvent[]): string {
  const saga = events.filter((e) => e.agent === 'saga');
  const last = saga.at(-1)?.runId;
  return saga.filter((e) => e.runId === last && (e.kind === 'text' || e.kind === 'text_delta'))
    .map((e) => String((e.payload as { text?: string } | null)?.text ?? '')).join('');
}

export function TaskView({ id }: { id: string }) {
  const [task, setTask] = useState<TaskDetail>();
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [reply, setReply] = useState('');
  const [sent, setSent] = useState<string[]>([]);
  const [raise, setRaise] = useState('5');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api.task(id).then((t) => { setTask(t); setError(''); }).catch((e: Error) => setError(e.message));
  }, [id]);
  useEffect(() => {
    load();
    api.stream(id).then((e) => setEvents((cur) => mergeEvents(cur, e))).catch((e: Error) => setError(e.message));
  }, [id, load]);
  useEventStream((ev) => {
    if (ev.taskId !== id) return;
    setEvents((cur) => mergeEvents(cur, [ev]));
    if (ev.kind === 'state' || ev.kind === 'result') load();
  });

  const act = (p: Promise<unknown>) => p.then(load).catch((e: Error) => setError(e.message));

  if (!task) return <p>{error || 'Loading...'}</p>;
  const gh = `https://github.com/${task.repo}`;
  const ownerMsgs = task.transitions.filter((t) => t.event === 'owner_message').length;
  const saga = sagaText(events);
  const r = task.refined;
  const stopped = RUNNING.includes(task.state);

  return (
    <div>
      {error && <p className="error">{error}</p>}
      <section className="panel">
        <h2>{r?.title ?? task.repo}</h2>
        <p>
          <a href={gh} target="_blank" rel="noreferrer">{task.repo}</a>{' '}
          <span className="badge">{task.state}</span> <CostBadge spend={task.spend} />{' '}
          {task.issueNumber && <a href={`${gh}/issues/${task.issueNumber}`} target="_blank" rel="noreferrer">issue #{task.issueNumber}</a>}{' '}
          {task.prNumber && <a href={`${gh}/pull/${task.prNumber}`} target="_blank" rel="noreferrer">PR #{task.prNumber}</a>}{' '}
          {task.branch && <a href={`${gh}/tree/${task.branch}`} target="_blank" rel="noreferrer">{task.branch}</a>}
        </p>
        {stopped && <button className="danger" onClick={() => act(api.stop(id))}>Stop</button>}
      </section>

      <section className="panel">
        <h3>Saga</h3>
        {ownerMsgs > 0 && <p className="muted">{ownerMsgs} owner message(s) sent so far.</p>}
        {sent.map((m, i) => <div key={i} className="msg owner">You: {m}</div>)}
        {saga && <div className="msg saga"><pre>{saga}</pre></div>}
        {r && (
          <div className="refined">
            <h4>Refined task: {r.title}</h4>
            <p>{r.goal}</p>
            <p className="muted">{r.context}</p>
            <strong>Acceptance criteria</strong>
            <ul>{r.acceptanceCriteria.map((c, i) => <li key={i}>{c}</li>)}</ul>
            {r.outOfScope.length > 0 && <><strong>Out of scope</strong><ul>{r.outOfScope.map((c, i) => <li key={i}>{c}</li>)}</ul></>}
            {r.notesForThor && <p><strong>Notes for Thor:</strong> {r.notesForThor}</p>}
          </div>
        )}
        {task.state === 'refinement_review' && (
          <div>
            <textarea rows={3} value={reply} placeholder="Reply to Saga" onChange={(e) => setReply(e.target.value)} />
            <div className="row">
              <button disabled={!reply.trim()} onClick={() => {
                const text = reply.trim();
                setSent((s) => [...s, text]); setReply('');
                act(api.message(id, text));
              }}>Reply</button>
              <button className="primary" onClick={() => act(api.handoff(id))}>Hand to Thor</button>
            </div>
          </div>
        )}
      </section>

      {task.state === 'awaiting_decision' && (
        <DecisionPanel
          reason={task.decisionReason}
          detail={task.decisionDetail}
          onDecide={(choice, notes) => act(api.decide(id, choice, notes))}
        />
      )}

      {task.state === 'paused_budget' && (
        <section className="panel needs-you">
          <h3>Budget paused</h3>
          <label>Raise by $ <input type="number" min="1" step="1" value={raise} onChange={(e) => setRaise(e.target.value)} /></label>
          <div className="row">
            <button className="primary" disabled={!(Number(raise) > 0)} onClick={() => act(api.raiseBudget(id, Number(raise)))}>Raise</button>
            <button className="danger" onClick={() => act(api.stop(id))}>Stop</button>
          </div>
        </section>
      )}

      <section className="panel">
        <h3>Live</h3>
        <StreamPane events={events} />
      </section>
      <Timeline transitions={task.transitions} verdict={task.lastVerdict} />
    </div>
  );
}
