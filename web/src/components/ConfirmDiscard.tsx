import { ConfirmButton } from './ConfirmButton.tsx';

/** A Discard button that asks once more before calling onDiscard. */
export function ConfirmDiscard({ onDiscard }: { onDiscard: () => void }) {
  return <ConfirmButton label="Discard" confirmLabel="Confirm discard" onConfirm={onDiscard} />;
}
