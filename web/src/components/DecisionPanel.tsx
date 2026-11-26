import { useState } from 'react';
import type { Task } from '../api.ts';

export type Choice = 'saga' | 'thor' | 'discard';

const HEADINGS: Record<NonNullable<Task['decisionReason']>, string> = {
  fix_cap_reached: 'Forseti escalated: findings remain after 2 fix rounds',
  re_refine: 'Forseti escalated: the task needs re-refinement',
  stopped: 'You stopped this task',
  error: 'The run failed',
  interrupted: 'The run was interrupted (Heimdall restarted)',
};

const heading = (reason: string): string => (Object.hasOwn(HEADINGS, reason) ? HEADINGS[reason as keyof typeof HEADINGS] : reason);

export function DecisionPanel({ onDecide, reason, detail, canThor = true }: {
  onDecide: (choice: Choice, notes?: string) => void;
  reason?: string;
  detail?: string;
  canThor?: boolean;   // false when the task has no refined task for Thor to build
}) {
  const [notes, setNotes] = useState('');
  const [confirming, setConfirming] = useState(false);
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
        {!confirming && <button className="danger" onClick={() => setConfirming(true)}>Discard</button>}
        {confirming && (
          <>
            <button className="danger" onClick={() => { setConfirming(false); onDecide('discard'); }}>Confirm discard</button>
            <button onClick={() => setConfirming(false)}>Cancel</button>
          </>
        )}
      </div>
    </section>
  );
}
