import { MAX_FIX_ROUNDS } from '../../../src/tasks/types.ts';
import type { Finding } from '../../../src/tasks/types.ts';
import { LiveRun } from '../components/LiveRun.tsx';
import { PullRequests } from '../components/PullRequests.tsx';
import { api } from '../api.ts';
import type { ReviewWithSpend } from '../api.ts';
import { newestFirst, taskLabel } from '../tasks.ts';
import { useTasks } from '../useTasks.ts';
import { useEffect, useState } from 'react';

const SEVERITIES: Finding['severity'][] = ['blocker', 'major', 'minor'];

export function Forseti() {
  const { tasks, error } = useTasks();
  const reviewing = tasks.filter((t) => t.state === 'reviewing');
  const recent = newestFirst(tasks).flatMap((t) => (t.lastVerdict ? [{ t, v: t.lastVerdict }] : []));
  const [reviews, setReviews] = useState<ReviewWithSpend[]>([]);
  const [apiEquivalent, setApiEquivalent] = useState(false);
  useEffect(() => {
    api.spend().then((s) => setApiEquivalent(s.auth === 'subscription')).catch(() => {});
  }, []);
  useEffect(() => {
    api.reviews().then(setReviews).catch(() => {});
  }, []);
  return (
    <div>
      {error && <p className="error">{error}</p>}
      <PullRequests apiEquivalent={apiEquivalent} />
      <section className="panel">
        <h3>In review</h3>
        {reviewing.length === 0 && <p className="muted">Nothing is in review.</p>}
        {reviewing.map((t) => <LiveRun key={t.id} task={t} agent="forseti" apiEquivalent={apiEquivalent} />)}
      </section>
      <section className="panel">
        <h3>Recent verdicts</h3>
        {recent.length === 0 && <p className="muted">Forseti has not given a verdict yet.</p>}
        {recent.map(({ t, v }) => {
          const counts = SEVERITIES.map((s) => [s, v.findings.filter((f) => f.severity === s).length] as const).filter(([, n]) => n > 0);
          return (
            <div key={t.id} className="item">
              <a href={`#/task/${t.id}`}>{taskLabel(t)}</a>{' '}
              <span className={`badge verdict-${v.verdict}`}>{v.verdict}</span>{' '}
              <span className="muted">fix round {t.fixRound}/{MAX_FIX_ROUNDS}</span>
              {t.prNumber && <> <a href={`https://github.com/${t.repo}/pull/${t.prNumber}`} target="_blank" rel="noreferrer">PR #{t.prNumber}</a></>}
              <div>{v.summary}</div>
              <div>
                {counts.length === 0 ? <span className="muted">No findings</span>
                  : counts.map(([s, n]) => <span key={s} className={`badge sev-${s}`}>{n} {s}</span>)}
              </div>
            </div>
          );
        })}
      </section>
      <section className="panel">
        <h3>Recent PR reviews</h3>
        {reviews.length === 0 && <p className="muted">No pull request has been reviewed yet.</p>}
        {reviews.map((r) => (
          <div key={r.id} className="item">
            <a href={`#/review/${encodeURIComponent(r.id)}`}>{r.repo}#{r.prNumber} {r.title}</a>{' '}
            <span className={`badge ${r.verdict ? `verdict-${r.verdict.verdict}` : ''}`}>{r.verdict ? r.verdict.verdict : r.state}</span>
            {r.verdict && <div>{r.verdict.summary}</div>}
            {r.error && <div className="error">{r.error}</div>}
          </div>
        ))}
      </section>
    </div>
  );
}
