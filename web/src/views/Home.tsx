import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { SpendSummary, TaskWithSpend } from '../api.ts';
import { AGENTS } from '../agents.ts';
import { useEventStream } from '../ws.ts';
import { API_EQUIVALENT_HINT, money } from '../components/CostBadge.tsx';
import { QueueList } from '../components/QueueList.tsx';
import { RateLimitPanel } from '../components/RateLimit.tsx';
import { Meter, NeedsYouPanel, PanelHeading, RepoTag, RunningDot, StonePanel } from '../components/ui.tsx';
import { needsYouReason } from '../needsYou.ts';
import { LIFECYCLE_STEPS, NEEDS_YOU_STATES, RUNNING_AGENT, queueOf, taskLabel } from '../tasks.ts';
import { useTasks } from '../useTasks.ts';

/** How much of the daily cap is used, as a whole percentage clamped to 0–100. */
const capPercent = (used: number, cap: number): number => (cap > 0 ? Math.min(100, Math.max(0, Math.round((used / cap) * 100))) : used > 0 ? 100 : 0);

/** The 7-step lifecycle as dots: done before the current step, the current one larger and pulsing, the rest muted. */
function LifecycleTrack({ state }: { state: string }) {
  const current = (LIFECYCLE_STEPS as readonly string[]).indexOf(state);
  return (
    <span className="lifecycle" role="img" aria-label={`Lifecycle position: ${state}`}>
      {LIFECYCLE_STEPS.map((step, i) => (
        <span key={step} className={`lifecycle-step ${i < current ? 'done' : i === current ? 'current' : 'todo'}`} />
      ))}
    </span>
  );
}

function RunningItem({ task, line, apiEquivalent }: { task: TaskWithSpend; line?: string; apiEquivalent: boolean }) {
  const agent = RUNNING_AGENT[task.state]!;
  return (
    <a className={`run-item run-${agent}`} href={`#/task/${task.id}`}>
      <span className="item-top">
        <span className="item-title">{taskLabel(task)}</span>
        <span className="item-badges">
          <span className="run-state">{task.state}</span>
          <span className="cost-chip" title={apiEquivalent ? API_EQUIVALENT_HINT : undefined}>{money(task.spend, apiEquivalent)}</span>
        </span>
      </span>
      <LifecycleTrack state={task.state} />
      <span className="last-line">
        <span className="run-agent">{AGENTS[agent].name} ›</span> {line ?? ''}<span className="cursor" aria-hidden="true">▍</span>
      </span>
    </a>
  );
}

function NeedsYouItem({ task, spend }: { task: TaskWithSpend; spend?: SpendSummary }) {
  return (
    <a className="need-item" href={`#/task/${task.id}`}>
      <span className="item-top">
        <span className="item-title">{taskLabel(task)}</span>
        <span className="needs-badge">needs you</span>
      </span>
      <span className="item-meta">
        <RepoTag>{task.repo}</RepoTag>
        <span className="need-state">{task.state}</span>
        <span aria-hidden="true">·</span>
        <span className="need-reason">{needsYouReason(task, spend)}</span>
      </span>
    </a>
  );
}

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

  const current = tasks.filter((t) => t.state in RUNNING_AGENT);
  const needsYou = tasks.filter((t) => NEEDS_YOU_STATES.has(t.state));
  const apiEquivalent = spend?.auth === 'subscription';
  const NeedsPanel = needsYou.length > 0 ? NeedsYouPanel : StonePanel;

  return (
    <div className="home">
      {error && <p className="error">{error}</p>}
      <header className="home-title">
        <div className="home-tile stone" aria-hidden="true">ᛟ</div>
        <div>
          <h1>Home</h1>
          <p className="muted">From Himinbjörg the watcher sees every realm. Nothing is merged until you say so.</p>
        </div>
      </header>

      <div className="home-grid">
        <NeedsPanel>
          <div className="panel-head">
            <PanelHeading rune="ᚷ">Needs you</PanelHeading>
            <span className="count-chip" data-testid="needs-count">{needsYou.length}</span>
          </div>
          {needsYou.length === 0 && <p className="muted">All clear.</p>}
          <div className="item-list">
            {needsYou.map((t) => <NeedsYouItem key={t.id} task={t} spend={spend} />)}
          </div>
        </NeedsPanel>

        <StonePanel>
          <div className="panel-head">
            <PanelHeading rune="ᛋ" runeClassName="tone-thor">Running</PanelHeading>
            {current.length > 0 && <RunningDot />}
          </div>
          {current.length === 0 && <p className="muted">Nothing running.</p>}
          <div className="item-list">
            {current.map((t) => <RunningItem key={t.id} task={t} line={lastLine[t.id]} apiEquivalent={apiEquivalent} />)}
          </div>
        </StonePanel>

        {spend && (
          <StonePanel>
            <PanelHeading rune="ᚠ">{apiEquivalent ? 'Usage' : 'Spend'}</PanelHeading>
            {apiEquivalent && <p className="panel-sub" title={API_EQUIVALENT_HINT}>≈ API-equivalent, not billed · a brake, not a bill</p>}
            <div className="spend-row">
              <span className="muted">Today</span>
              <span className="spend-today">
                <span className="spend-big">{money(spend.todayUsd, apiEquivalent)}</span>{' '}
                <span className="spend-cap">{`/ ${money(spend.caps.dailyUsd, apiEquivalent)} cap`}</span>
              </span>
            </div>
            <Meter value={capPercent(spend.todayUsd, spend.caps.dailyUsd)} className="spend-meter" fillClassName="spend-fill" aria-label="Today vs daily cap" />
            <div className="spend-row spend-month">
              <span className="muted">Month to date</span>
              <span className="spend-month-value">{money(spend.monthUsd, apiEquivalent)}</span>
            </div>
          </StonePanel>
        )}

        {spend && spend.rateLimits.length > 0 && <RateLimitPanel limits={spend.rateLimits} />}
      </div>

      <div className="home-grid home-grid-lower">
        <StonePanel>
          <PanelHeading rune="ᚦ" runeClassName="tone-thor">Thor's queue</PanelHeading>
          <QueueList queue={queueOf(tasks)} onChanged={refreshTasks} onError={setError} />
        </StonePanel>

        <StonePanel className="panel-all">
          <PanelHeading rune="ᛞ">All tasks</PanelHeading>
          {tasks.length === 0 ? (
            <p className="muted">No tasks yet.</p>
          ) : (
            <div className="table-scroll">
              <table className="task-table">
                <thead>
                  <tr>
                    <th scope="col">Task</th>
                    <th scope="col">Repo</th>
                    <th scope="col">State</th>
                    <th scope="col" className="num">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t) => (
                    <tr key={t.id}>
                      <td><a href={`#/task/${t.id}`}>{taskLabel(t)}</a></td>
                      <td className="cell-repo">{t.repo}</td>
                      <td><span className={`state-chip state-${t.state}${NEEDS_YOU_STATES.has(t.state) ? ' needs-fill' : ''}`}>{t.state}</span></td>
                      <td className="num">{money(t.spend, apiEquivalent)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </StonePanel>
      </div>

      <div className="rune-footer" aria-hidden="true">ᚠᚢᚦᚨᚱᚲ ᚷᚹᚺᚾᛁᛃ ᛇᛈᛉᛊᛏᛒ ᛖᛗᛚᛜᛞᛟ</div>
    </div>
  );
}
