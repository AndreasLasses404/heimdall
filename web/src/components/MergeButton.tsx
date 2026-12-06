import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api.ts';
import type { MergePreview } from '../api.ts';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The owner's Merge: pressing it only fetches a preview and opens a modal confirm dialog. The merge is requested on
 * 'Confirm merge' alone; Cancel, Escape or a click on the backdrop closes the dialog without a request and puts
 * focus back on Merge. Heimdall re-checks everything server-side.
 */
export function MergeButton({ taskId, onMerged }: { taskId: string; onMerged: () => void }) {
  const [preview, setPreview] = useState<MergePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const titleId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const pressStartedOnBackdrop = useRef(true);

  const close = () => { returnFocus.current = true; setPreview(undefined); setError(''); };

  const open = () => {
    setBusy(true);
    setError('');
    api.mergePreview(taskId)
      .then(setPreview)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const confirm = () => {
    setBusy(true);
    setError('');
    api.merge(taskId)
      .then(() => { close(); onMerged(); })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  // Focus Confirm when the merge is possible, otherwise Cancel.
  const isOpen = preview !== undefined;
  const ok = preview?.ok;
  useEffect(() => {
    if (!isOpen) return;
    (ok ? confirmRef : cancelRef).current?.focus();
  }, [isOpen, ok]);

  // Back to Merge once the dialog is gone (and the button is enabled again).
  useEffect(() => {
    if (preview || busy || !returnFocus.current) return;
    returnFocus.current = false;
    triggerRef.current?.focus();
  }, [preview, busy]);

  // Escape closes; Tab and Shift+Tab stay inside the dialog.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!dialog.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen]);

  const dialog = preview && createPortal(
    <div
      className="modal-backdrop" data-testid="modal-backdrop"
      onMouseDown={(e) => { pressStartedOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressStartedOnBackdrop.current) close();
        pressStartedOnBackdrop.current = true;
      }}
    >
      <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby={titleId} className="modal merge-dialog stone">
        <div className="modal-head">
          <span className="modal-rune" aria-hidden="true">ᛞ</span>
          <h2 id={titleId}>{preview.prNumber !== undefined ? `Merge PR #${preview.prNumber}?` : 'Merge this PR?'}</h2>
        </div>
        {preview.title && <div className="merge-title">{preview.title}</div>}
        {preview.prNumber !== undefined && preview.url && (
          <p className="merge-link"><a href={preview.url} target="_blank" rel="noreferrer">PR #{preview.prNumber}</a></p>
        )}
        {preview.base && <div className="merge-branches">{preview.head ? `${preview.base} ← ${preview.head}` : preview.base}</div>}
        {preview.method && <p className="merge-method">Merge method: <code>{preview.method}</code></p>}
        {preview.mergeableState === 'unstable' && (
          <div className="notice warning" role="alert">Warning: some non-required checks are failing or pending.</div>
        )}
        {!preview.ok && <div className="notice danger">{preview.reason ?? 'This PR cannot be merged right now.'}</div>}
        {error && <div className="notice danger" role="alert">{error}</div>}
        <div className="modal-actions">
          <button ref={cancelRef} onClick={close}>Cancel</button>
          {preview.ok && <button ref={confirmRef} className="primary" disabled={busy} onClick={confirm}>Confirm merge</button>}
        </div>
      </div>
    </div>,
    document.body,
  );

  return (
    <>
      <button ref={triggerRef} className="primary" disabled={busy || !!preview} onClick={open}>Merge</button>
      {!preview && error && <span className="error">{error}</span>}
      {dialog}
    </>
  );
}
