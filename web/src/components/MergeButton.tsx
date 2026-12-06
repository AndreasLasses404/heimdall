import { useId, useState } from 'react';
import { api } from '../api.ts';
import type { MergePreview } from '../api.ts';

/**
 * The owner's Merge: pressing it only fetches a preview and opens a confirm panel. The merge is requested on
 * Confirm alone; Cancel or Escape closes the panel without a request. Heimdall re-checks everything server-side.
 */
export function MergeButton({ taskId, onMerged }: { taskId: string; onMerged: () => void }) {
  const [preview, setPreview] = useState<MergePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const headingId = useId();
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
    <div className="merge-backdrop">
      <div role="alertdialog" aria-modal="true" aria-labelledby={headingId} className="stone merge-dialog"
        onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
        <div className="merge-dialog-head">
          <span className="merge-dialog-rune" aria-hidden="true">ᛞ</span>
          <h2 id={headingId}>{preview.prNumber !== undefined ? `Merge PR #${preview.prNumber}?` : 'Merge PR?'}</h2>
        </div>
        {preview.title && <div className="merge-dialog-title">{preview.title}</div>}
        {preview.base && (
          <p className="merge-dialog-branches">{preview.head ? `${preview.base} ← ${preview.head}` : preview.base}</p>
        )}
        {(preview.prNumber !== undefined || preview.method) && (
          <p className="merge-dialog-meta">
            {preview.prNumber !== undefined && (preview.url
              ? <a href={preview.url} target="_blank" rel="noreferrer">PR #{preview.prNumber}</a>
              : <>PR #{preview.prNumber}</>)}
            {preview.prNumber !== undefined && preview.method && ' · '}
            {preview.method && <>Merge method: <code>{preview.method}</code></>}
          </p>
        )}
        {preview.mergeableState === 'unstable' && (
          <p className="merge-dialog-warn" role="alert"><span aria-hidden="true">⚠</span> Warning: some non-required checks are failing or pending.</p>
        )}
        {!preview.ok && <p className="merge-dialog-error">{preview.reason ?? 'This PR cannot be merged right now.'}</p>}
        {error && <p className="merge-dialog-error">{error}</p>}
        <div className="merge-dialog-actions">
          <button autoFocus={!preview.ok} onClick={close}>Cancel</button>
          {preview.ok && <button className="primary" autoFocus disabled={busy} onClick={confirm}>Confirm</button>}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {!preview && <button className="primary" disabled={busy} onClick={open}>Merge</button>}
      {!preview && error && <span className="error">{error}</span>}
      {dialog}
    </>
  );
}
