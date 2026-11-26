import type { ConversationEntry } from '../../../src/tasks/types.ts';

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
            <details>
              <summary>Refined task: {e.reply.refinedTask.title}</summary>
              <p>{e.reply.refinedTask.goal}</p>
              <p className="muted">{e.reply.refinedTask.context}</p>
              <strong>Acceptance criteria</strong>
              <ul>{e.reply.refinedTask.acceptanceCriteria.map((c, j) => <li key={j}>{c}</li>)}</ul>
              {e.reply.refinedTask.outOfScope.length > 0 && (
                <><strong>Out of scope</strong><ul>{e.reply.refinedTask.outOfScope.map((c, j) => <li key={j}>{c}</li>)}</ul></>
              )}
              {e.reply.refinedTask.notesForThor && <p><strong>Notes for Thor:</strong> {e.reply.refinedTask.notesForThor}</p>}
            </details>
          </div>
        ),
      )}
    </div>
  );
}
