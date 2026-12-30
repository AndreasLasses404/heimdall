import { LiveRun } from '../components/LiveRun.tsx';
import { QueueList } from '../components/QueueList.tsx';
import { PageTitle, PanelHeading, RepoTag, RunningDot, StateBadge, StonePanel } from '../components/ui.tsx';
import { newestFirst, queueOf, taskLabel } from '../tasks.ts';
import { useTasks } from '../useTasks.ts';
import { api } from '../api.ts';
import { useEffect, useState } from 'react';

export function Eitri() {
  const { tasks, error, refresh, setError } = useTasks();
  const [apiEquivalent, setApiEquivalent] = useState(false);
  useEffect(() => {
    api.spend().then((s) => setApiEquivalent(s.auth === 'subscription')).catch(() => {});
  }, []);
  const building = tasks.filter((t) => t.state === 'building');
  const recent = newestFirst(tasks).flatMap((t) => (t.lastReport ? [{ t, r: t.lastReport }] : []));
  return (
    <div className="agent-page">
      {error && <p className="error">{error}</p>}
      <PageTitle rune="ᚲ" tone="eitri" title="Eitri" tagline="Master smith of the dwarves. Forges the code, opens the PR and reports back, with up to 3 helpers at the bellows." />

      <section className="forge" aria-labelledby="eitri-forge">
        <div className="panel-head">
          <PanelHeading id="eitri-forge" rune="ᛋ" runeClassName="tone-eitri">At the forge</PanelHeading>
          {building.length > 0 && <RunningDot />}
        </div>
        {building.length === 0 && (
          <div className="forge-idle stone">
            <span className="forge-idle-rune" aria-hidden="true">ᚲ</span>
            <p>Eitri is idle.</p>
          </div>
        )}
        <div className="forge-runs">
          {building.map((t) => <LiveRun key={t.id} task={t} agent="eitri" apiEquivalent={apiEquivalent} />)}
        </div>
      </section>

      <div className="agent-grid">
        <StonePanel>
          <PanelHeading rune="ᛁ" runeClassName="tone-muted">Queue</PanelHeading>
          <QueueList queue={queueOf(tasks)} onChanged={refresh} onError={setError} />
        </StonePanel>
        <StonePanel>
          <PanelHeading rune="ᛒ" runeClassName="tone-ok">Recent work</PanelHeading>
          {recent.length === 0 && <p className="muted">Eitri has not finished any work yet.</p>}
          <div className="card-list">
            {recent.map(({ t, r }) => (
              <article key={t.id} className="work-card">
                <span className="card-top">
                  <a className="card-title" href={`#/task/${t.id}`}>{taskLabel(t)}</a>
                  <span className={`tests-chip ${r.testsPassed ? 'tests-passed' : 'tests-failed'}`}>{r.testsPassed ? 'tests passed' : 'tests failed'}</span>
                </span>
                <span className="card-meta">
                  <RepoTag>{t.repo}</RepoTag>
                  <StateBadge>{t.state}</StateBadge>
                  <span>{r.filesChanged.length} {r.filesChanged.length === 1 ? 'file' : 'files'} changed</span>
                </span>
                <p className="card-summary">{r.summary}</p>
              </article>
            ))}
          </div>
        </StonePanel>
      </div>
    </div>
  );
}
