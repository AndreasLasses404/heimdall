import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { AuthMode, TaskDetail, StreamEvent } from '../api.ts';
import { mergeEvents, useEventStream } from '../ws.ts';
import { CostBadge } from '../components/CostBadge.tsx';
import { StreamPane } from '../components/StreamPane.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { Conversation } from '../components/Conversation.tsx';
import { DecisionPanel } from '../components/DecisionPanel.tsx';
import { ConfirmDiscard } from '../components/ConfirmDiscard.tsx';
import { MergeButton } from '../components/MergeButton.tsx';

const RUNNING = ['refining', 'building', 'reviewing'];

export function TaskView({ id }: { id: string }) {
  const [task, setTask] = useState<TaskDetail>();
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [reply, setReply] = useState('');
  const [raise, setRaise] = useState('5');
  const [error, setError] = useState('');
  const [auth, setAuth] = useState<AuthMode>();

  const load = useCallback(() => {
    api.task(id).then((t) => { setTask(t); setError(''); }).catch((e: Error) => setError(e.message));
  }, [id]);
  useEffect(() => {
    api.spend().then((s) => setAuth(s.auth)).catch((e: Error) => setError(e.message));
  }, []);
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
  const stoppable = RUNNING.includes(task.state) || task.state === 'queued';
  const apiEquivalent = auth === 'subscription';
  const lastSaga = task.conversation.findLast((e) => e.role === 'saga');
  const acceptsDefaults = !!task.refined && lastSaga?.role === 'saga' && lastSaga.reply.questions.length > 0;

  return (
    <div>
      {error && <p className="error">{error}</p>}
      <section className="panel">
        <h2>{task.refined?.title ?? task.repo}</h2>
        <p>
          <a href={gh} target="_blank" rel="noreferrer">{task.repo}</a>{' '}
          <span className="badge">{task.state}</span> <CostBadge spend={task.spend} estimated={task.spendEstimated} apiEquivalent={apiEquivalent} />{' '}
          {task.issueNumber && <a href={`${gh}/issues/${task.issueNumber}`} target="_blank" rel="noreferrer">issue #{task.issueNumber}</a>}{' '}
          {task.prNumber && <a href={`${gh}/pull/${task.prNumber}`} target="_blank" rel="noreferrer">PR #{task.prNumber}</a>}{' '}
          {task.branch && <a href={`${gh}/tree/${task.branch}`} target="_blank" rel="noreferrer">{task.branch}</a>}
        </p>
        {stoppable && <button className="danger" onClick={() => act(api.stop(id))}>Stop</button>}
        {task.state === 'approved' && <MergeButton taskId={id} onMerged={load} />}
      </section>

      <section className="panel">
        <h3>Saga</h3>
        <Conversation entries={task.conversation} awaitingOwner={task.state === 'refinement_review'} />
        {task.state === 'refinement_review' && (
          <div>
            <textarea rows={3} value={reply} aria-label="Feedback for Saga"
              placeholder="What should Saga change, or your answers to its questions" onChange={(e) => setReply(e.target.value)} />
            <div className="row">
              <button disabled={!reply.trim()} onClick={() => {
                const text = reply.trim();
                setReply('');
                act(api.message(id, text));
              }}>Ask Saga to revise</button>
              <button className="primary" disabled={!task.refined}
                title={!task.refined ? 'Saga has proposed no refined task: ask it to revise, or discard'
                  : acceptsDefaults ? "Saga's proposed answers to her open questions become the choices Thor builds with. Reply to Saga instead to change any of them."
                  : undefined}
                onClick={() => act(api.handoff(id))}>{acceptsDefaults ? "Hand to Thor (accept Saga's defaults)" : 'Hand to Thor'}</button>
              <ConfirmDiscard onDiscard={() => act(api.decide(id, 'discard'))} />
            </div>
          </div>
        )}
      </section>

      {task.state === 'awaiting_decision' && (
        <DecisionPanel
          reason={task.decisionReason}
          detail={task.decisionDetail}
          canThor={!!task.refined}
          onDecide={(choice, notes) => act(api.decide(id, choice, notes))}
        />
      )}

      {task.state === 'paused_budget' && (
        <section className="panel needs-you">
          <h3>Budget paused</h3>
          {apiEquivalent && <p className="muted">On your subscription the caps count ≈ API-equivalent dollars: a usage brake, not a bill.</p>}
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
