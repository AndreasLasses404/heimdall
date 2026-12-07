import type { ConversationEntry, RefinedTask, SagaReply } from '../../../src/tasks/types.ts';
import { sagaSummary } from '../../../src/tasks/sagaSummary.ts';
import { relativeTime } from '../tasks.ts';

/** 'You · 5 min ago'. The time part is left out when the timestamp does not parse. */
const meta = (who: string, ts: string): string => [who, relativeTime(ts)].filter(Boolean).join(' · ');

function RefinedTaskDetails({ task }: { task: RefinedTask }) {
  return (
    <details className="refined-details">
      <summary>Refined task: {task.title}</summary>
      <dl>
        <dt>Goal</dt><dd>{task.goal}</dd>
        <dt>Context</dt><dd>{task.context}</dd>
        <dt>Acceptance criteria</dt>
        <dd><ul>{task.acceptanceCriteria.map((c, j) => <li key={j}>{c}</li>)}</ul></dd>
        {task.outOfScope.length > 0 && (
          <><dt>Out of scope</dt><dd><ul>{task.outOfScope.map((c, j) => <li key={j}>{c}</li>)}</ul></dd></>
        )}
        {task.notesForThor && <><dt>Notes for Eitri</dt><dd>{task.notesForThor}</dd></>}
      </dl>
    </details>
  );
}

function SagaMessage({ reply, ts, last, answered, awaitingOwner }: {
  reply: SagaReply; ts: string; last: boolean; answered: boolean; awaitingOwner: boolean;
}) {
  const summary = sagaSummary(reply);
  const findings = reply.findings.trim();
  const questions = reply.questions;
  const open = awaitingOwner && last;
  const needsAnswer = open && questions.length > 0;
  const ready = open && questions.length === 0 && !!reply.refinedTask;
  return (
    <div className="bubble-row saga">
      <div className="msg-meta">{meta('Mímir', ts)}</div>
      <div className="msg saga" data-testid="saga-msg">
        {needsAnswer && (
          <div className="saga-callout" data-testid="saga-questions">
            <strong>{reply.refinedTask ? "Open questions: answer them, or Hand to Eitri to accept Mímir's defaults" : 'Needs your answer'}</strong>
            <ol>{questions.map((q, j) => <li key={j}>{q}</li>)}</ol>
          </div>
        )}
        {ready && (
          <div className="saga-ready" data-testid="saga-ready">
            <strong>Ready to hand to Eitri</strong>
          </div>
        )}
        <p className="saga-summary">{summary}</p>
        {findings !== summary && (
          <details className="saga-findings">
            <summary>Full findings</summary>
            <pre>{reply.findings}</pre>
          </details>
        )}
        {questions.length > 0 && !needsAnswer && (
          <div className="saga-questions-done">
            <strong>{answered ? 'Questions (answered)' : 'Questions'}</strong>
            <ol>{questions.map((q, j) => <li key={j}>{q}</li>)}</ol>
          </div>
        )}
        {reply.refinedTask ? <RefinedTaskDetails task={reply.refinedTask} /> : <p className="muted">No refined task in this reply.</p>}
      </div>
    </div>
  );
}

export function Conversation({ entries, awaitingOwner }: { entries: ConversationEntry[]; awaitingOwner: boolean }) {
  return (
    <div className="conversation">
      {/* Newest first: last/answered use the time-order index, only the rendering is reversed. */}
      {entries.map((e, i) => ({ e, i })).reverse().map(({ e, i }) =>
        e.role === 'owner' ? (
          <div key={i} className="bubble-row owner">
            <div className="msg-meta">{meta('You', e.ts)}</div>
            <div className="msg owner" data-testid="owner-msg"><pre>{e.text}</pre></div>
          </div>
        ) : (
          <SagaMessage
            key={i}
            reply={e.reply}
            ts={e.ts}
            last={i === entries.length - 1}
            answered={entries.slice(i + 1).some((x) => x.role === 'owner')}
            awaitingOwner={awaitingOwner}
          />
        ),
      )}
    </div>
  );
}
