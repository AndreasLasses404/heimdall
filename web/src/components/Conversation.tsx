import type { ConversationEntry, RefinedTask } from '../../../src/tasks/types.ts';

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

export function Conversation({ entries }: { entries: ConversationEntry[] }) {
  return (
    <div className="conversation">
      {entries.map((e, i) =>
        e.role === 'owner' ? (
          <div key={i} className="msg owner" data-testid="owner-msg"><pre>{e.text}</pre></div>
        ) : (
          <div key={i} className="msg saga" data-testid="saga-msg">
            <strong>Saga</strong>
            <p>{e.reply.findings}</p>
            {e.reply.questions.length > 0 && (
              <>
                <strong>Questions</strong>
                <ul>{e.reply.questions.map((q, j) => <li key={j}>{q}</li>)}</ul>
              </>
            )}
            {e.reply.refinedTask ? <RefinedTaskDetails task={e.reply.refinedTask} /> : <p className="muted">No refined task in this reply.</p>}
          </div>
        ),
      )}
    </div>
  );
}
