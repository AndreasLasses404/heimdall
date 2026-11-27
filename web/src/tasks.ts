import type { TaskWithSpend } from './api.ts';

export const taskLabel = (t: TaskWithSpend): string => t.refined?.title ?? (t.issueNumber ? `${t.repo}#${t.issueNumber}` : t.repo);

/** Queued tasks in the order Thor will take them. */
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
