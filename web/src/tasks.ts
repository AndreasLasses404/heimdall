import type { TaskWithSpend } from './api.ts';
import type { AgentName } from '../../src/config/defaults.ts';

export const taskLabel = (t: TaskWithSpend): string => t.refined?.title ?? (t.issueNumber ? `${t.repo}#${t.issueNumber}` : t.repo);

/** Queued tasks in the order Eitri will take them. */
export const queueOf = (tasks: TaskWithSpend[]): TaskWithSpend[] =>
  tasks.filter((t) => t.state === 'queued').sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0));

export const newestFirst = (tasks: TaskWithSpend[]): TaskWithSpend[] =>
  [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const secs = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (Number.isNaN(secs)) return '';
  if (secs < 60) return 'just now';
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)} h ago`;
  return `${Math.floor(secs / 86400)} d ago`;
}

/** States where the owner has to act. Home's 'Needs you' panel lists them and All tasks fills their badge in gold. */
export const NEEDS_YOU_STATES: ReadonlySet<string> = new Set(['refinement_review', 'awaiting_decision']);

/** What a task paused by the usage window says: when it resumes by itself, if Heimdall knows. */
export function pausedSentence(resumeAt: string | undefined): string {
  const at = resumeAt ? new Date(resumeAt) : undefined;
  return at && !Number.isNaN(at.getTime())
    ? `The usage window is used up. This task resumes by itself when it resets, at ${at.toLocaleString()}.`
    : 'The usage window is used up. This task resumes by itself when it resets.';
}

/** The agent at work in each running state. */
export const RUNNING_AGENT: Readonly<Record<string, AgentName>> = { refining: 'mimir', building: 'eitri', reviewing: 'forseti' };

/** The happy path of a task, in order: the steps of the mini lifecycle track on Home. */
export const LIFECYCLE_STEPS = ['refining', 'refinement_review', 'queued', 'building', 'reviewing', 'approved', 'merged'] as const;
