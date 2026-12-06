import { useState } from 'react';
import { decisionSentence } from '../needsYou.ts';
import { ConfirmDiscard } from './ConfirmDiscard.tsx';

export type Choice = 'saga' | 'thor' | 'discard';

const heading = (reason: string): string => decisionSentence(reason) ?? reason;

export function DecisionPanel({ onDecide, reason, detail, canThor = true }: {
  onDecide: (choice: Choice, notes?: string) => void;
  reason?: string;
  detail?: string;
  canThor?: boolean;   // false when the task has no refined task for Thor to build
}) {
  const [notes, setNotes] = useState('');
  return (
    <section className="panel needs-you">
      <h3>Your decision</h3>
      {reason && <p data-testid="decision-reason"><strong>{heading(reason)}</strong>{detail ? ` - ${detail}` : ''}</p>}
      <label>
        Notes
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Optional guidance for the next run" />
      </label>
      <div className="row">
        <button onClick={() => onDecide('saga', notes)}>Saga</button>
        <button disabled={!canThor} title={canThor ? undefined : 'No refined task yet: send it to Saga first'} onClick={() => onDecide('thor', notes)}>Thor</button>
        <ConfirmDiscard onDiscard={() => onDecide('discard')} />
      </div>
    </section>
  );
}
