import { MAX_FIX_ROUNDS } from '../../../src/tasks/types.ts';
import type { Finding } from '../../../src/tasks/types.ts';
import { CiStatus } from '../components/CiStatus.tsx';
import { LiveRun } from '../components/LiveRun.tsx';
import { PullRequests } from '../components/PullRequests.tsx';
import { PageTitle, PanelHeading, RunningDot, SeverityBadge, StonePanel, VerdictBadge } from '../components/ui.tsx';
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
    <div className="agent-page">
      {error && <p className="error">{error}</p>}
      <PageTitle rune="ᛏ" tone="forseti" title="Forseti" tagline="Judge of Glitnir. Reviews every PR and rules approve, fix or re-refine." />
      <PullRequests apiEquivalent={apiEquivalent} />

      <section className="forge forge-forseti" aria-labelledby="forseti-review">
        <div className="panel-head">
          <PanelHeading id="forseti-review" rune="ᛋ" runeClassName="tone-forseti">In review</PanelHeading>
          {reviewing.length > 0 && <RunningDot />}
        </div>
        {reviewing.length === 0 && (
          <div className="forge-idle stone">
            <span className="forge-idle-rune" aria-hidden="true">ᛏ</span>
            <p>Nothing is in review.</p>
          </div>
        )}
        <div className="forge-runs">
          {reviewing.map((t) => (
            <div key={t.id} className="forge-run-ci">
              <CiStatus task={t} />
              <LiveRun task={t} agent="forseti" apiEquivalent={apiEquivalent} />
            </div>
          ))}
        </div>
      </section>

      <div className="agent-grid">
        <StonePanel>
          <PanelHeading>Recent verdicts</PanelHeading>
          {recent.length === 0 && <p className="muted">Forseti has not given a verdict yet.</p>}
          <div className="card-list">
            {recent.map(({ t, v }) => {
              const counts = SEVERITIES.map((s) => [s, v.findings.filter((f) => f.severity === s).length] as const).filter(([, n]) => n > 0);
              return (
                <article key={t.id} className="verdict-card">
                  <span className="card-top">
                    <VerdictBadge verdict={v.verdict} />
                    <a className="card-title" href={`#/task/${t.id}`}>{taskLabel(t)}</a>
                  </span>
                  <span className="card-meta">
                    <span>fix round {t.fixRound}/{MAX_FIX_ROUNDS}</span>
                    {t.prNumber && <a href={`https://github.com/${t.repo}/pull/${t.prNumber}`} target="_blank" rel="noreferrer">PR #{t.prNumber}</a>}
                    {counts.length === 0 ? <span>No findings</span>
                      : counts.map(([s, n]) => <SeverityBadge key={s} severity={s}>{n} {s}</SeverityBadge>)}
                  </span>
                  <CiStatus task={t} />
                  <p className="card-summary">{v.summary}</p>
                </article>
              );
            })}
          </div>
        </StonePanel>
        <StonePanel>
          <PanelHeading>Recent PR reviews</PanelHeading>
          {reviews.length === 0 && <p className="muted">No pull request has been reviewed yet.</p>}
          <div className="card-list">
            {reviews.map((r) => (
              <article key={r.id} className="verdict-card">
                <span className="card-top">
                  {r.verdict ? <VerdictBadge verdict={r.verdict.verdict} /> : <span className="badge">{r.state}</span>}
                  <a className="card-title" href={`#/review/${encodeURIComponent(r.id)}`}>{r.repo}#{r.prNumber} {r.title}</a>
                </span>
                {r.verdict && <p className="card-summary">{r.verdict.summary}</p>}
                {r.error && <p className="error">{r.error}</p>}
              </article>
            ))}
          </div>
        </StonePanel>
      </div>
    </div>
  );
}
