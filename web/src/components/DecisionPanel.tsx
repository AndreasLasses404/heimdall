import { useId, useState } from 'react';
import type { AgentReport, Verdict } from '../../../src/tasks/types.ts';
import { AGENT_DISPLAY_NAMES, RECOMMENDATION_LABELS } from '../../../src/tasks/agentReport.ts';
import { decisionSentence } from '../needsYou.ts';
import { ConfirmDiscard } from './ConfirmDiscard.tsx';
import { NeedsYouPanel, PanelHeading, SeverityBadge } from './ui.tsx';

export type Choice = 'mimir' | 'eitri' | 'discard';

const heading = (reason: string): string => decisionSentence(reason) ?? reason;

export function DecisionPanel({ onDecide, reason, detail, canEitri = true, verdict, report }: {
  onDecide: (choice: Choice, notes?: string, findings?: number[]) => void;
  reason?: string;
  detail?: string;
  canEitri?: boolean;   // false when the task has no refined task for Eitri to build
  verdict?: Verdict;   // Forseti's verdict when he escalated: the owner picks which findings go to Eitri
  report?: AgentReport; // the agent's report on why the task waits; absent on tasks that waited before reports existed
}) {
  const [notes, setNotes] = useState('');
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());
  const toggle = (i: number) => setUnticked((prev) => {
    const next = new Set(prev);
    if (!next.delete(i)) next.add(i);
    return next;
  });
  const sendToEitri = () => {
    if (!verdict) return onDecide('eitri', notes);
    onDecide('eitri', notes, verdict.findings.map((_, i) => i).filter((i) => !unticked.has(i)));
  };
  const notesId = useId();
  // The recommended button is only marked: nothing is preselected and nothing happens until the owner clicks.
  const recommended = (choice: Choice) => report?.recommendation === choice;
  const tag = (choice: Choice) => recommended(choice) && <span className="recommended-tag" aria-hidden="true">Recommended</span>;
  const describe = (choice: Choice) => (recommended(choice) ? { 'aria-description': 'Recommended' } : {});
  return (
    <NeedsYouPanel>
      <div className="needs-head">
        <span className="badge needs">needs you</span>
        <PanelHeading>Your decision</PanelHeading>
      </div>
      {reason && <p className="decision-reason" data-testid="decision-reason"><strong>{heading(reason)}</strong>{detail && !report ? ` - ${detail}` : ''}</p>}
      {report && (
        <div className="decision-report" data-testid="decision-report">
          <p><strong>{AGENT_DISPLAY_NAMES[report.from]} reports:</strong> {report.happened}</p>
          <p className="decision-reason"><strong>Blocking:</strong> {report.blocking}</p>
          <p className="report-recommends">
            Recommends: {RECOMMENDATION_LABELS[report.recommendation]}
            {report.recommendationReason && <span className="muted"> - {report.recommendationReason}</span>}
          </p>
        </div>
      )}
      {verdict && (
        <div className="decision-findings">
          <p className="verdict-summary">{verdict.summary}</p>
          {verdict.findings.length > 0 && <p className="muted">Tick the findings to send to Eitri.</p>}
          {verdict.findings.map((f, i) => (
            <label key={i} className={`finding finding-${f.severity}`}>
              <span className="finding-head">
                <input type="checkbox" checked={!unticked.has(i)} onChange={() => toggle(i)} />
                <SeverityBadge severity={f.severity} />
                {f.file && <code>{f.file}{f.line ? `:${f.line}` : ''}</code>}
              </span>
              <span className="finding-text">{f.explanation}</span>
            </label>
          ))}
        </div>
      )}
      <label className="field-label" htmlFor={notesId}>Notes for the next run (optional)</label>
      <textarea id={notesId} className="needs-field" value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Optional guidance for the next run" />
      <div className="action-row">
        <button className="btn-mimir" onClick={() => onDecide('mimir', notes)} {...describe('mimir')}>
          <span className="btn-rune" aria-hidden="true">ᚨ</span>Back to Mímir{tag('mimir')}
        </button>
        <button className="btn-eitri" disabled={!canEitri} title={canEitri ? undefined : 'No refined task yet: send it to Mímir first'} onClick={sendToEitri} {...describe('eitri')}>
          <span className="btn-rune" aria-hidden="true">ᚲ</span>Send to Eitri{tag('eitri')}
        </button>
        <ConfirmDiscard className="btn-discard push-right" onDiscard={() => onDecide('discard')} recommended={report?.recommendation === 'discard'} />
      </div>
    </NeedsYouPanel>
  );
}
