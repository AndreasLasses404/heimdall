import { useState } from 'react';
import { api } from '../api.ts';
import type { MergePreview } from '../api.ts';
import { Modal } from './Modal.tsx';

/**
 * The owner's Merge: pressing it only fetches a preview and opens a confirm panel. The merge is requested on
 * Confirm alone; Cancel or Escape closes the panel without a request. Heimdall re-checks everything server-side.
 */
export function MergeButton({ taskId, onMerged }: { taskId: string; onMerged: () => void }) {
  const [preview, setPreview] = useState<MergePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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

  const dialog = preview && (
    <Modal role="alertdialog" label="Confirm merge" onClose={close}>
      <div className="modal-head">
        <span className="modal-rune tone-gold" aria-hidden="true">ᛞ</span>
        <h2 className="modal-title">Merge this pull request?</h2>
      </div>
      {preview.prNumber !== undefined && (
        <p>
          {preview.url
            ? <a href={preview.url} target="_blank" rel="noreferrer">PR #{preview.prNumber}</a>
            : <>PR #{preview.prNumber}</>}
          {preview.title && <>: <strong>{preview.title}</strong></>}
        </p>
      )}
      {preview.base && <p>Base branch: <code>{preview.base}</code>{preview.head && <> (from <code>{preview.head}</code>)</>}</p>}
      {preview.method && <p>Merge method: <code>{preview.method}</code></p>}
      {preview.mergeableState === 'unstable' && (
        <p className="error" role="alert">Warning: some non-required checks are failing or pending.</p>
      )}
      {!preview.ok && <p className="error">{preview.reason ?? 'This PR cannot be merged right now.'}</p>}
      {error && <p className="error">{error}</p>}
      <div className="modal-actions">
        <button autoFocus={!preview.ok} onClick={close}>Cancel</button>
        {preview.ok && <button className="primary" autoFocus disabled={busy} onClick={confirm}>Confirm</button>}
      </div>
    </Modal>
  );

  return (
    <>
      <button className="primary" disabled={busy} onClick={open}>Merge</button>
      {!preview && error && <span className="error">{error}</span>}
      {dialog}
    </>
  );
}
