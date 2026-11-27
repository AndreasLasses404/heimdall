import type { TaskWithSpend } from '../../web/src/api.ts';

export const mkTask = (id: string, extra: Partial<TaskWithSpend> = {}): TaskWithSpend => ({
  id, repo: 'o/r', state: 'queued', source: { kind: 'prompt' }, fixRound: 0, sessions: {}, handoffCount: 0,
  conversation: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', spend: 0, ...extra,
});
