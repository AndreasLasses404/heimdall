import type { SpendSummary, Task, TaskWithSpend } from './api.ts';
import { usd } from './components/CostBadge.tsx';

/** The sentence for each reason a task is waiting on the owner's decision. Shared by DecisionPanel and Home's 'Needs you' panel. */
export const DECISION_HEADINGS: Record<NonNullable<Task['decisionReason']>, string> = {
  fix_cap_reached: 'Forseti escalated: findings remain after 2 fix rounds',
  re_refine: 'Forseti escalated: the task needs re-refinement',
  stopped: 'You stopped this task',
  error: 'The run failed',
  interrupted: 'The run was interrupted (Heimdall restarted)',
};

/** The sentence for a known decision reason; undefined for a missing or unknown one. */
export function decisionSentence(reason: string | undefined): string | undefined {
  return reason !== undefined && Object.hasOwn(DECISION_HEADINGS, reason) ? DECISION_HEADINGS[reason as keyof typeof DECISION_HEADINGS] : undefined;
}

/**
 * Why a task needs the owner, derived on the client from what GET /api/tasks returns.
 * `spend` is the spend summary; until it has loaded a paused_budget task reads 'Paused: budget reached'.
 */
export function needsYouReason(task: TaskWithSpend, spend?: SpendSummary): string {
  switch (task.state) {
    case 'refinement_review': {
      const saga = [...task.conversation].reverse().find((e) => e.role === 'saga');
      const reply = saga?.role === 'saga' ? saga.reply : undefined;
      const questions = reply?.questions?.length ?? 0;
      if (questions > 0) return `Saga has ${questions} open ${questions === 1 ? 'question' : 'questions'}`;
      return reply?.refinedTask ? 'Ready to hand to Thor' : 'Saga advises against this task';
    }
    case 'awaiting_decision':
      return decisionSentence(task.decisionReason) ?? 'Waiting for your decision';
    case 'paused_budget':
      if (!spend) return 'Paused: budget reached';
      return task.spend >= spend.caps.taskUsd ? `Hit the ${usd(spend.caps.taskUsd)} task budget` : `Hit the ${usd(spend.caps.dailyUsd)} daily cap`;
    default:
      return '';
  }
}
