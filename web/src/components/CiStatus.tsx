import type { Task } from '../../../src/tasks/types.ts';

// The conclusions and states that count as a failure (the same lists as src/github/githubClient.ts, which the web bundle must not import).
const FAILING = ['failure', 'timed_out', 'cancelled', 'action_required', 'error'];

const LABEL = { passing: 'CI passing', failing: 'CI failing', pending: 'CI pending', none: 'No CI', unavailable: 'CI unavailable' } as const;

/** The CI of a task's PR as Heimdall last read it: the state, the failing checks, and a hint when it is not the whole story. */
export function CiStatus({ task }: { task: Pick<Task, 'ci'> }) {
  const ci = task.ci;
  if (!ci) {
    return <span className="ci-status"><span className="badge ci-unread">CI not read yet</span></span>;
  }
  const failing = ci.checks.filter((c) => c.conclusion && FAILING.includes(c.conclusion)).map((c) => c.name);
  const hint = ci.state === 'unavailable' ? `CI could not be read${ci.error ? `: ${ci.error}` : ''}`
    : ci.timedOut ? 'Heimdall stopped waiting for the checks to finish; Forseti reviewed with some still pending'
    : undefined;
  return (
    <span className="ci-status" data-ci-state={ci.state}>
      <span className={`badge ci-${ci.state}`}>{LABEL[ci.state]}</span>
      {ci.state === 'failing' && failing.length > 0 && <span className="ci-failing-checks">{failing.join(', ')}</span>}
      {hint && <span className="muted ci-hint">{hint}</span>}
    </span>
  );
}
