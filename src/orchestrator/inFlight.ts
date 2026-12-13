import type { GitHubClient } from '../github/githubClient.ts';
import type { TaskStore } from '../tasks/taskStore.ts';
import type { Task, TaskState } from '../tasks/types.ts';
import {
  MAX_IN_FLIGHT_ENTRIES, MAX_IN_FLIGHT_FILES, oneLineTitle, type InFlightItem, type InFlightPr, type InFlightTask,
} from '../agents/inFlight.ts';

const ACTIVE_STATES: TaskState[] = [
  'refining', 'refinement_review', 'queued', 'building', 'reviewing', 'awaiting_decision', 'paused_budget', 'approved',
];

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function taskTitle(t: Task): string {
  if (t.refined?.title) return t.refined.title;
  const first = t.conversation.find((c) => c.role === 'owner');
  return oneLineTitle(first && first.role === 'owner' ? first.text : '') || '(untitled task)';
}

/**
 * The repo's other work in progress: open PRs against `base` (minus the task's own PR and branch) and the repo's other
 * active Heimdall tasks. Best-effort: a failing GitHub call leaves out what it would have added and never throws.
 * Only Heimdall's own GitHubClient is used; the file lists come from GitHub, never from a workspace.
 */
export async function collectInFlight(args: {
  github: GitHubClient; store: TaskStore; task: Task; base: string; log: (message: string) => void;
}): Promise<InFlightItem[]> {
  const { github, store, task, base, log } = args;

  let others: Task[] = [];
  try {
    others = store.list({ states: ACTIVE_STATES }).filter((t) => t.repo === task.repo && t.id !== task.id);
  } catch (e) {
    log(`task ${task.id}: in-flight tasks: ${message(e)}`);
  }

  let open: Awaited<ReturnType<GitHubClient['listOpenPrs']>> = [];
  try {
    open = await github.listOpenPrs(task.repo);
  } catch (e) {
    log(`task ${task.id}: listOpenPrs: ${message(e)}`);
  }

  const heimdallPrs = new Set(others.flatMap((t) => (t.prNumber !== undefined ? [t.prNumber] : [])));
  const openNumbers = new Set(open.map((p) => p.number));
  const chosen = open
    .filter((p) => p.base === base && p.number !== task.prNumber && (task.branch === undefined || p.headRef !== task.branch))
    .sort((a, b) => b.number - a.number)
    .slice(0, MAX_IN_FLIGHT_ENTRIES);

  // A task whose PR is open is folded into that PR's entry (or left out with it); the others are listed without files.
  const taskEntries: InFlightTask[] = others
    .filter((t) => t.prNumber === undefined || !openNumbers.has(t.prNumber))
    .map((t) => ({ kind: 'task', title: taskTitle(t), state: t.state, ...(t.branch ? { branch: t.branch } : {}) }));

  const prs: InFlightPr[] = await Promise.all(chosen.map(async (p): Promise<InFlightPr> => {
    const pr: InFlightPr = {
      kind: 'pr', number: p.number, title: p.title, branch: p.headRef, draft: p.draft, fork: p.isFork, heimdall: heimdallPrs.has(p.number),
    };
    try {
      const { files, total } = await github.listPrFiles(task.repo, p.number, MAX_IN_FLIGHT_FILES);
      return { ...pr, files, totalFiles: total };
    } catch (e) {
      log(`task ${task.id}: listPrFiles #${p.number}: ${message(e)}`);
      return pr;
    }
  }));

  return [...prs, ...taskEntries].slice(0, MAX_IN_FLIGHT_ENTRIES);
}
