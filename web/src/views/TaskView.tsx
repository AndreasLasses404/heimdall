import { useCallback, useEffect, useId, useState } from 'react';
import { api } from '../api.ts';
import type { TaskDetail, StreamEvent } from '../api.ts';
import { mergeEvents, useEventStream } from '../ws.ts';
import { CostBadge } from '../components/CostBadge.tsx';
import { StreamPane } from '../components/StreamPane.tsx';
import { LatestVerdict, Timeline } from '../components/Timeline.tsx';
import { ConfirmButton } from '../components/ConfirmButton.tsx';
import { NeedsYouPanel, PanelHeading, PrimaryButton, StonePanel } from '../components/ui.tsx';
import { NEEDS_YOU_STATES, RUNNING_AGENT } from '../tasks.ts';
import { Conversation } from '../components/Conversation.tsx';
import { DecisionPanel } from '../components/DecisionPanel.tsx';
import { ConfirmDiscard } from '../components/ConfirmDiscard.tsx';
import { MergeButton } from '../components/MergeButton.tsx';

const RUNNING = ['refining', 'building', 'reviewing'];
const AGENT_NAME = { saga: 'Saga', thor: 'Thor', forseti: 'Forseti' } as const;

/** The state as an outlined badge in its agent or state colour; gold and filled, with 'needs you', when the owner has to act. */
function TaskStateBadge({ state }: { state: string }) {
  const needs = NEEDS_YOU_STATES.has(state);
  return (
    <span className={`state-chip task-state-badge state-${state}${needs ? ' needs-fill' : ''}`}>
      <span>{state}</span>{needs && ' · needs you'}
    </span>
  );
}

/** Stop, with a confirm step that names the agent whose run it ends. */
function StopButton({ state, onStop }: { state: string; onStop: () => void }) {
  const agent = RUNNING_AGENT[state];
  const prompt = agent ? `Stop ${AGENT_NAME[agent]}'s run?` : 'Stop this task?';
  return <ConfirmButton label="Stop" confirmLabel="Confirm stop" prompt={prompt} onConfirm={onStop} />;
}

export function TaskView({ id }: { id: string }) {
  const [task, setTask] = useState<TaskDetail>();
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [reply, setReply] = useState('');
  const [raise, setRaise] = useState('5');
  const [error, setError] = useState('');
  const raiseId = useId();
  const replyId = useId();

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
  const stoppable = RUNNING.includes(task.state) || task.state === 'queued';
  const apiEquivalent = task.auth === 'subscription';
  const lastSaga = task.conversation.findLast((e) => e.role === 'saga');
  const acceptsDefaults = !!task.refined && lastSaga?.role === 'saga' && lastSaga.reply.questions.length > 0;
  const approved = task.state === 'approved';

  return (
    <div className="task-page">
      <div className="task-main">
        {error && <p className="error">{error}</p>}
        <header className="task-head">
          <div className="task-head-main">
            <nav className="breadcrumb" aria-label="Breadcrumb">
              <a href="#/well">Urd's Well</a>
              <span aria-hidden="true">›</span>
              <a className="mono" href={gh} target="_blank" rel="noreferrer">{task.repo}</a>
            </nav>
            <h1 className="task-title">{task.refined?.title ?? task.repo}</h1>
            <div className="task-meta">
              <TaskStateBadge state={task.state} />
              <CostBadge spend={task.spend} estimated={task.spendEstimated} apiEquivalent={apiEquivalent} />
              {task.issueNumber && <a href={`${gh}/issues/${task.issueNumber}`} target="_blank" rel="noreferrer">issue #{task.issueNumber}</a>}
              {task.prNumber && <a href={`${gh}/pull/${task.prNumber}`} target="_blank" rel="noreferrer">PR #{task.prNumber}</a>}
              {task.branch && <a className="mono" href={`${gh}/tree/${task.branch}`} target="_blank" rel="noreferrer">{task.branch}</a>}
            </div>
          </div>
          <div className="task-actions">
            {stoppable && <StopButton state={task.state} onStop={() => act(api.stop(id))} />}
            {approved && <MergeButton taskId={id} onMerged={load} />}
          </div>
        </header>

        {/* UI rework 4b/7: the Yggdrasil lifecycle panel goes here, directly after the header and before the decision
            panel. Nothing is drawn in this spot yet; do not put anything else here. */}

        {task.state === 'awaiting_decision' && (
          <DecisionPanel
            reason={task.decisionReason}
            detail={task.decisionDetail}
            canThor={!!task.refined}
            onDecide={(choice, notes) => act(api.decide(id, choice, notes))}
          />
        )}

        {task.state === 'paused_budget' && (
          <NeedsYouPanel>
            <div className="needs-head">
              <span className="badge needs">needs you</span>
              <PanelHeading>Daily cap reached</PanelHeading>
            </div>
            <p className="muted">Raising today's limit resumes every task the daily cap paused.</p>
            {apiEquivalent && <p className="muted">On your subscription the cap counts ≈ API-equivalent dollars: a usage brake, not a bill.</p>}
            <div className="action-row">
              <label className="inline-label" htmlFor={raiseId}>Raise today's limit by $</label>
              <input id={raiseId} className="needs-field raise-input" type="number" min="1" step="1" value={raise} onChange={(e) => setRaise(e.target.value)} />
              <PrimaryButton disabled={!(Number(raise) > 0)} onClick={() => act(api.raiseDaily(Number(raise)))}>Raise</PrimaryButton>
              <StopButton state={task.state} onStop={() => act(api.stop(id))} />
            </div>
          </NeedsYouPanel>
        )}

        {approved && (
          <section className="approved-note" aria-label="Forseti approves">
            <span className="approved-rune" aria-hidden="true">ᛉ</span>
            <div>
              <div className="approved-title">Forseti approves</div>
              <div className="muted">
                {task.prNumber !== undefined ? `PR #${task.prNumber}` : 'The PR'} is ready. Nothing is merged until you press Merge and confirm.
              </div>
            </div>
          </section>
        )}

        <StonePanel className="saga-panel">
          <PanelHeading rune="ᚨ" runeClassName="tone-saga">Saga conversation</PanelHeading>
          <Conversation entries={task.conversation} awaitingOwner={task.state === 'refinement_review'} />
          {task.state === 'refinement_review' && (
            <div className="reply-box">
              <label className="field-label" htmlFor={replyId}>Your reply to Saga</label>
              <textarea id={replyId} rows={3} value={reply}
                placeholder="What should Saga change, or your answers to its questions" onChange={(e) => setReply(e.target.value)} />
              <div className="action-row">
                <button className="btn-saga" disabled={!reply.trim()} onClick={() => {
                  const text = reply.trim();
                  setReply('');
                  act(api.message(id, text));
                }}>Ask Saga to revise</button>
                <button className="btn-thor-solid" disabled={!task.refined}
                  title={!task.refined ? 'Saga has proposed no refined task: ask it to revise, or discard'
                    : acceptsDefaults ? "Saga's proposed answers to her open questions become the choices Thor builds with. Reply to Saga instead to change any of them."
                    : undefined}
                  onClick={() => act(api.handoff(id))}>{acceptsDefaults ? "Hand to Thor (accept Saga's defaults)" : 'Hand to Thor'}</button>
                <ConfirmDiscard className="btn-discard push-right" onDiscard={() => act(api.decide(id, 'discard'))} />
              </div>
            </div>
          )}
        </StonePanel>

        <section className="live-stream" aria-label="Live stream">
          <div className="live-head">
            <span className="live-rune" aria-hidden="true">ᛊ</span>
            <h2>Live stream</h2>
          </div>
          <StreamPane events={events} apiEquivalent={apiEquivalent} />
        </section>
      </div>

      <aside className="task-aside" aria-label="Timeline">
        <Timeline transitions={task.transitions} />
        {task.lastVerdict && (
          <LatestVerdict verdict={task.lastVerdict} fixRound={task.fixRound} prNumber={task.prNumber}
            prUrl={task.prNumber ? `${gh}/pull/${task.prNumber}` : undefined} />
        )}
      </aside>
    </div>
  );
}
