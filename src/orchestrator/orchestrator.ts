import { randomUUID } from 'node:crypto';
import type { HeimdallConfig } from '../config/config.ts';
import type { TaskStore, StreamEvent } from '../tasks/taskStore.ts';
import type { Budget } from '../budget/budget.ts';
import { UNKNOWN_RESET_RETRY_MS, resetTime } from '../budget/usageLimits.ts';
import type { RateLimitSnapshot, UsageLimits } from '../budget/usageLimits.ts';
import type { GitHubClient, Issue } from '../github/githubClient.ts';
import { CI_LOG_MAX_BYTES, CI_LOG_MAX_JOBS, CI_LOG_MAX_TOTAL_BYTES, isActionsJob, isFailingCheck } from '../github/githubClient.ts';
import { branchName } from '../workspace/workspaces.ts';
import type { Workspaces } from '../workspace/workspaces.ts';
import type { AgentRunner, EmitFn, RunOutcome, RunSpec } from '../agents/runner.ts';
import { buildForsetiRun, buildMimirRun, buildEitriRun } from '../agents/definitions.ts';
import type { BuildCtx } from '../agents/definitions.ts';
import { renderInFlight } from '../agents/inFlight.ts';
import { collectInFlight } from './inFlight.ts';
import { preflight } from '../guardrails/sandbox.ts';
import { estimateUsd } from '../budget/pricing.ts';
import type { EventBus } from '../events/bus.ts';
import { holdsEitri, newTask, renderFindings, renderRefinedTask, transition } from '../tasks/stateMachine.ts';
import { MergeRefused } from '../tasks/types.ts';
import type { CiJobLog, CiReport, CiStatus, CiSummary, Effect, FailingCheck, FixContext, MergeMethod, MimirReply, Task, TaskEvent, TaskState, EitriReport, Verdict } from '../tasks/types.ts';
import { MERGE_METHODS } from '../github/githubClient.ts';
import { DEFAULT_CI_WAIT_MINUTES } from '../config/config.ts';

export type Deps = {
  cfg: HeimdallConfig; store: TaskStore; budget: Budget; usage: UsageLimits; github: GitHubClient; workspaces: Workspaces;
  runner: AgentRunner; bus: EventBus; now?: () => Date; preflight?: typeof preflight;
  /** Runs fn after ms and returns a cancel function (default: an unref'd real timer). Tests inject their own. */
  schedule?: (fn: () => void, ms: number) => () => void;
  log?: (message: string) => void;
  /** Waits between re-reads of a PR whose mergeability GitHub is still computing (default: a real timer). Tests inject a no-op. */
  sleep?: (ms: number) => Promise<void>;
};

/** What the owner is shown before confirming a merge. Never merges; `reason` says why it is not ok. */
export type MergePreview = {
  prNumber?: number; url?: string; title?: string; base?: string; head?: string;
  method?: MergeMethod; mergeableState?: string; ok: boolean; reason?: string;
  /** The owner may send the PR back to Eitri to fix: it conflicts with or is behind its base, or checks on its head fail. */
  fixable: boolean;
  /** The failing checks on the PR's head commit (empty when none, or when they could not be read: see checksError). */
  failingChecks: FailingCheck[];
  /** Set when the checks could not be read (for example a token without Checks / Commit statuses access). */
  checksError?: string;
};

// GitHub's mergeable_state values that mean the PR may be merged: unstable only has non-required checks failing or pending.
const MERGEABLE_STATES: readonly string[] = ['clean', 'has_hooks', 'unstable'];
const MERGEABILITY_RETRIES = 3;
const MERGEABILITY_DELAY_MS = 1500;

function mergeStateReason(state: string, base: string): string {
  switch (state) {
    case 'dirty': return `The PR has merge conflicts with ${base}; resolve them first`;
    case 'blocked': return 'The merge is blocked by branch protection or required checks (a required check, review or approval is missing; Forseti\'s review does not count as an approval on GitHub)';
    case 'behind': return `The PR branch is behind ${base}; update it first`;
    case 'draft': return 'The PR is a draft';
    default: return `GitHub reports the PR's mergeable state as "${state}", which Heimdall will not merge`;
  }
}

/** The latest claude.ai subscription rate-limit info any run reported for one window, and when Heimdall saw it. */
export type { RateLimitSnapshot } from '../budget/usageLimits.ts';

type Agent = RunSpec['agent'];
type RunHandle = ReturnType<AgentRunner['run']>;
type EmitEvent = Parameters<EmitFn>[0];
/** A CI wait in progress: `stopped` settles when it is cancelled, so its sleep does not outlive a Stop. */
type CiWait = { cancelled: boolean; stopped: Promise<void>; cancel: () => void };

const ciError = (e: unknown): string => {
  const status = (e as { status?: number } | null)?.status;
  const hint = status === 401 || status === 403 || status === 404 ? ' (give the token read access to Checks and Commit statuses)' : '';
  return `${message(e)}${status ? ` [${status}]` : ''}${hint}`;
};
/** Errors a retry cannot fix: the token lacks access, or the commit is unknown. */
const ciErrorIsFinal = (e: unknown): boolean => [401, 403, 404, 422].includes((e as { status?: number } | null)?.status ?? 0);

const RUNNING: readonly TaskState[] = ['refining', 'building', 'reviewing'];
// Mímir's schema requires only findings; questions default to none.
function mimirReply(structured: unknown): MimirReply {
  const r = structured as Partial<MimirReply> & Pick<MimirReply, 'findings'>;
  return { ...r, questions: r.questions ?? [] };
}

const TERMINAL: readonly TaskState[] = ['merged', 'closed', 'discarded'];
const HEIMDALL_RUN = 'heimdall';
const PROGRESS_MAX_CHARS = 500;
const FORSETI_PROMPT = "Review this pull request against the refined task's acceptance criteria.";
const FORSETI_CI_PROMPT = [
  "The CI of this pull request turned red after you approved it. Review it again, focusing on the CI failure: the failing checks and their log excerpts are in the CI results section below.",
  "Find the cause of each failing check (read the code and, where useful, reproduce the failure in the review worktree), then decide: if the cause is in the code, give verdict fix with findings that name the file and line and the concrete change; if it is an environment or infrastructure problem, say so explicitly in the summary and approve again.",
  "The refined task's acceptance criteria still apply, but the CI failure is the reason for this review.",
].join('\n\n');
/** CI is re-read this often while Heimdall waits for it to finish, and the commit counts as having no CI if nothing shows up in 2 minutes. */
const CI_POLL_MS = 20_000;
const CI_APPEAR_MS = 2 * 60_000;
/** Consecutive reads that may fail for a reason that can pass (a network blip) before the CI counts as unreadable. */
const CI_READ_RETRIES = 2;
const PR_RE_REFINED_NOTE = 'Task was re-refined; Eitri will update this PR.';
const ABANDONED_LABEL = 'heimdall:abandoned';
const VERDICT_LABEL: Record<Verdict['verdict'], string> = { approve: 'APPROVE', fix: 'FIX', re_refine: 'RE-REFINE' };

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Why a run ended with no commits: Eitri's own account of it goes to the owner's decision panel. */
function noCommitsMessage(report: EitriReport | undefined): string {
  if (!report) return 'Eitri made no commits';
  const lines = [`Eitri made no commits. Eitri's report: ${report.summary}`];
  const concerns = (report.concerns ?? []).filter(Boolean);
  if (concerns.length > 0) lines.push('Concerns:', ...concerns.map((c) => `- ${c}`));
  return lines.join('\n');
}

function prBody(task: Task): string {
  const parts = [renderRefinedTask(task.refined!)];
  const r = task.lastReport;
  if (r) {
    const files = r.filesChanged.length ? r.filesChanged.map((f) => `- ${f}`).join('\n') : '- (none)';
    const lines = [
      "## Eitri's report", r.summary, `**Files changed:**\n${files}`,
      `**Tests:** ${r.testsRun} (${r.testsPassed ? 'passed' : 'failed'})`,
    ];
    if (r.concerns.length) lines.push(`**Concerns:**\n${r.concerns.map((c) => `- ${c}`).join('\n')}`);
    parts.push(lines.join('\n\n'));
  }
  return `${parts.join('\n\n')}\n\nCloses #${task.issueNumber}`;
}

export class Orchestrator {
  private cfg: HeimdallConfig;
  private store: TaskStore;
  private budget: Budget;
  private usage: UsageLimits;
  private schedule: (fn: () => void, ms: number) => () => void;
  private cancelResume?: () => void;
  private github: GitHubClient;
  private workspaces: Workspaces;
  private runner: AgentRunner;
  private bus: EventBus;
  private now: () => Date;
  private preflight: typeof preflight;
  private log: (message: string) => void;
  private sleep: (ms: number) => Promise<void>;

  private chains = new Map<string, Promise<unknown>>();
  private runs = new Map<string, RunHandle>();
  // The newest run this process started per task, for the progress of a failure, interruption or stop (see lastProgress).
  private lastRuns = new Map<string, { agent: Agent; runId: string }>();
  private booting = false;
  // The CI wait before a task's Forseti run, running detached from the task's serialized chain.
  private ciWaits = new Map<string, CiWait>();
  private finishing = new Set<Promise<void>>();
  private shuttingDown = false;
  private defaultBranches = new Map<string, string>();
  private issueContexts = new Map<string, Issue>();
  private dispatching = false;
  private dispatchAgain = false;

  constructor(deps: Deps) {
    this.cfg = deps.cfg;
    this.store = deps.store;
    this.budget = deps.budget;
    this.usage = deps.usage;
    this.schedule = deps.schedule ?? ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return () => clearTimeout(t);
    });
    this.github = deps.github;
    this.workspaces = deps.workspaces;
    this.runner = deps.runner;
    this.bus = deps.bus;
    this.now = deps.now ?? (() => new Date());
    this.preflight = deps.preflight ?? preflight;
    this.log = deps.log ?? ((m) => console.error(`[heimdall] ${m}`));
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  // ---- public API ----

  async boot(): Promise<void> {
    this.booting = true;
    try {
      for (const t of this.store.list({ states: [...RUNNING] })) {
        await this.send(t.id, { type: 'interrupted' }).catch((e) => this.log(`boot: task ${t.id}: ${message(e)}`));
      }
    } finally {
      this.booting = false;
    }
    // Tasks paused before a restart (or by the old dollar cap, with no resumeAt) resume when they are due.
    this.scheduleResume();
    await this.dispatch();
  }

  /** opts.beforeSave runs once the task's id exists and before it is saved; if it throws, nothing is saved or run. */
  async createTask(
    args: { repo: string; prompt?: string; issueNumber?: number },
    opts: { beforeSave?: (taskId: string) => void } = {},
  ): Promise<Task> {
    const id = randomUUID();
    let source: Task['source'] = { kind: 'prompt' };
    let prompt = args.prompt;
    if (args.issueNumber !== undefined) {
      const issue = await this.github.getIssue(args.repo, args.issueNumber);
      source = { kind: 'issue', issueNumber: issue.number };
      this.issueContexts.set(id, issue);
      prompt ||= issue.body;
    }
    if (!prompt) throw new Error('createTask needs a prompt or an issue');
    const { task, effects } = newTask({ id, repo: args.repo, source, prompt, now: this.iso() });
    return this.serialize(id, async () => {
      opts.beforeSave?.(id);
      this.store.save(task, { type: 'created' });
      this.publishState(task);
      await this.execute(id, effects);
      return this.task(id);
    });
  }

  send(taskId: string, event: TaskEvent): Promise<Task> {
    return this.serialize(taskId, () => this.apply(taskId, event));
  }

  /** Read-only: what a merge would do and whether it would be allowed right now. Never merges. */
  async mergePreview(taskId: string): Promise<MergePreview> {
    return (await this.checkMerge(this.task(taskId), true)).preview;
  }

  /**
   * The owner's "Send back to fix": an approved PR that conflicts with (or is behind) its base, or whose checks fail,
   * goes back to Eitri, and Forseti reviews the result again. Nothing is trusted from the client: the PR is re-read
   * and re-checked inside the task's serialization, and the fix context comes from that read.
   * Throws MergeRefused (task stays approved) when the PR is not fixable.
   */
  fixMerge(taskId: string): Promise<Task> {
    return this.serialize(taskId, async () => {
      const task = this.task(taskId);
      const { preview } = await this.checkMerge(task, true);
      if (!preview.fixable) {
        throw new MergeRefused(preview.reason ?? 'There is nothing for Eitri to fix: the PR has no conflicts, is not behind its base and has no failing checks');
      }
      const state = preview.mergeableState;
      const fix: FixContext = {
        base: preview.base!, failingChecks: preview.failingChecks,
        ...(state === 'dirty' || state === 'behind' ? { branchState: state } : {}),
      };
      return this.apply(taskId, { type: 'owner_fix_merge', fix });
    });
  }

  /**
   * The owner's Merge: the only place Heimdall merges. Every condition is re-checked here (the preview is never
   * trusted), inside the task's serialization, and GitHub is asked to merge exactly the commit Forseti reviewed.
   * Throws MergeRefused (task stays approved) when a condition fails or GitHub refuses.
   */
  merge(taskId: string): Promise<Task> {
    return this.serialize(taskId, async () => {
      const task = this.task(taskId);
      const { preview, reviewedSha } = await this.checkMerge(task);
      if (!preview.ok) throw new MergeRefused(preview.reason ?? 'Heimdall will not merge this PR');
      const { prNumber, base, method } = preview as MergePreview & { prNumber: number; base: string; method: MergeMethod };
      let merged: { sha: string };
      try {
        merged = await this.github.mergePullRequest(task.repo, prNumber, { method, sha: reviewedSha! });
      } catch (e) {
        throw this.mergeError(prNumber, e);
      }
      const done = await this.apply(taskId, { type: 'merge_done', sha: merged.sha, method, base });
      this.emitHeimdall(taskId, { kind: 'state', payload: { taskId, message: `Eitri merged PR #${prNumber} into ${base} (${method})` } });
      return done;
    });
  }

  /** The one place that decides whether a merge may happen: the preview and the merge itself both use it. */
  private async checkMerge(task: Task, withChecks = false): Promise<{ preview: MergePreview; reviewedSha?: string }> {
    const preview: MergePreview = { ok: false, prNumber: task.prNumber, fixable: false, failingChecks: [] };
    const refuse = (reason: string) => ({ preview: { ...preview, ok: false, reason }, reviewedSha: task.reviewedSha });
    if (task.prNumber === undefined) return refuse(`The task has no PR to merge (state: ${task.state})`);
    let pr;
    let method: MergeMethod | undefined;
    try {
      pr = await this.github.prDetails(task.repo, task.prNumber);
      for (let i = 0; pr.mergeable === null && pr.state === 'open' && !pr.merged && i < MERGEABILITY_RETRIES; i++) {
        await this.sleep(MERGEABILITY_DELAY_MS);
        pr = await this.github.prDetails(task.repo, task.prNumber);
      }
      const allowed = await this.github.allowedMergeMethods(task.repo);
      method = MERGE_METHODS.find((m) => allowed.includes(m));
    } catch (e) {
      return refuse(`Could not read PR #${task.prNumber} from GitHub: ${message(e)}`);
    }
    Object.assign(preview, {
      url: pr.url, title: pr.title, base: pr.base, head: pr.headRef, method, mergeableState: pr.mergeableState,
    });

    if (task.state !== 'approved') return refuse(`The task is not approved (state: ${task.state})`);
    if (task.lastVerdict?.verdict !== 'approve') return refuse("Forseti's latest verdict is not an approval");
    if (!task.reviewedSha) {
      return refuse('Heimdall did not record which commit Forseti reviewed (the task was approved before it tracked that), so it will not merge it: merge on GitHub');
    }
    if (pr.merged) return refuse(`PR #${task.prNumber} is already merged`);
    if (pr.state !== 'open') return refuse(`PR #${task.prNumber} is closed`);
    if (pr.draft) return refuse(`PR #${task.prNumber} is a draft`);
    if (pr.headSha !== task.reviewedSha) {
      return refuse(`The PR's head moved since Forseti's review (reviewed ${task.reviewedSha.slice(0, 7)}, now ${pr.headSha.slice(0, 7)}): merge on GitHub or have it reviewed again`);
    }
    // The PR is the commit Forseti approved: from here it may be sent back to Eitri if it cannot be merged as it is.
    if (withChecks) {
      try {
        preview.failingChecks = await this.github.listFailingChecks(task.repo, pr.headSha);
      } catch (e) {
        // A token without Checks / Commit statuses access (403/404) must not break the preview: only the fix is affected.
        const status = (e as { status?: number } | null)?.status;
        preview.checksError = `The checks on ${pr.headSha.slice(0, 7)} could not be read${status ? ` (${status})` : ''}: ${message(e)}. Give the token read access to Checks and Commit statuses to see and fix failing checks.`;
      }
    }
    preview.fixable = pr.mergeableState === 'dirty' || pr.mergeableState === 'behind' || preview.failingChecks.length > 0;
    if (pr.mergeable === null) return refuse('GitHub is still checking mergeability; try again');
    if (pr.mergeable !== true || !MERGEABLE_STATES.includes(pr.mergeableState)) {
      return refuse(mergeStateReason(pr.mergeableState, pr.base));
    }
    if (!method) return refuse('The repo allows no merge method (squash, merge and rebase are all disabled), so Heimdall cannot merge it');
    return { preview: { ...preview, ok: true }, reviewedSha: task.reviewedSha };
  }

  private mergeError(prNumber: number, e: unknown): MergeRefused {
    const status = (e as { status?: number } | null)?.status;
    if (status === 403) {
      return new MergeRefused(`GitHub refused the merge of PR #${prNumber} (403): the token needs write access to Contents and Pull requests on this repo`, 403);
    }
    return new MergeRefused(`GitHub refused to merge PR #${prNumber}${status ? ` (${status})` : ''}: ${message(e)}`);
  }

  async pollPrs(): Promise<void> {
    for (const t of this.store.list()) {
      if (t.prNumber === undefined || TERMINAL.includes(t.state)) continue;
      try {
        if (t.state === 'approved') {
          await this.pollApproved(t, t.prNumber);
          continue;
        }
        const pr = await this.github.prState(t.repo, t.prNumber);
        if (pr.state === 'closed') await this.send(t.id, { type: 'pr_closed', merged: pr.merged });
      } catch (e) {
        this.log(`pollPrs: task ${t.id} PR #${t.prNumber}: ${message(e)}`);
      }
    }
  }

  /**
   * An approved task's PR: closed or merged ends the task; one that GitHub reports as conflicting (dirty) at the very
   * commit Forseti approved goes back to Eitri automatically. Unknown mergeability, other states ('behind' stays with
   * the owner) and a moved head do nothing.
   */
  private async pollApproved(t: Task, prNumber: number): Promise<void> {
    const pr = await this.github.prDetails(t.repo, prNumber);
    if (pr.state === 'closed' || pr.merged) {
      await this.send(t.id, { type: 'pr_closed', merged: pr.merged });
      return;
    }
    if (pr.state !== 'open') return;
    if (pr.mergeable !== false || pr.mergeableState !== 'dirty') {
      await this.pollApprovedCi(t, pr.headSha);
      return;
    }
    if (pr.headSha !== t.reviewedSha) {
      this.log(`pollPrs: task ${t.id} PR #${prNumber} conflicts with ${pr.base} but its head ${pr.headSha.slice(0, 7)} is not the reviewed commit ${t.reviewedSha?.slice(0, 7) ?? '(none)'}: not fixing it automatically`);
      return;
    }
    // The task may have moved on while GitHub was read: the event is rejected unless it is still approved.
    await this.send(t.id, { type: 'merge_conflict', base: pr.base });
  }

  /**
   * An approved PR whose head is still the commit Forseti reviewed: read its CI (the task's CI summary follows it). When
   * the CI is failing, no automatic CI review has run for this SHA and Eitri's slot is free, Forseti reviews the
   * failure (ci_failed). With the slot busy nothing happens and the next poll tries again. A SHA is reviewed once,
   * so a red commit Forseti approved as an environment failure is not reviewed again. A read error is logged by the caller.
   */
  private async pollApprovedCi(t: Task, headSha: string): Promise<void> {
    if (!t.reviewedSha || headSha !== t.reviewedSha) return;
    let status: CiStatus;
    try {
      status = await this.github.ciStatus(t.repo, headSha);
    } catch (e) {
      this.noteCi(t.id, { sha: headSha, state: 'unavailable', checks: [], checkedAt: this.iso(), error: ciError(e) });
      throw new Error(`could not read the CI of ${headSha.slice(0, 7)}: ${ciError(e)}`);
    }
    this.noteCi(t.id, this.ciSummary(status));
    if (status.state !== 'failing' || t.ciReviewedSha === headSha) return;
    // Checked again inside the task's serialization, with no await before the transition: the task may have moved on
    // while GitHub was read, and the slot may have been taken since.
    await this.serialize(t.id, async () => {
      const cur = this.task(t.id);
      if (cur.state !== 'approved' || cur.reviewedSha !== headSha || cur.ciReviewedSha === headSha) return;
      if (this.store.list().some((x) => holdsEitri(x.state, x.pausedFrom))) return;
      await this.apply(t.id, { type: 'ci_failed', sha: headSha });
    });
  }

  /**
   * Shutdown: abort every active run and wait until each has recorded its cost. The tasks keep
   * their running state, so the next boot marks them interrupted.
   */
  async abortAll(): Promise<void> {
    this.shuttingDown = true;
    this.cancelResume?.();
    for (const w of [...this.ciWaits.values()]) w.cancel();
    this.ciWaits.clear();
    for (const h of this.runs.values()) h.abort();
    await Promise.allSettled([...this.finishing]);
  }

  /** The latest snapshot of every window seen. In memory only: a restart forgets them until runs report again. */
  rateLimits(): RateLimitSnapshot[] {
    return this.usage.snapshots();
  }

  activeRun(taskId: string): { runId: string } | undefined {
    const h = this.runs.get(taskId);
    return h ? { runId: h.runId } : undefined;
  }

  // ---- serialization ----

  /** Run `job` after every earlier job for this task. A failed job never blocks later ones. */
  private serialize<T>(taskId: string, job: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(taskId) ?? Promise.resolve();
    const next = prev.then(job);
    const tail = next.catch(() => {});
    this.chains.set(taskId, tail);
    void tail.then(() => { if (this.chains.get(taskId) === tail) this.chains.delete(taskId); });
    return next;
  }

  /** Queue a follow-up event behind the current job (never awaited inside a chain, which would deadlock). */
  private followUp(taskId: string, event: TaskEvent, before?: () => void): void {
    const job = async () => { before?.(); return this.apply(taskId, event); };
    this.serialize(taskId, job).catch((e) => this.log(`task ${taskId}: ${event.type}: ${message(e)}`));
  }

  private async apply(taskId: string, raw: TaskEvent): Promise<Task> {
    const current = this.task(taskId);
    const event = this.withProgress(current, raw);
    // A run's progress belongs to the state it ran in: any move forgets it, except a pause that a resume or stop still reads.
    if (event.type !== 'budget_exceeded') this.lastRuns.delete(taskId);
    const { task, effects } = transition(current, event, () => this.iso());
    this.store.save(task, event);
    this.publishState(task);
    if (task.state === 'paused_budget' || event.type === 'budget_raised') this.scheduleResume();
    await this.execute(taskId, effects);
    return this.task(taskId);
  }

  /**
   * A run_failed, interrupted or owner_stop that ends a task's run carries what that run last did, so the owner's report
   * can say how far it got. Taken from the newest run of the agent whose state the task is leaving; omitted when the run
   * recorded no text or tool use.
   */
  private withProgress(task: Task, event: TaskEvent): TaskEvent {
    if (event.type !== 'run_failed' && event.type !== 'interrupted' && event.type !== 'owner_stop') return event;
    if (event.progress !== undefined) return event;
    const progress = this.lastProgress(task);
    return progress === undefined ? event : { ...event, progress };
  }

  private lastProgress(task: Task): string | undefined {
    const state = task.state === 'paused_budget' ? task.pausedFrom : task.state;
    const agent: Agent | undefined = state === 'refining' ? 'mimir' : state === 'building' ? 'eitri' : state === 'reviewing' ? 'forseti' : undefined;
    if (!agent) return undefined;
    try {
      // The run this process started for the task in its current state. After a restart there is none: the boot's
      // interruption reads the newest run of the agent, which is the one the restart cut off.
      const run = this.lastRuns.get(task.id);
      const events = run ? (run.agent === agent ? this.store.stream(task.id, { runId: run.runId }) : [])
        : this.booting ? this.store.newestRunEvents(task.id, agent) : [];
      const text = events.findLast((e) => e.kind === 'text' && typeof (e.payload as { text?: unknown } | null)?.text === 'string'
        && (e.payload as { text: string }).text.trim() !== '');
      if (text) {
        const t = (text.payload as { text: string }).text.trim();
        return t.length > PROGRESS_MAX_CHARS ? `${t.slice(0, PROGRESS_MAX_CHARS)}…` : t;
      }
      const tool = events.findLast((e) => e.kind === 'tool_use' && typeof (e.payload as { name?: unknown } | null)?.name === 'string');
      return tool ? (tool.payload as { name: string }).name : undefined;
    } catch (e) {
      this.log(`task ${task.id}: last progress: ${message(e)}`);
      return undefined;
    }
  }

  /** Forseti's verdicts on the task's current build cycle (since it was last queued), oldest first. */
  private earlierVerdicts(taskId: string): Verdict[] {
    const rows = this.store.transitions(taskId);
    const start = rows.findLastIndex((t) => t.toState === 'queued');
    return rows.slice(start + 1).flatMap((t) => {
      const v = (t.payload as { verdict?: Verdict } | undefined)?.verdict;
      return t.event === 'forseti_verdict' && v ? [v] : [];
    });
  }

  // ---- effects ----

  private async execute(taskId: string, effects: Effect[]): Promise<void> {
    for (const effect of effects) {
      switch (effect.kind) {
        case 'run_mimir': await this.startRun(taskId, 'mimir', effect.prompt); break;
        case 'run_eitri': await this.startRun(taskId, 'eitri', effect.prompt, undefined, effect.withInFlight === true); break;
        case 'run_forseti': await this.startReview(taskId, effect); break;
        case 'record_handoff':
          // On failure the follow-up run_failed takes the task out of the queue; skip enqueue/dispatch.
          if (!(await this.recordHandoff(taskId))) return;
          break;
        case 'refresh_base':
          // On failure the follow-up run_failed takes the task out of the queue; skip enqueue/dispatch.
          if (!(await this.refreshBase(taskId))) return;
          break;
        case 'prepare_eitri_workspace':
          // On failure the follow-up run_failed ends the run; skip run_eitri.
          if (!(await this.prepareEitriWorkspace(taskId))) return;
          break;
        case 'enqueue':
          this.store.enqueue(taskId, effect.front);
          this.requestDispatch();
          break;
        case 'push_and_open_pr': await this.pushAndOpenPr(taskId); break;
        case 'import_eitri_work': await this.importEitriWork(taskId); break;
        case 'post_review': await this.postReview(taskId, effect.verdict); break;
        case 'abort_run':
          this.cancelCiWait(taskId);
          this.runs.get(taskId)?.abort();
          break;
        case 'discard_cleanup': await this.discardCleanup(taskId); break;
        case 'release_eitri': this.requestDispatch(); break;
        case 'notify_owner': this.emitHeimdall(taskId, { kind: 'state', payload: { taskId, message: effect.message } }); break;
      }
    }
  }

  private async recordHandoff(taskId: string): Promise<boolean> {
    const task = this.task(taskId);
    const body = renderRefinedTask(task.refined!);
    try {
      if (task.source.kind === 'prompt' && task.issueNumber === undefined) {
        const issue = await this.github.createIssue(task.repo, task.refined!.title, body);
        this.patch(taskId, { issueNumber: issue.number });
      } else {
        await this.github.comment(task.repo, task.issueNumber!, body);
      }
    } catch (e) {
      this.followUp(taskId, { type: 'run_failed', error: `GitHub: could not record the handoff: ${message(e)}` });
      return false;
    }
    if (task.prNumber !== undefined) {
      await this.bestEffort(taskId, 'PR note', () => this.github.comment(task.repo, task.prNumber!, PR_RE_REFINED_NOTE));
    }
    return true;
  }

  /**
   * Before Eitri fixes a PR's merge: the trusted clone fetches origin and moves the task's base to the current
   * `origin/<base>`, and Eitri's workspace is rebuilt from it (at the accepted branch, with the fresh origin/<base>).
   * All of it is Heimdall's own git in the trusted clone; nothing runs inside Eitri's old workspace, which is only deleted.
   */
  private async refreshBase(taskId: string): Promise<boolean> {
    const task = this.task(taskId);
    try {
      const base = task.fixContext?.base ?? (await this.defaultBranch(task.repo));
      if (!task.branch) throw new Error('the task has no branch yet');
      await this.workspaces.refreshBase(taskId, task.repo, base);
      await this.workspaces.removeWorkspace(taskId);
      await this.workspaces.taskWorkspace(taskId, task.repo, task.branch, base);
    } catch (e) {
      this.followUp(taskId, { type: 'run_failed', error: `Could not bring the branch up to date with its base: ${message(e)}` });
      return false;
    }
    return true;
  }

  /**
   * On every dispatch of Eitri (not on fix rounds or usage-limit resumes): a task with no accepted commits beyond
   * its base moves the base to the current default branch, gets a fresh workspace and a fresh Eitri session.
   * A task with accepted work keeps its base, workspace and session.
   */
  private async prepareEitriWorkspace(taskId: string): Promise<boolean> {
    try {
      const task = this.task(taskId);
      const branch = this.ensureBranch(task);
      const rebuilt = await this.workspaces.rebuildIfNoAcceptedWork(taskId, task.repo, branch, await this.defaultBranch(task.repo));
      if (rebuilt) {
        const t = this.task(taskId);
        this.store.update({ ...t, sessions: { ...t.sessions, eitri: undefined } });
      }
    } catch (e) {
      this.followUp(taskId, { type: 'run_failed', error: `Could not prepare Eitri's workspace: ${message(e)}` });
      return false;
    }
    return true;
  }

  /**
   * A blocked run: keep Eitri's commits by importing them into the trusted clone, so the next dispatch's
   * rebuildIfNoAcceptedWork sees accepted work. Nothing is pushed. A failure (or a run without commits) is only
   * logged: it never changes the task's state.
   */
  private async importEitriWork(taskId: string): Promise<void> {
    try {
      const task = this.task(taskId);
      if (!task.branch) return;
      await this.workspaces.importEitriWork(taskId, task.branch, await this.defaultBranch(task.repo));
    } catch (e) {
      this.log(`task ${taskId}: could not keep Eitri's work of a blocked run: ${message(e)}`);
    }
  }

  private async pushAndOpenPr(taskId: string): Promise<void> {
    try {
      const task = this.task(taskId);
      const branch = task.branch!;
      const base = await this.defaultBranch(task.repo);
      // Eitri's workspace is untrusted: his HEAD is imported into the trusted clone, which alone is pushed.
      await this.workspaces.importEitriWork(taskId, branch, base);
      if (!(await this.workspaces.hasNewCommits(taskId))) {
        this.followUp(taskId, { type: 'run_failed', error: noCommitsMessage(this.task(taskId).lastReport) });
        return;
      }
      // Does the work still merge cleanly with the default branch? If not, Eitri merges it in first: nothing is pushed.
      if (await this.conflictsWithBase(taskId, base)) {
        this.followUp(taskId, { type: 'merge_conflict', base });
        return;
      }
      await this.workspaces.push(taskId, branch);
      const body = prBody(task);
      const existing = await this.github.findOpenPr(task.repo, branch);
      let prNumber: number;
      if (existing !== undefined) {
        prNumber = existing;
        await this.github.updatePrBody(task.repo, prNumber, body);
      } else {
        prNumber = await this.github.openPr(task.repo, { branch, base, title: task.refined!.title, body });
      }
      // Persist now: if a stop lands before pr_ready, discard and pollPrs still know the PR.
      this.patch(taskId, { prNumber });
      this.followUp(taskId, { type: 'pr_ready', prNumber });
    } catch (e) {
      if (this.shuttingDown) {
        // Shutdown killed git: not a failure. The task keeps its running state and the next boot marks it interrupted.
        this.log(`task ${taskId}: push interrupted by shutdown: ${message(e)}`);
        return;
      }
      // The workspace is deliberately kept so the owner can inspect or retry.
      this.followUp(taskId, { type: 'run_failed', error: message(e) });
    }
  }

  /**
   * Best effort: true only when the imported work certainly conflicts with the current `origin/<base>`. Any other
   * outcome (a failed fetch or check included) is logged and answers false, so the push and PR go ahead as before.
   * Moves no base ref: only refresh_base does, when Eitri is actually asked to merge.
   */
  private async conflictsWithBase(taskId: string, base: string): Promise<boolean> {
    if (this.shuttingDown) return false;
    try {
      await this.workspaces.fetchBase(taskId, base);
      return !(await this.workspaces.mergesCleanly(taskId, base));
    } catch (e) {
      this.log(`task ${taskId}: merge check against ${base} skipped: ${message(e)}`);
      return false;
    }
  }

  private async postReview(taskId: string, v: Verdict): Promise<void> {
    const task = this.task(taskId);
    if (task.prNumber === undefined) return;
    const body = `**Forseti's verdict: ${VERDICT_LABEL[v.verdict]}**\n\n${renderFindings(v)}`;
    await this.bestEffort(taskId, 'post review', () => this.github.postReview(task.repo, task.prNumber!, body));
  }

  private async discardCleanup(taskId: string): Promise<void> {
    const task = this.task(taskId);
    if (task.prNumber !== undefined) await this.bestEffort(taskId, 'close PR', () => this.github.closePr(task.repo, task.prNumber!));
    if (task.branch) await this.bestEffort(taskId, 'delete branch', () => this.github.deleteBranch(task.repo, task.branch!));
    await this.bestEffort(taskId, 'remove workspace', () => this.workspaces.remove(taskId));
    // Only label issues Eitri was handed at least once; discarding during first refinement leaves the issue untouched.
    if (task.issueNumber !== undefined && task.handoffCount > 0) {
      await this.bestEffort(taskId, 'label issue', () => this.github.addLabel(task.repo, task.issueNumber!, ABANDONED_LABEL));
    }
  }

  // ---- CI before a review ----

  /**
   * Forseti's run, after the CI of the commit he reviews has been read. This runs inside the task's serialization, so
   * it only starts the wait: the wait itself is detached (an owner Stop, a PR close or a shutdown cancel it), and the
   * run starts from reviewAfterCi. The task stays `reviewing`, so it keeps holding Eitri's slot meanwhile.
   */
  private async startReview(taskId: string, effect: { ciFocus?: boolean; resumed?: boolean }): Promise<void> {
    if (this.shuttingDown) return;
    this.cancelCiWait(taskId);
    let sha: string;
    try {
      sha = await this.workspaces.reviewedSha(taskId);
    } catch (e) {
      if (this.shuttingDown) {
        this.log(`task ${taskId}: review interrupted by shutdown: ${message(e)}`);
        return;
      }
      this.followUp(taskId, { type: 'run_failed', error: message(e) });
      return;
    }
    let cancel!: () => void;
    const stopped = new Promise<void>((resolve) => { cancel = resolve; });
    const wait: CiWait = { cancelled: false, stopped, cancel: () => { wait.cancelled = true; cancel(); } };
    this.ciWaits.set(taskId, wait);
    void this.reviewAfterCi(taskId, sha, wait, effect);
  }

  private cancelCiWait(taskId: string): void {
    this.ciWaits.get(taskId)?.cancel();
    this.ciWaits.delete(taskId);
  }

  private async reviewAfterCi(taskId: string, sha: string, wait: CiWait, effect: { ciFocus?: boolean; resumed?: boolean }): Promise<void> {
    let ci: CiReport;
    try {
      // A usage-limit resume reads the CI once: it never waits a second time.
      const minutes = effect.resumed ? 0 : (this.cfg.ci?.waitMinutes ?? DEFAULT_CI_WAIT_MINUTES);
      ci = await this.gatherCi(taskId, sha, wait, minutes);
    } catch (e) {
      ci = { sha, state: 'unavailable', checks: [], logs: [], logsOmitted: [], error: ciError(e) };
    }
    if (wait.cancelled) return;
    // Back in the task's chain: the task may have been stopped, closed or replaced while the wait was running.
    this.serialize(taskId, async () => {
      if (this.ciWaits.get(taskId) !== wait || wait.cancelled) return;
      this.ciWaits.delete(taskId);
      if (this.shuttingDown || this.task(taskId).state !== 'reviewing') return;
      await this.startRun(taskId, 'forseti', effect.ciFocus ? FORSETI_CI_PROMPT : FORSETI_PROMPT, ci);
    }).catch((e) => this.log(`task ${taskId}: forseti run: ${message(e)}`));
  }

  /**
   * Read the CI of `sha` until nothing is pending, for at most `minutes` (0: read once). If no check or status shows up
   * within 2 minutes, the commit has no CI. Every read updates the task's CI summary. A read that fails does not throw: the
   * report is `unavailable` with the reason, and Forseti still reviews. Stops early when `wait` is cancelled.
   */
  private async gatherCi(taskId: string, sha: string, wait: CiWait, minutes: number): Promise<CiReport> {
    const repo = this.task(taskId).repo;
    const waitMs = minutes * 60_000;
    const startedAt = this.now().getTime();
    let slept = 0;
    let failures = 0;
    let status: CiStatus;
    let timedOut = false;
    for (;;) {
      try {
        status = await this.github.ciStatus(repo, sha);
        failures = 0;
      } catch (e) {
        if (ciErrorIsFinal(e) || ++failures > CI_READ_RETRIES || wait.cancelled) {
          const error = ciError(e);
          this.log(`task ${taskId}: could not read the CI of ${sha.slice(0, 7)}: ${error}`);
          this.noteCi(taskId, { sha, state: 'unavailable', checks: [], checkedAt: this.iso(), error });
          return { sha, state: 'unavailable', checks: [], logs: [], logsOmitted: [], error };
        }
        await this.ciPause(wait, CI_POLL_MS);
        slept += CI_POLL_MS;
        continue;
      }
      if (wait.cancelled) return { sha, state: status.state, checks: status.checks, logs: [], logsOmitted: [] };
      if (status.state === 'passing' || status.state === 'failing') break;
      const elapsed = Math.max(slept, this.now().getTime() - startedAt);
      const limit = status.state === 'none' ? Math.min(CI_APPEAR_MS, waitMs) : waitMs;
      if (elapsed >= limit) {
        timedOut = status.state === 'pending' && minutes > 0;
        break;
      }
      this.noteCi(taskId, this.ciSummary(status));
      const delay = Math.min(CI_POLL_MS, limit - elapsed);
      await this.ciPause(wait, delay);
      slept += delay;
      if (wait.cancelled) return { sha, state: status.state, checks: status.checks, logs: [], logsOmitted: [] };
    }
    this.noteCi(taskId, this.ciSummary(status, timedOut));
    const { logs, logsOmitted } = await this.failingLogs(repo, status, wait);
    return { sha, state: status.state, checks: status.checks, logs, logsOmitted, ...(timedOut ? { timedOut, waitedMinutes: minutes } : {}) };
  }

  private async ciPause(wait: CiWait, ms: number): Promise<void> {
    await Promise.race([this.sleep(ms), wait.stopped]);
  }

  /** The log tails of the failing checks, within the per-review limits (5 Actions jobs, 64 KB). */
  private async failingLogs(repo: string, status: CiStatus, wait: CiWait): Promise<{ logs: CiReport['logs']; logsOmitted: string[] }> {
    const logs: CiReport['logs'] = [];
    const logsOmitted: string[] = [];
    let jobs = 0;
    let bytes = 0;
    for (const c of status.checks.filter(isFailingCheck)) {
      if (wait.cancelled) break;
      if (isActionsJob(c) && (jobs >= CI_LOG_MAX_JOBS || bytes >= CI_LOG_MAX_TOTAL_BYTES)) {
        logsOmitted.push(c.name);
        continue;
      }
      if (isActionsJob(c)) jobs++;
      let log: CiJobLog;
      try {
        log = await this.github.ciJobLog(repo, c, { maxBytes: Math.min(CI_LOG_MAX_BYTES, CI_LOG_MAX_TOTAL_BYTES - bytes) });
      } catch (e) {
        log = { available: false, reason: message(e) };
      }
      if (log.available) bytes += Buffer.byteLength(log.text);
      logs.push({ name: c.name, log });
    }
    return { logs, logsOmitted };
  }

  private ciSummary(status: CiStatus, timedOut = false): CiSummary {
    return {
      sha: status.sha, state: status.state, checkedAt: this.iso(),
      checks: status.checks.map((c) => ({ name: c.name, conclusion: c.conclusion ?? null })),
      ...(timedOut ? { timedOut } : {}),
    };
  }

  /** Store the CI summary on the task (no logs), and tell the UI when it changed. Never throws. */
  private noteCi(taskId: string, ci: CiSummary): void {
    try {
      const t = this.task(taskId);
      const { checkedAt: _a, ...next } = ci;
      const { checkedAt: _b, ...prev } = t.ci ?? ({} as CiSummary);
      this.store.update({ ...t, ci });
      if (JSON.stringify(prev) !== JSON.stringify(next)) this.publishState(this.task(taskId));
    } catch (e) {
      this.log(`task ${taskId}: could not store the CI summary: ${message(e)}`);
    }
  }

  // ---- runs ----

  private async startRun(taskId: string, agent: Agent, prompt: string, ci?: CiReport, withInFlight = false): Promise<void> {
    // Shutting down: start nothing new. The task keeps its running state and boot marks it interrupted.
    if (this.shuttingDown) return;
    let cleanup: (() => Promise<void>) | undefined;
    try {
      if (agent === 'eitri') {
        const pf = this.preflight();
        if (!pf.ok) {
          this.followUp(taskId, { type: 'run_failed', error: `Sandbox unavailable: install ${pf.missing.join(', ')}` });
          return;
        }
      }
      // The usage window is the only limit: while it rejects, the run waits for its reset with its prompt.
      const blocked = this.usage.blockedUntil(this.now());
      if (blocked) {
        this.followUp(taskId, { type: 'budget_exceeded', resumeAt: blocked.toISOString(), unstartedPrompt: prompt });
        return;
      }
      const stream = this.runStream(taskId, agent);
      const task = this.task(taskId);
      const ctx = (cwd: string, t: Task = task): BuildCtx => ({
        task: t, cfg: this.cfg, cwd, tmpDir: this.workspaces.tmpDir(taskId),
        prompt, onBlocked: ({ tool, reason }) => stream.emit({ kind: 'blocked', payload: { tool, reason } }),
      });

      let spec: RunSpec;
      if (agent === 'mimir') {
        const inFlight = task.sessions.mimir ? '' : await this.inFlightSection(task);
        spec = buildMimirRun({ ...ctx(await this.workspaces.mirrorFor(task.repo)), ...(await this.mimirContext(task)), inFlight });
      } else if (agent === 'eitri') {
        const cwd = await this.eitriWorkspace(task);
        const current = this.task(taskId);
        spec = buildEitriRun({ ...ctx(cwd, current), inFlight: withInFlight ? await this.inFlightSection(current) : '' });
      } else {
        // Remember exactly which commit Forseti reviews: the owner's Merge is allowed only while the PR is still at it.
        this.patch(taskId, { reviewedSha: await this.workspaces.reviewedSha(taskId) });
        const review = await this.workspaces.reviewWorktree(taskId);
        cleanup = () => this.workspaces.removeReviewWorktree(taskId, review.path);
        const diff = await this.workspaces.reviewDiff(taskId);
        // The worktree's git data lives in the trusted clone's .git: Forseti's sandboxed git may read it, never write it.
        // Every review starts a fresh Forseti session.
        spec = buildForsetiRun({
          ...ctx(review.path, { ...task, sessions: { ...task.sessions, forseti: undefined } }), diff, readPaths: [review.gitDir],
          earlierVerdicts: this.earlierVerdicts(taskId),
          ...(ci ? { ci } : {}),
          inFlight: await this.inFlightSection(task),
        });
      }

      // abortAll may have started while the workspace was being prepared: start nothing new.
      if (this.shuttingDown) {
        if (cleanup) await cleanup().catch(() => {});
        return;
      }

      const emit: EmitFn = (ev) => {
        if (ev.kind === 'state') this.persistInitSession(taskId, agent, ev.payload);
        if (ev.kind === 'rate_limit') this.usage.note(ev.payload, this.iso());
        stream.emit(ev);
      };
      const handle = this.runner.run(spec, emit);
      stream.started(handle.runId);
      this.runs.set(taskId, handle);
      this.lastRuns.set(taskId, { agent, runId: handle.runId });
      const after = cleanup;
      cleanup = undefined;
      const finished = handle.done
        .then((outcome) => this.finishRun(taskId, agent, prompt, handle, outcome, after))
        .catch((e) => this.log(`task ${taskId}: ${agent} run: ${message(e)}`));
      this.finishing.add(finished);
      void finished.finally(() => this.finishing.delete(finished));
    } catch (e) {
      if (cleanup) await cleanup().catch(() => {});
      if (this.shuttingDown) {
        // Shutdown killed git: not a failure. The task keeps its running state and the next boot marks it interrupted.
        this.log(`task ${taskId}: ${agent} run interrupted by shutdown: ${message(e)}`);
        return;
      }
      this.followUp(taskId, { type: 'run_failed', error: message(e) });
    }
  }

  private async finishRun(
    taskId: string, agent: Agent, prompt: string, handle: RunHandle, outcome: RunOutcome, cleanup?: () => Promise<void>,
  ): Promise<void> {
    // A run that was replaced (stopped, then a new run started) still costs money, but its
    // outcome no longer speaks for the task.
    const current = this.runs.get(taskId) === handle;
    if (current) this.runs.delete(taskId);
    if (cleanup) await cleanup().catch((e) => this.log(`task ${taskId}: cleanup: ${message(e)}`));
    this.recordCost(taskId, agent, handle.runId, outcome);
    if (!current) {
      this.log(`task ${taskId}: ignoring the ${outcome.status} outcome of superseded ${agent} run ${handle.runId}`);
      return;
    }
    switch (outcome.status) {
      case 'success': {
        const sessionId = outcome.sessionId;
        const event: TaskEvent =
          agent === 'mimir' ? { type: 'mimir_replied', reply: mimirReply(outcome.structured), sessionId }
          : agent === 'eitri' ? { type: 'eitri_finished', report: outcome.structured as EitriReport, sessionId }
          : { type: 'forseti_verdict', verdict: outcome.structured as Verdict, sessionId };
        this.followUp(taskId, event);
        break;
      }
      case 'limited': {
        // The usage window ran out mid-run: pause until it resets. With a session the resume continues it;
        // a run cut off before its session began is resent with its own prompt.
        const now = this.now().getTime();
        const resumeAt = new Date(resetTime(outcome.resetsAt) ?? this.usage.blockedUntil(this.now())?.getTime() ?? now + UNKNOWN_RESET_RETRY_MS);
        const sessionId = outcome.sessionId;
        this.followUp(taskId, { type: 'budget_exceeded', resumeAt: resumeAt.toISOString(), ...(sessionId ? {} : { unstartedPrompt: prompt }) }, () => {
          if (!sessionId) return;
          const t = this.task(taskId);
          this.store.update({ ...t, sessions: { ...t.sessions, [agent]: sessionId } });
        });
        break;
      }
      case 'error':
        this.followUp(taskId, { type: 'run_failed', error: outcome.error });
        break;
      case 'aborted':
        break; // the stop or PR close already transitioned the task
    }
  }

  /**
   * Save the session id from a run's init event right away (not only when the run finishes), so a
   * first run cut off by a crash or restart resumes its conversation. Forseti starts fresh every review.
   */
  private persistInitSession(taskId: string, agent: Agent, payload: unknown): void {
    if (agent === 'forseti' || typeof payload !== 'object' || payload === null) return;
    const { sessionId, subagent } = payload as { sessionId?: unknown; subagent?: unknown };
    if (typeof sessionId !== 'string' || !sessionId || subagent === true) return;
    const t = this.task(taskId);
    if (t.sessions[agent] !== sessionId) this.store.update({ ...t, sessions: { ...t.sessions, [agent]: sessionId } });
  }

  /** Arm one timer for the earliest paused task that is due to be resent; a task without resumeAt is due now. */
  private scheduleResume(): void {
    this.cancelResume?.();
    this.cancelResume = undefined;
    if (this.shuttingDown) return;
    const paused = this.store.list({ states: ['paused_budget'] });
    if (paused.length === 0) return;
    const due = Math.min(...paused.map((t) => (t.resumeAt ? Date.parse(t.resumeAt) : 0)));
    this.cancelResume = this.schedule(() => void this.resumeDue(), Math.max(0, due - this.now().getTime()));
  }

  /** Resend every paused task whose usage window has reset. */
  private async resumeDue(): Promise<void> {
    this.cancelResume = undefined;
    if (this.shuttingDown) return;
    const now = this.now().getTime();
    for (const t of this.store.list({ states: ['paused_budget'] })) {
      if (t.resumeAt && Date.parse(t.resumeAt) > now) continue;
      await this.send(t.id, { type: 'budget_raised' }).catch((e) => this.log(`resume: task ${t.id}: ${message(e)}`));
    }
    this.scheduleResume();
  }

  private recordCost(taskId: string, agent: Agent, runId: string, outcome: RunOutcome): void {
    const sessionId = outcome.sessionId ?? runId;
    const usage = outcome.status === 'aborted' || outcome.status === 'error' || outcome.status === 'limited' ? outcome.usage : undefined;
    if (!usage) {
      this.budget.recordRun({ taskId, runId, agent, sessionId, totalCostUsd: outcome.totalCostUsd });
      return;
    }
    // The SDK reported no cost for this run: charge a conservative estimate from the tokens seen.
    const usd = estimateUsd(usage);
    this.budget.recordEstimate({ taskId, runId, agent, sessionId, usd });
    this.record({ taskId, runId, agent, ts: this.iso(), kind: 'result', payload: { subtype: 'estimated', total_cost_usd: usd, estimated: true } });
  }

  /** Stream sink for one run. Events emitted before the runner hands back its runId are buffered. */
  private runStream(taskId: string, agent: Agent): { emit: EmitFn; started: (runId: string) => void } {
    let runId: string | undefined;
    const pending: EmitEvent[] = [];
    const record = (ev: EmitEvent) => this.record({ taskId, runId: runId!, agent, ts: this.iso(), kind: ev.kind, payload: ev.payload });
    return {
      emit: (ev) => { if (runId === undefined) pending.push(ev); else record(ev); },
      started: (id) => { runId = id; for (const ev of pending.splice(0)) record(ev); },
    };
  }

  /** The rendered "Other work in progress" section for a run of `task`; '' when there is none or it could not be gathered. */
  private async inFlightSection(task: Task): Promise<string> {
    try {
      const base = await this.defaultBranch(task.repo);
      const items = await collectInFlight({ github: this.github, store: this.store, task, base, log: (m) => this.log(m) });
      return renderInFlight(task.repo, items);
    } catch (e) {
      this.log(`task ${task.id}: in-flight work: ${message(e)}`);
      return '';
    }
  }

  private async mimirContext(task: Task): Promise<{ issueContext?: string; openIssueTitles: string[] }> {
    if (task.sessions.mimir) return { openIssueTitles: [] };
    let issueContext: string | undefined;
    if (task.source.kind === 'issue') {
      const issue = this.issueContexts.get(task.id) ?? (await this.github.getIssue(task.repo, task.source.issueNumber));
      this.issueContexts.delete(task.id);
      issueContext = `#${issue.number} ${issue.title}\n\n${issue.body}`;
    }
    let openIssueTitles: string[] = [];
    try {
      openIssueTitles = (await this.github.listOpenIssues(task.repo)).map((i) => `#${i.number} ${i.title}`);
    } catch (e) {
      this.log(`task ${task.id}: listOpenIssues: ${message(e)}`);
    }
    return { issueContext, openIssueTitles };
  }

  /** The task's branch; computed from its issue and refined title and persisted when it has none yet. */
  private ensureBranch(task: Task): string {
    if (task.branch) return task.branch;
    if (task.issueNumber === undefined || !task.refined) throw new Error('Eitri needs an issue number and a refined task');
    const branch = branchName(task.issueNumber, task.refined.title);
    this.patch(task.id, { branch });
    return branch;
  }

  private async eitriWorkspace(task: Task): Promise<string> {
    const branch = this.ensureBranch(task);
    return this.workspaces.taskWorkspace(task.id, task.repo, branch, await this.defaultBranch(task.repo));
  }

  // ---- Eitri slot ----

  private requestDispatch(): void {
    void this.dispatch().catch((e) => this.log(`dispatch: ${message(e)}`));
  }

  /** Give Eitri the next queued task when nobody holds him. Re-entrant calls coalesce into one more pass. */
  private async dispatch(): Promise<void> {
    if (this.dispatching) {
      this.dispatchAgain = true;
      return;
    }
    this.dispatching = true;
    try {
      do {
        this.dispatchAgain = false;
        const busy = this.store.list().some((t) => holdsEitri(t.state, t.pausedFrom));
        const next = busy ? undefined : this.store.nextQueued();
        if (next) await this.dispatchTo(next.id);
      } while (this.dispatchAgain);
    } finally {
      this.dispatching = false;
    }
  }

  /** A queue head Eitri cannot start leaves the queue as an error, so it never blocks the tasks behind it. */
  private async dispatchTo(taskId: string): Promise<void> {
    try {
      await this.send(taskId, { type: 'eitri_dispatched' });
    } catch (e) {
      this.log(`dispatch: task ${taskId}: ${message(e)}`);
      await this.send(taskId, { type: 'run_failed', error: `Could not start Eitri: ${message(e)}` })
        .catch((e2) => this.log(`dispatch: task ${taskId}: run_failed: ${message(e2)}`));
    }
  }

  // ---- helpers ----

  private task(id: string): Task {
    const t = this.store.get(id);
    if (!t) throw new Error(`unknown task ${id}`);
    return t;
  }

  private patch(id: string, changes: Partial<Task>): void {
    this.store.update({ ...this.task(id), ...changes });
  }

  private async defaultBranch(repo: string): Promise<string> {
    let b = this.defaultBranches.get(repo);
    if (b === undefined) {
      b = await this.github.defaultBranch(repo);
      this.defaultBranches.set(repo, b);
    }
    return b;
  }

  private async bestEffort(taskId: string, what: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      this.log(`task ${taskId}: ${what}: ${message(e)}`);
      this.emitHeimdall(taskId, { kind: 'error', payload: { taskId, message: `${what} failed: ${message(e)}` } });
    }
  }

  private iso(): string {
    return this.now().toISOString();
  }

  private record(ev: Omit<StreamEvent, 'seq'>): void {
    this.bus.publish(this.store.appendStream(ev));
  }

  private emitHeimdall(taskId: string, ev: EmitEvent): void {
    this.record({ taskId, runId: HEIMDALL_RUN, agent: 'heimdall', ts: this.iso(), kind: ev.kind, payload: ev.payload });
  }

  private publishState(task: Task): void {
    this.emitHeimdall(task.id, { kind: 'state', payload: { state: task.state, taskId: task.id } });
  }
}
