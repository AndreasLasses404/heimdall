import { useId, useRef, useState } from 'react';
import { api } from '../api.ts';
import type { MergePreview } from '../api.ts';
import { Modal } from './Modal.tsx';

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

  const close = () => { setPreview(undefined); setError(''); };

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

  // Confirm merge takes focus when the merge is possible, otherwise Cancel.
  const dialog = preview && (
    <Modal role="alertdialog" labelledBy={titleId} onClose={close} closeOnBackdrop returnFocus={triggerRef} className="merge-dialog">
      <div className="modal-head">
        <span className="modal-rune tone-gold" aria-hidden="true">ᛞ</span>
        <h2 id={titleId} className="modal-title">{preview.prNumber !== undefined ? `Merge PR #${preview.prNumber}?` : 'Merge this PR?'}</h2>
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
        <button autoFocus={!preview.ok} onClick={close}>Cancel</button>
        {preview.ok && <button className="primary" autoFocus disabled={busy} onClick={confirm}>Confirm merge</button>}
      </div>
    </Modal>
  );

  return (
    <>
      <button ref={triggerRef} className="primary" disabled={busy} onClick={open}>Merge</button>
      {!preview && error && <span className="error">{error}</span>}
      {dialog}
    </>
  );
}
