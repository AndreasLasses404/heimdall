import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { PullRequest, StreamEvent } from '../api.ts';
import { mergeEvents, useEventStream } from '../ws.ts';
import { StreamPane } from './StreamPane.tsx';

const POLL_MS = 2000;

/** Live output of a running standalone review; reports back when it is no longer running. */
function ReviewRun({ id, onDone, apiEquivalent }: { id: string; onDone: () => void; apiEquivalent: boolean }) {
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    api.reviewStream(id).then((e) => setEvents((cur) => mergeEvents(cur, e))).catch(() => setError('Output unavailable'));
  }, [id]);
  useEventStream((ev) => {
    if (ev.taskId === id && ev.agent === 'forseti') setEvents((cur) => mergeEvents(cur, [ev]));
  });
  useEffect(() => {
    const t = setInterval(() => {
      api.review(id).then((r) => { if (r.state !== 'running') onDone(); }).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(t);
  }, [id, onDone]);
  const stop = () => api.stopReview(id).then(onDone).catch((e: Error) => setError(e.message));
  return (
    <div className="item">
      <a href={`#/review/${encodeURIComponent(id)}`}>Review running</a>{' '}
      <button className="danger" onClick={stop}>Stop</button>
      {error && <p className="muted">{error}</p>}
      <StreamPane events={events} apiEquivalent={apiEquivalent} />
    </div>
  );
}

function ReviewBadge({ pr }: { pr: PullRequest }) {
  const r = pr.review;
  if (!r) return null;
  const moved = r.reviewedSha !== undefined && r.reviewedSha !== pr.headSha;
  return (
    <>
      <a href={`#/review/${encodeURIComponent(r.id)}`} className={`badge ${r.verdict ? `verdict-${r.verdict.verdict}` : ''}`}>
        {r.verdict ? r.verdict.verdict : r.state}
      </a>{' '}
      {moved && <span className="badge needs" title="The PR head has changed since this review">head moved</span>}{' '}
    </>
  );
}

/** Open PRs of a configured repo, whoever opened them, with a read-only Forseti review per PR. Nothing is posted to GitHub. */
export function PullRequests({ apiEquivalent = false }: { apiEquivalent?: boolean }) {
  const [repos, setRepos] = useState<string[]>([]);
  const [repo, setRepo] = useState('');
  const [prs, setPrs] = useState<PullRequest[]>();
  const [error, setError] = useState('');
  const [started, setStarted] = useState<string>();

  useEffect(() => {
    api.repos().then((r) => { setRepos(r); setRepo((cur) => cur || r[0] || ''); }).catch((e: Error) => setError(e.message));
  }, []);
  const load = useCallback(() => {
    if (!repo) return;
    api.pulls(repo).then((p) => { setPrs(p); setError(''); }).catch((e: Error) => setError(e.message));
  }, [repo]);
  useEffect(() => { setPrs(undefined); setStarted(undefined); load(); }, [load]);

  const runningId = started ?? prs?.find((p) => p.review?.state === 'running')?.review?.id;
  const done = useCallback(() => { setStarted(undefined); load(); }, [load]);
  const review = (pr: PullRequest) => {
    setError('');
    api.startReview(repo, pr.number).then((r) => { setStarted(r.id); load(); }).catch((e: Error) => setError(e.message));
  };

  return (
    <section className="panel">
      <h3>Pull requests</h3>
      <p className="muted">Forseti reads the PR in a sandbox and keeps the verdict here. Nothing is posted to GitHub.</p>
      <label>Repo{' '}
        <select value={repo} onChange={(e) => setRepo(e.target.value)} aria-label="Repo">
          {repos.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </label>
      {error && <p className="error">{error}</p>}
      {repos.length === 0 && <p className="muted">No repos are configured.</p>}
      {prs && prs.length === 0 && <p className="muted">No open pull requests.</p>}
      {runningId && <ReviewRun key={runningId} id={runningId} onDone={done} apiEquivalent={apiEquivalent} />}
      {prs?.map((pr) => {
        const owned = pr.taskId !== undefined || pr.heimdall === true;
        return (
          <div key={pr.number} className="item">
            <a href={pr.url} target="_blank" rel="noreferrer">#{pr.number}</a> {pr.title}{' '}
            <span className="muted">by {pr.author}</span>{' '}
            {pr.draft && <span className="badge">draft</span>}{' '}
            {pr.isFork && <span className="badge">fork</span>}{' '}
            <ReviewBadge pr={pr} />
            {pr.taskId ? <a href={`#/task/${pr.taskId}`}>Heimdall task</a>
              : owned ? <span className="muted">Heimdall branch</span>
              : <button disabled={runningId !== undefined} onClick={() => review(pr)}>Review</button>}
          </div>
        );
      })}
    </section>
  );
}
