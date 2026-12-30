import { MAX_BLOCKED_BOUNCES, MAX_CONFLICT_ROUNDS, MAX_FIX_ROUNDS, MAX_TEST_RETRIES } from './types.ts';
import type { AgentReport, DecisionReason, Escalation, Finding, Task, TaskEvent, EitriReport, Verdict } from './types.ts';

type From = AgentReport['from'];
type Recommendation = AgentReport['recommendation'];

/** How the owner knows each agent. */
export const AGENT_DISPLAY_NAMES: Record<From, string> = { mimir: 'Mímir', eitri: 'Eitri', forseti: 'Forseti', heimdall: 'Heimdall' };

/** The recommended next step as a button-style label ('Send to Eitri'). */
export const RECOMMENDATION_LABELS: Record<Recommendation, string> = { eitri: 'Send to Eitri', mimir: 'Back to Mímir', discard: 'Discard' };

const RECOMMENDATION_SENTENCES: Record<Recommendation, string> = { eitri: 'send to Eitri', mimir: 'send back to Mímir', discard: 'discard' };

const PHASES: Record<From, string> = { mimir: 'refinement', eitri: 'build', forseti: 'review', heimdall: 'handoff' };

const RUNNING_AGENT = { refining: 'mimir', building: 'eitri', reviewing: 'forseti' } as const;

/** The agent whose run or phase the task is leaving; a task not yet handed to Eitri (queued) belongs to Heimdall. */
function agentLeft(task: Task): From {
  if (task.state === 'paused_budget') return task.pausedFrom ? RUNNING_AGENT[task.pausedFrom] : 'heimdall';
  return task.state === 'refining' || task.state === 'building' || task.state === 'reviewing' ? RUNNING_AGENT[task.state] : 'heimdall';
}

/** Forseti's escalation when it is present and well formed; a missing or malformed one counts as absent. */
export function readEscalation(v: Verdict): Escalation | undefined {
  const e: unknown = v.escalation;
  if (typeof e !== 'object' || e === null) return undefined;
  const { fixable, recommendation, explanation } = e as Partial<Escalation>;
  if (typeof fixable !== 'boolean' || typeof explanation !== 'string' || !explanation.trim()) return undefined;
  if (recommendation !== 'eitri' && recommendation !== 'mimir' && recommendation !== 'discard') return undefined;
  return { fixable, recommendation, explanation };
}

const list = (xs: string[]): string => xs.map((x) => `- ${x}`).join('\n');
const withProgress = (text: string, progress: string | undefined): string => (progress ? `${text} Last progress before it ended: ${progress}` : text);

function findingsOf(v: Verdict): Finding[] {
  return Array.isArray(v.findings) ? v.findings : [];
}

function eitriBlocking(r: EitriReport): string {
  const parts = [r.testsPassed === false ? 'Eitri reported failing tests.' : 'Eitri reported no passing tests.'];
  parts.push(`Tests run: ${r.testsRun?.trim() || '(none reported)'}`);
  const concerns = (r.concerns ?? []).filter(Boolean);
  if (concerns.length) parts.push(`Eitri's concerns:\n${list(concerns)}`);
  return parts.join('\n');
}

/**
 * The report for a task that has just entered awaiting_decision. Pure: built only from the task as it was before the
 * transition, the event that moves it and the reason. The orchestrator fills the events' `progress`.
 */
export function buildAgentReport(task: Task, event: TaskEvent, reason: DecisionReason): AgentReport {
  const hasRefined = !!task.refined;
  const base = { reason };
  /** The recommendation for the reasons that point at Eitri when there is a refined task for him to build. */
  const eitriOrMimir = (whenEitri: string): Pick<AgentReport, 'recommendation' | 'recommendationReason'> =>
    hasRefined
      ? { recommendation: 'eitri', recommendationReason: whenEitri }
      : { recommendation: 'mimir', recommendationReason: 'There is no refined task for Eitri to build yet, so Mímir has to produce one first.' };

  switch (reason) {
    case 'fix_cap_reached': {
      const v = (event as Extract<TaskEvent, { type: 'forseti_verdict' }>).verdict;
      const findings = findingsOf(v);
      const escalation = readEscalation(v);
      const blockers = findings.filter((f) => f.severity === 'blocker').length;
      const report: AgentReport = {
        ...base, from: 'forseti',
        happened: `Forseti reviewed Eitri's work again and it still has findings. ${v.summary}`,
        tried: [`Eitri made ${MAX_FIX_ROUNDS} fix rounds on Forseti's findings, and Forseti reviewed the work after each of them.`],
        blocking: `${findings.length} finding${findings.length === 1 ? '' : 's'} remain open${blockers ? ` (${blockers} of them blockers)` : ''}.${escalation ? '' : ' Fixability was not judged: Forseti did not say whether Eitri can still fix them.'}`,
        recommendation: 'mimir',
        recommendationReason: 'Fixability was not judged, so the task itself may be the problem: Mímir can look at whether it needs to change.',
        openFindings: findings,
      };
      if (!escalation) return report;
      // Forseti never gets to send the task to Eitri when there is no refined task for him to build.
      const recommendation = escalation.recommendation === 'eitri' && !hasRefined ? 'mimir' : escalation.recommendation;
      return { ...report, fixable: escalation.fixable, recommendation, recommendationReason: escalation.explanation };
    }

    case 're_refine': {
      const v = (event as Extract<TaskEvent, { type: 'forseti_verdict' }>).verdict;
      const findings = findingsOf(v);
      const tried = ['Eitri built the task and Forseti reviewed the result against its acceptance criteria.'];
      if (task.fixRound > 0) tried.push(`${task.fixRound} fix round${task.fixRound === 1 ? '' : 's'} had already been made.`);
      return {
        ...base, from: 'forseti',
        happened: `Forseti reviewed Eitri's work and judged that the task itself is wrong or misunderstood. ${v.summary}`,
        tried,
        blocking: 'More fixing cannot succeed while the task stays as it is: it needs to be re-refined.',
        recommendation: 'mimir',
        recommendationReason: 'Mímir has to revise the task before Eitri builds anything more.',
        openFindings: findings,
      };
    }

    case 'conflict_cap_reached': {
      // Heimdall's own check found the conflicts, so Heimdall reports; Eitri's automatic merge attempts did not clear them.
      const target = (event as Extract<TaskEvent, { type: 'merge_conflict' }>).base;
      return {
        ...base, from: 'heimdall',
        happened: `Heimdall found that the pull request still conflicts with ${target}.`,
        tried: [`Eitri made ${MAX_CONFLICT_ROUNDS} automatic attempts to merge ${target} into the branch, and the conflicts remain.`],
        blocking: `The branch conflicts with ${target} and Heimdall will not push or merge it like this.`,
        ...eitriOrMimir(`The work is on the branch, so Eitri can try the merge again, with your notes on how the conflicts should be resolved.`),
      };
    }

    case 'eitri_blocked': {
      // Eitri says the task itself cannot be built as specified, and Mímir's revisions did not fix that.
      const r = (event as Extract<TaskEvent, { type: 'eitri_finished' }>).report;
      const why = (r.blocked?.reason ?? '').trim() || (r.summary ?? '').trim() || '(no reason given)';
      const changes = (r.blocked?.suggestedChanges ?? []).map((c) => c.trim()).filter(Boolean);
      return {
        ...base, from: 'eitri',
        happened: `Eitri tried to build the task and reports that it cannot be built as specified. His reason: ${why}`,
        tried: [`The task went back to Mímir ${MAX_BLOCKED_BOUNCES} times for a revision, and Eitri still finds it unbuildable.`],
        blocking: changes.length ? `${why}\nEitri's suggested changes to the task:\n${list(changes)}` : why,
        recommendation: 'mimir',
        recommendationReason: "The task itself has to change, so Mímir should revise it with Eitri's reasons and your notes; sending it to Eitri again would hit the same wall.",
      };
    }

    case 'tests_failed': {
      const r = (event as Extract<TaskEvent, { type: 'eitri_finished' }>).report;
      return {
        ...base, from: 'eitri',
        happened: `Eitri finished building without passing tests. His last report: ${r.summary}`,
        tried: [`${MAX_TEST_RETRIES} automatic retries were made: each time Eitri was sent back to fix the tests and report again.`],
        blocking: eitriBlocking(r),
        ...eitriOrMimir("The work done so far stays on the branch, so Eitri can try again, with your notes on what has to pass."),
      };
    }

    case 'error': {
      const e = event as Extract<TaskEvent, { type: 'run_failed' }>;
      const from = agentLeft(task);
      return {
        ...base, from,
        happened: withProgress(`The ${PHASES[from]} stopped with an error: ${e.error}`, e.progress),
        tried: ['Heimdall does not retry a failed run on its own: it waits for your decision.'],
        blocking: e.error,
        ...eitriOrMimir('The error may be temporary and Eitri keeps the work done so far, so he can try again; add notes if the cause needs explaining.'),
      };
    }

    case 'interrupted': {
      const e = event as Extract<TaskEvent, { type: 'interrupted' }>;
      const from = agentLeft(task);
      return {
        ...base, from,
        happened: withProgress(`The ${PHASES[from]} was cut off because Heimdall restarted while it was running.`, e.progress),
        tried: ['Heimdall does not restart a cut-off run on its own: it waits for your decision.'],
        blocking: 'The run did not finish, so its result is missing.',
        ...eitriOrMimir('Nothing was lost but the unfinished run, so Eitri can pick the work up again.'),
      };
    }

    case 'stopped': {
      const e = event as Extract<TaskEvent, { type: 'owner_stop' }>;
      const from = agentLeft(task);
      const where = task.state === 'queued' ? "while it waited in Eitri's queue"
        : task.state === 'paused_budget' ? `while its ${PHASES[from]} was paused for the usage limit`
          : `during the ${PHASES[from]}`;
      return {
        ...base, from,
        happened: withProgress(`You stopped the task ${where}.`, e.progress),
        tried: [],
        blocking: 'Nothing is running: the task waits for you to say what happens next.',
        ...eitriOrMimir('Eitri can continue from the work done so far, with your notes if you want to steer him.'),
      };
    }
  }
}

/** What the owner is told when the task starts waiting on them: names the agent, the reason and the recommended next step. */
export function reportNotification(taskId: string, report: AgentReport): string {
  return `Task ${taskId}: ${AGENT_DISPLAY_NAMES[report.from]} needs your decision: ${reasonSentence(report)}. Recommends: ${RECOMMENDATION_SENTENCES[report.recommendation]}.`;
}

function reasonSentence(report: AgentReport): string {
  switch (report.reason) {
    case 'fix_cap_reached': return `findings remain after ${MAX_FIX_ROUNDS} fix rounds`;
    case 'conflict_cap_reached': return `merge conflicts remain after ${MAX_CONFLICT_ROUNDS} automatic attempts`;
    case 'eitri_blocked': return `Eitri cannot build the task as specified, even after ${MAX_BLOCKED_BOUNCES} revisions`;
    case 're_refine': return 'the task needs re-refinement';
    case 'tests_failed': return `tests still fail after ${MAX_TEST_RETRIES} automatic retries`;
    case 'error': return report.from === 'heimdall' ? 'the handoff failed' : 'the run failed';
    case 'interrupted': return 'the run was interrupted (Heimdall restarted)';
    case 'stopped': return 'the task was stopped';
  }
}
