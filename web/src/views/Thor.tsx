import { LiveRun } from '../components/LiveRun.tsx';
import { QueueList } from '../components/QueueList.tsx';
import { newestFirst, queueOf, taskLabel } from '../tasks.ts';
import { useTasks } from '../useTasks.ts';
import { api } from '../api.ts';
import { useEffect, useState } from 'react';

export function Thor() {
  const { tasks, error, refresh, setError } = useTasks();
  const [apiEquivalent, setApiEquivalent] = useState(false);
  useEffect(() => {
    api.spend().then((s) => setApiEquivalent(s.auth === 'subscription')).catch(() => {});
  }, []);
  const building = tasks.filter((t) => t.state === 'building');
  const recent = newestFirst(tasks).flatMap((t) => (t.lastReport ? [{ t, r: t.lastReport }] : []));
  return (
    <div>
      {error && <p className="error">{error}</p>}
      <section className="panel">
        <h3>At the forge</h3>
        {building.length === 0 && <p className="muted">Thor is idle.</p>}
        {building.map((t) => <LiveRun key={t.id} task={t} agent="thor" apiEquivalent={apiEquivalent} />)}
      </section>
      <section className="panel">
        <h3>Queue</h3>
        <QueueList queue={queueOf(tasks)} onChanged={refresh} onError={setError} />
      </section>
      <section className="panel">
        <h3>Recent work</h3>
        {recent.length === 0 && <p className="muted">Thor has not finished any work yet.</p>}
        {recent.map(({ t, r }) => {
          return (
            <div key={t.id} className="item">
              <a href={`#/task/${t.id}`}>{taskLabel(t)}</a> <span className="badge">{t.state}</span>{' '}
              <span className={`badge ${r.testsPassed ? 'ok' : 'sev-blocker'}`}>{r.testsPassed ? 'tests passed' : 'tests failed'}</span>{' '}
              <span className="muted">{r.filesChanged.length} {r.filesChanged.length === 1 ? 'file' : 'files'} changed</span>
              <div>{r.summary}</div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
