import { useState } from 'react';

/**
 * A danger button that asks once more before calling onConfirm.
 * With a `prompt` the second step is an inline question ("Stop Eitri's run?") with Cancel and the confirm button;
 * without one it is just the confirm button and Cancel. `className` styles the idle and the confirm button.
 */
export function ConfirmButton({ label, confirmLabel, onConfirm, prompt, className, recommended }: {
  label: string; confirmLabel: string; onConfirm: () => void; prompt?: string; className?: string;
  /** Marks the idle button with a visible 'Recommended' tag (its accessible name stays the label). */
  recommended?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const cls = className ? `danger ${className}` : 'danger';
  if (!confirming) {
    return (
      <button className={cls} onClick={() => setConfirming(true)} {...(recommended ? { 'aria-description': 'Recommended' } : {})}>
        {label}{recommended && <span className="recommended-tag" aria-hidden="true">Recommended</span>}
      </button>
    );
  }
  const buttons = (
    <>
      <button onClick={() => setConfirming(false)}>Cancel</button>
      <button className="danger solid" onClick={() => { setConfirming(false); onConfirm(); }}>{confirmLabel}</button>
    </>
  );
  if (prompt) {
    return (
      <span className="confirm-inline" role="group" aria-label={prompt}>
        <span className="confirm-prompt">{prompt}</span>
        {buttons}
      </span>
    );
  }
  return (
    <>
      <button className={cls} onClick={() => { setConfirming(false); onConfirm(); }}>{confirmLabel}</button>
      <button onClick={() => setConfirming(false)}>Cancel</button>
    </>
  );
}
