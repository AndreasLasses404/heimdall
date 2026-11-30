import type { Task, TaskEvent, TransitionWithPayload } from '../../src/tasks/types.ts';
import type { DialogueEntry } from '../../src/tasks/dialogue.ts';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';
import type { Issue, OpenPr } from '../../src/github/githubClient.ts';
import type { PrReview } from '../../src/reviews/prReviewStore.ts';
import type { AuthMode, HeimdallConfig } from '../../src/config/config.ts';
import type { MergePreview, RateLimitSnapshot } from '../../src/orchestrator/orchestrator.ts';
import type { Card } from '../../src/well/types.ts';
import type { Board, BoardItem, BoardQuery } from '../../src/well/board.ts';

export type ReviewWithSpend = PrReview & { spend: number; spendEstimated?: boolean };
/** The latest standalone review of a PR, as the PR list summarises it. */
export type PrReviewSummary = Pick<PrReview, 'id' | 'state' | 'verdict' | 'reviewedSha'>;
/** An open PR from /api/repos/:owner/:name/pulls. `taskId`/`heimdall`: it belongs to a Heimdall task. */
export type PullRequest = Omit<OpenPr, 'body'> & { taskId?: string; heimdall?: boolean; review?: PrReviewSummary };
export type TaskWithSpend =Task & { spend: number; spendEstimated?: boolean };
export type Transition = TransitionWithPayload;
export type TaskDetail = TaskWithSpend & { transitions: Transition[]; auth: AuthMode };
export type SpendSummary = {
  todayUsd: number; monthUsd: number; caps: { taskUsd: number; dailyUsd: number };
  auth: AuthMode; rateLimits: RateLimitSnapshot[];
};
export type Settings = Pick<HeimdallConfig, 'port' | 'auth' | 'agents' | 'budgets' | 'network'> & { restartRequired?: boolean };
export type SettingsUpdate = Omit<Settings, 'port' | 'restartRequired'> & { githubToken?: string };
export type { MergePreview, Task, TaskEvent, DialogueEntry, StreamEvent, Issue, AuthMode, RateLimitSnapshot, Card, Board, BoardItem, BoardQuery };
export type CardPatch = { title?: string; notes?: string; before?: string; after?: string };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `${method} ${path} failed (${res.status})`);
  return data as T;
}

const enc = encodeURIComponent;
const query = (q: Record<string, string | number | undefined>): string => {
  const parts = Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => `${enc(k)}=${enc(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};

export const api = {
  /** The repos the GitHub token can reach; `fresh` asks GitHub again instead of using the cached list. */
  repos: (q: { fresh?: boolean } = {}) => call<string[]>('GET', `/api/repos${q.fresh ? '?fresh=1' : ''}`),
  issues: (repo: string) => call<Issue[]>('GET', `/api/repos/${repo.split('/').map(enc).join('/')}/issues`),
  // One page of tasks, newest first (the server pages /api/tasks). `active` keeps only non-terminal tasks.
  taskPage: (q: { limit?: number; cursor?: string; active?: boolean } = {}) =>
    call<{ items: TaskWithSpend[]; nextCursor?: string }>('GET', `/api/tasks${query({ ...q, active: q.active ? 1 : undefined })}`),
  task: (id: string) => call<TaskDetail>('GET', `/api/tasks/${enc(id)}`),
  dialogue: (id: string) => call<DialogueEntry[]>('GET', `/api/tasks/${enc(id)}/dialogue`),
  stream: (id: string) => call<StreamEvent[]>('GET', `/api/tasks/${enc(id)}/stream`),
  createTask: (b: { repo: string; prompt?: string; issueNumber?: number } | { cardId: string }) => call<Task>('POST', '/api/tasks', b),
  board: (q: BoardQuery = {}) => call<Board>('GET', `/api/board${query(q)}`),
  addCard: (b: { repo: string; title: string; notes?: string }) => call<Card>('POST', '/api/cards', b),
  updateCard: (id: string, patch: CardPatch) => call<Card>('PATCH', `/api/cards/${enc(id)}`, patch),
  deleteCard: (id: string) => call<unknown>('DELETE', `/api/cards/${enc(id)}`),
  message: (id: string, text: string) => call<Task>('POST', `/api/tasks/${enc(id)}/message`, { text }),
  handoff: (id: string) => call<Task>('POST', `/api/tasks/${enc(id)}/handoff`, {}),
  decide: (id: string, choice: 'saga' | 'thor' | 'discard', notes?: string) =>
    call<Task>('POST', `/api/tasks/${enc(id)}/decision`, { choice, notes }),
  mergePreview: (id: string) => call<MergePreview>('GET', `/api/tasks/${enc(id)}/merge`),
  merge: (id: string) => call<Task>('POST', `/api/tasks/${enc(id)}/merge`, {}),
  stop: (id: string) => call<Task>('POST', `/api/tasks/${enc(id)}/stop`, {}),
  raiseBudget: (id: string, extraUsd: number) => call<Task>('POST', `/api/tasks/${enc(id)}/budget`, { extraUsd }),
  queue: () => call<Task[]>('GET', '/api/queue'),
  reorder: (taskIds: string[]) => call<Task[]>('POST', '/api/queue/reorder', { taskIds }),
  spend: () => call<SpendSummary>('GET', '/api/spend'),
  raiseDaily: (extraUsd: number) => call<SpendSummary>('POST', '/api/spend/raise-daily', { extraUsd }),
  // Open PRs of a configured repo, and read-only standalone Forseti reviews of them.
  pulls: (repo: string) => call<PullRequest[]>('GET', `/api/repos/${repo.split('/').map(enc).join('/')}/pulls`),
  reviews: () => call<ReviewWithSpend[]>('GET', '/api/reviews'),
  review: (id: string) => call<ReviewWithSpend>('GET', `/api/reviews/${enc(id)}`),
  reviewStream: (id: string) => call<StreamEvent[]>('GET', `/api/reviews/${enc(id)}/stream`),
  startReview: (repo: string, prNumber: number) => call<ReviewWithSpend>('POST', '/api/reviews', { repo, prNumber }),
  stopReview: (id: string) => call<ReviewWithSpend>('POST', `/api/reviews/${enc(id)}/stop`, {}),
  settings: () => call<Settings>('GET', '/api/settings'),
  saveSettings: (s: SettingsUpdate) => call<Settings>('PUT', '/api/settings', s),
};
