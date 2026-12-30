import type { AgentReport, ConversationEntry, RefinedTask, MimirReply } from '../../../src/tasks/types.ts';
import { mimirSummary } from '../../../src/tasks/mimirSummary.ts';
import { AGENT_DISPLAY_NAMES, RECOMMENDATION_LABELS } from '../../../src/tasks/agentReport.ts';
import { relativeTime } from '../tasks.ts';
import { SeverityBadge } from './ui.tsx';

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
        {task.notesForEitri && <><dt>Notes for Eitri</dt><dd>{task.notesForEitri}</dd></>}
      </dl>
    </details>
  );
}

function MimirMessage({ reply, ts, last, answered, awaitingOwner }: {
  reply: MimirReply; ts: string; last: boolean; answered: boolean; awaitingOwner: boolean;
}) {
  const summary = mimirSummary(reply);
  const findings = reply.findings.trim();
  const questions = reply.questions;
  const open = awaitingOwner && last;
  const needsAnswer = open && questions.length > 0;
  const ready = open && questions.length === 0 && !!reply.refinedTask;
  return (
    <div className="bubble-row mimir">
      <div className="msg-meta">{meta('Mímir', ts)}</div>
      <div className="msg mimir" data-testid="mimir-msg">
        {needsAnswer && (
          <div className="mimir-callout" data-testid="mimir-questions">
            <strong>{reply.refinedTask ? "Open questions: answer them, or Hand to Eitri to accept Mímir's defaults" : 'Needs your answer'}</strong>
            <ol>{questions.map((q, j) => <li key={j}>{q}</li>)}</ol>
          </div>
        )}
        {ready && (
          <div className="mimir-ready" data-testid="mimir-ready">
            <strong>Ready to hand to Eitri</strong>
          </div>
        )}
        <p className="mimir-summary">{summary}</p>
        {findings !== summary && (
          <details className="mimir-findings">
            <summary>Full findings</summary>
            <pre>{reply.findings}</pre>
          </details>
        )}
        {questions.length > 0 && !needsAnswer && (
          <div className="mimir-questions-done">
            <strong>{answered ? 'Questions (answered)' : 'Questions'}</strong>
            <ol>{questions.map((q, j) => <li key={j}>{q}</li>)}</ol>
          </div>
        )}
        {reply.refinedTask ? <RefinedTaskDetails task={reply.refinedTask} /> : <p className="muted">No refined task in this reply.</p>}
      </div>
    </div>
  );
}

/** An agent's (or Heimdall's) report on why a task waits for the owner: what happened, what was tried, what blocks it. */
function ReportMessage({ report, ts }: { report: AgentReport; ts: string }) {
  const findings = report.openFindings ?? [];
  return (
    <div className="bubble-row report">
      <div className="msg-meta">{meta(AGENT_DISPLAY_NAMES[report.from], ts)}</div>
      <div className="msg report" data-testid="report-msg">
        <p className="mimir-summary">{report.happened}</p>
        <p className="report-recommends" data-testid="report-recommendation">
          Recommends: {RECOMMENDATION_LABELS[report.recommendation]}
          {report.recommendationReason && <span className="muted"> - {report.recommendationReason}</span>}
        </p>
        <details className="refined-details report-details">
          <summary>Details</summary>
          <dl>
            {report.tried.length > 0 && <><dt>What was tried</dt><dd><ul>{report.tried.map((t, j) => <li key={j}>{t}</li>)}</ul></dd></>}
            <dt>What blocks it</dt><dd><pre>{report.blocking}</pre></dd>
            {findings.length > 0 && (
              <>
                <dt>Open findings</dt>
                <dd>
                  <ul className="report-findings">
                    {findings.map((f, j) => (
                      <li key={j}>
                        <SeverityBadge severity={f.severity} />
                        {f.file && <code>{f.file}{f.line ? `:${f.line}` : ''}</code>}
                        <span>{f.explanation}</span>
                      </li>
                    ))}
                  </ul>
                </dd>
              </>
            )}
            {report.fixable !== undefined && <><dt>Fixable</dt><dd>{report.fixable ? 'Yes: Eitri can still fix these findings' : 'No: another fix round is unlikely to succeed'}</dd></>}          </dl>
        </details>
      </div>
    </div>
  );
}

export function Conversation({ entries, awaitingOwner }: { entries: ConversationEntry[]; awaitingOwner: boolean }) {
  // Only Mímir's newest reply can be open: reports sitting after it do not move that.
  const lastMimir = entries.findLastIndex((x) => x.role === 'mimir');
  return (
    <div className="conversation">
      {/* Newest first: last/answered use the time-order index, only the rendering is reversed. */}
      {entries.map((e, i) => ({ e, i })).reverse().map(({ e, i }) =>
        e.role === 'owner' ? (
          <div key={i} className="bubble-row owner">
            <div className="msg-meta">{meta('You', e.ts)}</div>
            <div className="msg owner" data-testid="owner-msg"><pre>{e.text}</pre></div>
          </div>
        ) : e.role === 'report' ? (
          <ReportMessage key={i} report={e.report} ts={e.ts} />
        ) : (
          <MimirMessage
            key={i}
            reply={e.reply}
            ts={e.ts}
            last={i === lastMimir}
            answered={entries.slice(i + 1).some((x) => x.role === 'owner')}
            awaitingOwner={awaitingOwner}
          />
        ),
      )}
    </div>
  );
}
