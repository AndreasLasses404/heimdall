import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { AuthMode, ReviewWithSpend, StreamEvent } from '../api.ts';
import type { Finding } from '../../../src/tasks/types.ts';
import { mergeEvents, useEventStream } from '../ws.ts';
import { CostBadge } from '../components/CostBadge.tsx';
import { StreamPane } from '../components/StreamPane.tsx';

const SEVERITIES: Finding['severity'][] = ['blocker', 'major', 'minor'];
const POLL_MS = 2000;

/** One standalone Forseti review: what it looked at, what it concluded, what it cost. Stored here only; nothing is on GitHub. */
export function Review({ id }: { id: string }) {
  const [review, setReview] = useState<ReviewWithSpend>();
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [error, setError] = useState('');
  const [auth, setAuth] = useState<AuthMode>();

  const load = useCallback(() => {
    api.review(id).then((r) => { setReview(r); setError(''); }).catch((e: Error) => setError(e.message));
  }, [id]);
  useEffect(() => {
    load();
    api.reviewStream(id).then((e) => setEvents((cur) => mergeEvents(cur, e))).catch(() => {});
    api.spend().then((s) => setAuth(s.auth)).catch(() => {});
  }, [id, load]);
  useEventStream((ev) => { if (ev.taskId === id) setEvents((cur) => mergeEvents(cur, [ev])); });
  const running = review?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  if (!review) return <p>{error || 'Loading...'}</p>;
  const v = review.verdict;
  const pr = `https://github.com/${review.repo}/pull/${review.prNumber}`;
  return (
    <div>
      {error && <p className="error">{error}</p>}
      <section className="panel">
        <h2>{review.title}</h2>
        <p>
          <a href={pr} target="_blank" rel="noreferrer">{review.repo}#{review.prNumber}</a>{' '}
          <span className="badge">{review.state}</span>{' '}
          {v && <span className={`badge verdict-${v.verdict}`}>{v.verdict}</span>}{' '}
          <CostBadge spend={review.spend} estimated={review.spendEstimated} apiEquivalent={auth === 'subscription'} />
        </p>
        <p>Reviewed commit: {review.reviewedSha ? <code>{review.reviewedSha}</code> : <span className="muted">not fetched yet</span>}</p>
        {running && <button className="danger" onClick={() => api.stopReview(id).then(load).catch((e: Error) => setError(e.message))}>Stop</button>}
        {review.error && <p className="error">{review.error}</p>}
      </section>
      {v && (
        <section className="panel">
          <h3>Verdict</h3>
          <p>{v.summary}</p>
          {v.findings.length === 0 && <p className="muted">No findings</p>}
          {SEVERITIES.map((s) => {
            const items = v.findings.filter((f) => f.severity === s);
            if (items.length === 0) return null;
            return (
              <div key={s} className="findings">
                <h4><span className={`badge sev-${s}`}>{s}</span> {items.length}</h4>
                <ul>
                  {items.map((f, i) => (
                    <li key={i}>
                      {f.file && <code>{f.file}{f.line ? `:${f.line}` : ''}</code>} {f.explanation}
                      {f.suggestion && <div className="muted">Suggestion: {f.suggestion}</div>}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </section>
      )}
      <section className="panel">
        <h3>Live</h3>
        <StreamPane events={events} apiEquivalent={auth === 'subscription'} />
      </section>
    </div>
  );
}
