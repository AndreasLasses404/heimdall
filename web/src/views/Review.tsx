import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { AuthMode, ReviewWithSpend, StreamEvent } from '../api.ts';
import type { Finding } from '../../../src/tasks/types.ts';
import { mergeEvents, useEventStream } from '../ws.ts';
import { CostBadge } from '../components/CostBadge.tsx';
import { StreamPane } from '../components/StreamPane.tsx';
import { DangerButton, PanelHeading, SeverityBadge, StonePanel, VerdictBadge } from '../components/ui.tsx';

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
    <div className="review-page">
      {error && <p className="error">{error}</p>}
      <header className="review-head">
        <p className="review-crumb"><a href="#/forseti">Forseti</a> › Standalone review · read-only, nothing posted to GitHub</p>
        <h1>{review.title}</h1>
        <div className="review-meta">
          <a className="review-pr" href={pr} target="_blank" rel="noreferrer">{review.repo}#{review.prNumber}</a>
          <span className="badge review-state">{review.state}</span>
          {v && <VerdictBadge verdict={v.verdict} />}
          <CostBadge spend={review.spend} estimated={review.spendEstimated} apiEquivalent={auth === 'subscription'} />
          <span className="review-sha">Reviewed commit: {review.reviewedSha ? <code>{review.reviewedSha}</code> : <span className="muted">not fetched yet</span>}</span>
          {running && <DangerButton onClick={() => api.stopReview(id).then(load).catch((e: Error) => setError(e.message))}><span aria-hidden="true">■ </span>Stop</DangerButton>}
        </div>
        {review.error && <p className="error">{review.error}</p>}
      </header>
      {v && (
        <>
          <StonePanel className="judgement">
            <PanelHeading rune="ᛏ" runeClassName="tone-forseti">Forseti's judgement</PanelHeading>
            <p className="judgement-summary">{v.summary}</p>
            {v.findings.length === 0 && <p className="muted">No findings</p>}
          </StonePanel>
          {SEVERITIES.map((s) => {
            const items = v.findings.filter((f) => f.severity === s);
            if (items.length === 0) return null;
            return (
              <section key={s} className={`finding-group finding-group-${s}`} aria-label={`${s} findings`}>
                <h2 className="finding-group-head"><SeverityBadge severity={s} /> {items.length}</h2>
                {items.map((f, i) => (
                  <article key={i} className="finding-card">
                    {f.file && <code className="finding-loc">{f.file}{f.line ? `:${f.line}` : ''}</code>}
                    <p className="finding-text">{f.explanation}</p>
                    {f.suggestion && <p className="finding-fix">Suggestion: {f.suggestion}</p>}
                  </article>
                ))}
              </section>
            );
          })}
        </>
      )}
      <section className="review-stream" aria-labelledby="review-stream-head">
        <h2 id="review-stream-head" className="panel-heading">Live stream</h2>
        <StreamPane events={events} apiEquivalent={auth === 'subscription'} />
      </section>
    </div>
  );
}
