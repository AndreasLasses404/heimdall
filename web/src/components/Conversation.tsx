import type { ConversationEntry, RefinedTask, SagaReply } from '../../../src/tasks/types.ts';
import { sagaSummary } from '../../../src/tasks/sagaSummary.ts';

function RefinedTaskDetails({ task }: { task: RefinedTask }) {
  return (
    <details>
      <summary>Refined task: {task.title}</summary>
      <p>{task.goal}</p>
      <p className="muted">{task.context}</p>
      <strong>Acceptance criteria</strong>
      <ul>{task.acceptanceCriteria.map((c, j) => <li key={j}>{c}</li>)}</ul>
      {task.outOfScope.length > 0 && (
        <><strong>Out of scope</strong><ul>{task.outOfScope.map((c, j) => <li key={j}>{c}</li>)}</ul></>
      )}
      {task.notesForThor && <p><strong>Notes for Thor:</strong> {task.notesForThor}</p>}
    </details>
  );
}

function SagaMessage({ reply, last, answered, awaitingOwner }: {
  reply: SagaReply; last: boolean; answered: boolean; awaitingOwner: boolean;
}) {
  const summary = sagaSummary(reply);
  const findings = reply.findings.trim();
  const questions = reply.questions;
  const open = awaitingOwner && last;
  const needsAnswer = open && questions.length > 0;
  const ready = open && questions.length === 0 && !!reply.refinedTask;
  return (
    <div className="msg saga" data-testid="saga-msg">
      <strong>Saga</strong>
      {needsAnswer && (
        <div className="saga-callout" data-testid="saga-questions">
          <strong>{reply.refinedTask ? "Open questions: answer them, or Hand to Thor to accept Saga's defaults" : 'Needs your answer'}</strong>
          <ol>{questions.map((q, j) => <li key={j}>{q}</li>)}</ol>
        </div>
      )}
      {ready && (
        <div className="saga-ready" data-testid="saga-ready">
          <strong>Ready to hand to Thor</strong>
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
        <>
          <strong>{answered ? 'Questions (answered)' : 'Questions'}</strong>
          <ol>{questions.map((q, j) => <li key={j}>{q}</li>)}</ol>
        </>
      )}
      {reply.refinedTask ? <RefinedTaskDetails task={reply.refinedTask} /> : <p className="muted">No refined task in this reply.</p>}
    </div>
  );
}

export function Conversation({ entries, awaitingOwner }: { entries: ConversationEntry[]; awaitingOwner: boolean }) {
  return (
    <div className="conversation">
      {entries.map((e, i) =>
        e.role === 'owner' ? (
          <div key={i} className="msg owner" data-testid="owner-msg"><pre>{e.text}</pre></div>
        ) : (
          <SagaMessage
            key={i}
            reply={e.reply}
            last={i === entries.length - 1}
            answered={entries.slice(i + 1).some((x) => x.role === 'owner')}
            awaitingOwner={awaitingOwner}
          />
        ),
      )}
    </div>
  );
}
