import type { Task, TaskWithSpend } from './api.ts';

/** The sentence for each reason a task is waiting on the owner's decision. Shared by DecisionPanel and Home's 'Needs you' panel. */
export const DECISION_HEADINGS: Record<NonNullable<Task['decisionReason']>, string> = {
  fix_cap_reached: 'Forseti escalated: findings remain after 2 fix rounds',
  conflict_cap_reached: 'Merge conflicts with main remain after 2 automatic attempts',
  re_refine: 'Forseti escalated: the task needs re-refinement',
  stopped: 'You stopped this task',
  error: 'The run failed',
  interrupted: 'The run was interrupted (Heimdall restarted)',
  tests_failed: "Eitri's tests still fail after 2 automatic retries",
  eitri_blocked: "Eitri can't build the task as specified, even after 2 revisions",
};

/** The sentence for a known decision reason; undefined for a missing or unknown one. */
export function decisionSentence(reason: string | undefined): string | undefined {
  return reason !== undefined && Object.hasOwn(DECISION_HEADINGS, reason) ? DECISION_HEADINGS[reason as keyof typeof DECISION_HEADINGS] : undefined;
}

/** Why a task needs the owner, derived on the client from what GET /api/tasks returns. */
export function needsYouReason(task: TaskWithSpend): string {
  switch (task.state) {
    case 'refinement_review': {
      const mimir = [...task.conversation].reverse().find((e) => e.role === 'mimir');
      const reply = mimir?.role === 'mimir' ? mimir.reply : undefined;
      const questions = reply?.questions?.length ?? 0;
      if (questions > 0) return `Mímir has ${questions} open ${questions === 1 ? 'question' : 'questions'}`;
      return reply?.refinedTask ? 'Ready to hand to Eitri' : 'Mímir advises against this task';
    }
    case 'awaiting_decision':
      return decisionSentence(task.decisionReason) ?? 'Waiting for your decision';
    default:
      return '';
  }
}
