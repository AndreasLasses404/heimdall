import { useId, useState } from 'react';
import type { Verdict } from '../../../src/tasks/types.ts';
import { decisionSentence } from '../needsYou.ts';
import { ConfirmDiscard } from './ConfirmDiscard.tsx';
import { NeedsYouPanel, PanelHeading, SeverityBadge } from './ui.tsx';

export type Choice = 'saga' | 'thor' | 'discard';

const heading = (reason: string): string => decisionSentence(reason) ?? reason;

export function DecisionPanel({ onDecide, reason, detail, canThor = true, verdict }: {
  onDecide: (choice: Choice, notes?: string, findings?: number[]) => void;
  reason?: string;
  detail?: string;
  canThor?: boolean;   // false when the task has no refined task for Eitri to build
  verdict?: Verdict;   // Forseti's verdict when he escalated: the owner picks which findings go to Eitri
}) {
  const [notes, setNotes] = useState('');
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());
  const toggle = (i: number) => setUnticked((prev) => {
    const next = new Set(prev);
    if (!next.delete(i)) next.add(i);
    return next;
  });
  const sendToThor = () => {
    if (!verdict) return onDecide('thor', notes);
    onDecide('thor', notes, verdict.findings.map((_, i) => i).filter((i) => !unticked.has(i)));
  };
  const notesId = useId();
  return (
    <NeedsYouPanel>
      <div className="needs-head">
        <span className="badge needs">needs you</span>
        <PanelHeading>Your decision</PanelHeading>
      </div>
      {reason && <p className="decision-reason" data-testid="decision-reason"><strong>{heading(reason)}</strong>{detail ? ` - ${detail}` : ''}</p>}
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
        <button className="btn-saga" onClick={() => onDecide('saga', notes)}><span className="btn-rune" aria-hidden="true">ᚨ</span>Back to Mímir</button>
        <button className="btn-thor" disabled={!canThor} title={canThor ? undefined : 'No refined task yet: send it to Mímir first'} onClick={sendToThor}>
          <span className="btn-rune" aria-hidden="true">ᚲ</span>Send to Eitri
        </button>
        <ConfirmDiscard className="btn-discard push-right" onDiscard={() => onDecide('discard')} />
      </div>
    </NeedsYouPanel>
  );
}
