import { useState } from 'react';

/** A Discard button that asks once more before calling onDiscard. */
export function ConfirmDiscard({ onDiscard }: { onDiscard: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <button className="danger" onClick={() => setConfirming(true)}>Discard</button>;
  return (
    <>
      <button className="danger" onClick={() => { setConfirming(false); onDiscard(); }}>Confirm discard</button>
      <button onClick={() => setConfirming(false)}>Cancel</button>
    </>
  );
}
