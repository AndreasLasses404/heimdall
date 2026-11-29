import { useState } from 'react';

/** A danger button that asks once more before calling onConfirm. */
export function ConfirmButton({ label, confirmLabel, onConfirm }: { label: string; confirmLabel: string; onConfirm: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <button className="danger" onClick={() => setConfirming(true)}>{label}</button>;
  return (
    <>
      <button className="danger" onClick={() => { setConfirming(false); onConfirm(); }}>{confirmLabel}</button>
      <button onClick={() => setConfirming(false)}>Cancel</button>
    </>
  );
}
