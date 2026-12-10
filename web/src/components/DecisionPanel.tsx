import { useId, useState } from 'react';
import { decisionSentence } from '../needsYou.ts';
import { ConfirmDiscard } from './ConfirmDiscard.tsx';
import { NeedsYouPanel, PanelHeading } from './ui.tsx';

export type Choice = 'saga' | 'thor' | 'discard';

const heading = (reason: string): string => decisionSentence(reason) ?? reason;

export function DecisionPanel({ onDecide, reason, detail, canThor = true }: {
  onDecide: (choice: Choice, notes?: string) => void;
  reason?: string;
  detail?: string;
  canThor?: boolean;   // false when the task has no refined task for Eitri to build
}) {
  const [notes, setNotes] = useState('');
  const notesId = useId();
  return (
    <NeedsYouPanel>
      <div className="needs-head">
        <span className="badge needs">needs you</span>
        <PanelHeading>Your decision</PanelHeading>
      </div>
      {reason && <p className="decision-reason" data-testid="decision-reason"><strong>{heading(reason)}</strong>{detail ? ` - ${detail}` : ''}</p>}
      <label className="field-label" htmlFor={notesId}>Notes for the next run (optional)</label>
      <textarea id={notesId} className="needs-field" value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Optional guidance for the next run" />
      <div className="action-row">
        <button className="btn-saga" onClick={() => onDecide('saga', notes)}><span className="btn-rune" aria-hidden="true">ᚨ</span>Back to Mímir</button>
        <button className="btn-thor" disabled={!canThor} title={canThor ? undefined : 'No refined task yet: send it to Mímir first'} onClick={() => onDecide('thor', notes)}>
          <span className="btn-rune" aria-hidden="true">ᚲ</span>Send to Eitri
        </button>
        <ConfirmDiscard className="btn-discard push-right" onDiscard={() => onDecide('discard')} />
      </div>
    </NeedsYouPanel>
  );
}
