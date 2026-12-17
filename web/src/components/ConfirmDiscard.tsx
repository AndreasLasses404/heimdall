import { ConfirmButton } from './ConfirmButton.tsx';

/** A Discard button that asks once more before calling onDiscard. */
export function ConfirmDiscard({ onDiscard, className, recommended }: { onDiscard: () => void; className?: string; recommended?: boolean }) {
  return <ConfirmButton label="Discard" confirmLabel="Confirm discard" onConfirm={onDiscard} className={className} recommended={recommended} />;
}
