import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { SpendSummary } from '../api.ts';
import { useEventStream } from '../ws.ts';
import { API_EQUIVALENT_HINT, CostBadge, money } from '../components/CostBadge.tsx';
import { RateLimitPanel } from '../components/RateLimit.tsx';
import { QueueList } from '../components/QueueList.tsx';
import { queueOf, taskLabel } from '../tasks.ts';
import { useTasks } from '../useTasks.ts';

const NEEDS_YOU = new Set(['awaiting_decision', 'paused_budget', 'refinement_review']);

export function Home() {
  const { tasks, error: tasksError, refresh: refreshTasks, setError } = useTasks();
  const [spend, setSpend] = useState<SpendSummary>();
  const [lastLine, setLastLine] = useState<Record<string, string>>({});
  const [spendError, setSpendError] = useState('');
  const error = tasksError || spendError;

  const refreshSpend = useCallback(() => {
    api.spend().then((s) => { setSpend(s); setSpendError(''); }).catch((e: Error) => setSpendError(e.message));
  }, []);
  useEffect(() => { refreshSpend(); }, [refreshSpend]);
  useEventStream((ev) => {
    if (ev.kind === 'state') refreshSpend();
    const p = (ev.payload ?? {}) as { text?: string };
    if ((ev.kind === 'text' || ev.kind === 'text_delta') && typeof p.text === 'string' && p.text.trim()) {
      const line = p.text.trim().split('\n').pop()!;
      setLastLine((m) => ({ ...m, [ev.taskId]: line }));
    }
  });

  const current = tasks.filter((t) => ['building', 'reviewing', 'refining'].includes(t.state));
  const needsYou = tasks.filter((t) => NEEDS_YOU.has(t.state));
  const apiEquivalent = spend?.auth === 'subscription';

  return (
    <div className="home">
      {error && <p className="error">{error}</p>}
      <div className="panel-row" data-testid="home-usage">
        {spend && (
          <section className="panel">
            <h3 title={apiEquivalent ? API_EQUIVALENT_HINT : undefined}>{apiEquivalent ? 'Usage (≈ API-equivalent, not billed)' : 'Spend'}</h3>
            {apiEquivalent && <p className="muted">Billed to: your Pro subscription, no extra charges</p>}
            <p>
              Today {money(spend.todayUsd, apiEquivalent)} / {money(spend.caps.dailyUsd, apiEquivalent)} &middot; Month {money(spend.monthUsd, apiEquivalent)}
            </p>
          </section>
        )}
        {spend && spend.rateLimits.length > 0 && <RateLimitPanel limits={spend.rateLimits} />}
      </div>
      <div className="panel-row" data-testid="home-work">
        <section className="panel">
          <h3>Running</h3>
          {current.length === 0 && <p className="muted">Nothing running.</p>}
          {current.map((t) => (
            <div key={t.id} className="item">
              <a href={`#/task/${t.id}`}>{taskLabel(t)}</a> <span className="badge">{t.state}</span> <CostBadge spend={t.spend} estimated={t.spendEstimated} apiEquivalent={apiEquivalent} />
              <div className="last-line">{lastLine[t.id] ?? ''}</div>
            </div>
          ))}
        </section>
        <section className="panel">
          <h3>Needs you</h3>
          {needsYou.length === 0 && <p className="muted">All clear.</p>}
          {needsYou.map((t) => (
            <div key={t.id} className="item">
              <a href={`#/task/${t.id}`}>{taskLabel(t)}</a> <span className="badge needs">needs you</span>{' '}
              <span className="badge">{t.state}</span>
            </div>
          ))}
        </section>
        <section className="panel">
          <h3>Queue</h3>
          <QueueList queue={queueOf(tasks)} onChanged={refreshTasks} onError={setError} />
        </section>
      </div>
      <div className="panel-row" data-testid="home-all">
        <section className="panel">
          <h3>All tasks</h3>
          {tasks.map((t) => (
            <div key={t.id} className="item">
              <a href={`#/task/${t.id}`}>{taskLabel(t)}</a> <span className="badge">{t.state}</span> <CostBadge spend={t.spend} estimated={t.spendEstimated} apiEquivalent={apiEquivalent} />
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
