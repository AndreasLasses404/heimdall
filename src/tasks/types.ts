export type TaskState =
  | 'refining'            // Mímir is running
  | 'refinement_review'   // Mímir replied; owner's turn
  | 'queued'              // handed off, waiting for Eitri
  | 'building'            // Eitri is running
  | 'reviewing'           // push/PR + Forseti running
  | 'awaiting_decision'   // owner must pick saga | thor | discard
  | 'paused_budget'
  | 'approved' | 'merged' | 'closed' | 'discarded';

/** Autonomous fix rounds Eitri gets after a `fix` verdict before the owner is asked. */
export const MAX_FIX_ROUNDS = 2;

/** Automatic merge-conflict runs Eitri gets (started by Heimdall, not the owner) before the owner is asked. */
export const MAX_CONFLICT_ROUNDS = 2;

/** Automatic retries Eitri gets after a report with failing or missing tests before the owner is asked. */
export const MAX_TEST_RETRIES = 2;

export type MergeMethod = 'squash' | 'merge' | 'rebase';

export type DecisionReason = 'fix_cap_reached' | 'conflict_cap_reached' | 're_refine' | 'stopped' | 'error' | 'interrupted' | 'tests_failed';

export type RefinedTask = {
  title: string; goal: string; context: string;
  acceptanceCriteria: string[]; outOfScope: string[]; notesForThor: string;
};
// No refinedTask while Mímir still has only questions, or when it advises against the task.
export type SagaReply = { findings: string; summary?: string; questions: string[]; refinedTask?: RefinedTask };
export type ThorReport = {
  summary: string; filesChanged: string[]; testsRun: string; testsPassed: boolean; concerns: string[];
};
export type Finding = {
  severity: 'blocker' | 'major' | 'minor'; file?: string; line?: number; explanation: string; suggestion?: string;
};
/** Forseti's own call on the last fix round: can Eitri still fix the findings, and where should the owner send the task? */
export type Escalation = { fixable: boolean; recommendation: 'thor' | 'saga' | 'discard'; explanation: string };
export type Verdict = {
  verdict: 'approve' | 'fix' | 're_refine'; summary: string; findings: Finding[];
  /** Optional: asked of Forseti only on the review that can hit the fix cap, and only read when he returns `fix`. */
  escalation?: Escalation;
};

/** A check on a commit that did not pass: a check run (conclusion) or a commit status (state), as GitHub reports it. */
export type FailingCheck = {
  name: string;
  /** The check run's conclusion (failure, timed_out, cancelled, action_required) or the commit status's state (failure, error). */
  conclusion: string;
  detailsUrl?: string;
  /** The check run's output title / summary, or the status's description. Never the CI job log. */
  title?: string;
  summary?: string;
};

/** What the owner sent an approved PR back to Eitri to fix: kept on the task until Eitri is dispatched. */
export type FixContext = {
  /** The branch the PR merges into: Eitri merges `origin/<base>` into his branch. */
  base: string;
  /** `dirty`: the PR conflicts with the base; `behind`: it is behind it. Absent when only checks are failing. */
  branchState?: 'dirty' | 'behind';
  failingChecks: FailingCheck[];
  /** Heimdall found the conflicts and started this fix itself; absent when the owner sent the PR back. */
  automatic?: boolean;
};

/**
 * What the agent whose run or phase a task left (or Heimdall) tells the owner when the task waits on a decision.
 * Built by Heimdall from the task's data, never by an extra agent run.
 */
export type AgentReport = {
  from: 'saga' | 'thor' | 'forseti' | 'heimdall';
  reason: DecisionReason;
  happened: string;
  tried: string[];
  blocking: string;
  recommendation: 'thor' | 'saga' | 'discard';
  recommendationReason: string;
  /** Forseti's judgement of whether Eitri can still fix the findings; absent when nobody judged it. */
  fixable?: boolean;
  openFindings?: Finding[];
};

export type ConversationEntry =
  | { role: 'owner'; text: string; ts: string }
  | { role: 'saga'; reply: SagaReply; ts: string }
  | { role: 'report'; report: AgentReport; ts: string };

export type Task = {
  id: string; repo: string; state: TaskState;
  source: { kind: 'prompt' } | { kind: 'issue'; issueNumber: number };
  issueNumber?: number; branch?: string; prNumber?: number;
  refined?: RefinedTask; lastVerdict?: Verdict; lastReport?: ThorReport;
  /** Full SHA of refs/heimdall/thor in the trusted clone when the latest Forseti run started: what Forseti reviewed. */
  reviewedSha?: string;
  fixRound: number;                       // 0..2
  conflictRounds?: number;                // automatic merge-conflict runs so far (missing reads as 0), up to MAX_CONFLICT_ROUNDS
  testRetries?: number;                   // automatic retries after a failing or empty test report; absent means 0
  queuePosition?: number;
  decisionReason?: DecisionReason; decisionDetail?: string;
  ownerNotes?: string;                    // owner notes for the next Eitri run
  ownerFindings?: Verdict;                // Forseti's findings the owner picked for the next Eitri run (his summary kept)
  fixContext?: FixContext;                // the merge problems Eitri's next run must fix; cleared when he is dispatched
  pausedFrom?: 'refining' | 'building' | 'reviewing';
  pausedPrompt?: string;                  // prompt of a run the usage limit stopped before it started
  resumeAt?: string;                      // when a paused task is resent (ISO); unset means at once
  sessions: Partial<Record<'saga' | 'thor' | 'forseti', string>>;
  handoffCount: number;
  conversation: ConversationEntry[];      // owner <-> Mímir back-and-forth, plus an agent report each time the task waits on the owner's decision
  createdAt: string; updatedAt: string;
};

export type TaskEvent =
  | { type: 'owner_message'; text: string }
  | { type: 'saga_replied'; reply: SagaReply; sessionId: string }
  | { type: 'handoff' }
  | { type: 'thor_dispatched' }
  // The owner sends an approved PR back to Eitri to fix its merge conflicts, being behind its base, or failing checks.
  | { type: 'owner_fix_merge'; fix?: FixContext }
  // Heimdall found that the branch no longer merges cleanly into `base` (before the push, or on the approved PR).
  | { type: 'merge_conflict'; base: string }
  | { type: 'thor_finished'; report: ThorReport; sessionId: string }
  | { type: 'pr_ready'; prNumber: number }
  | { type: 'forseti_verdict'; verdict: Verdict; sessionId: string }
  | { type: 'owner_decision'; choice: 'saga' | 'thor' | 'discard'; notes?: string; findings?: number[] }
  // The subscription's usage window stopped a run. resumeAt: when to resend it (ISO). unstartedPrompt: the
  // run never started, so the resume needs the run's own prompt rather than "continue".
  | { type: 'budget_exceeded'; resumeAt?: string; unstartedPrompt?: string }
  | { type: 'budget_raised' }
  // progress: what the task's newest agent run last did (its last text, or else its last tool), filled in by the orchestrator.
  | { type: 'owner_stop'; progress?: string }
  | { type: 'run_failed'; error: string; progress?: string }
  | { type: 'interrupted'; progress?: string }
  | { type: 'pr_closed'; merged: boolean }
  | { type: 'merge_done'; sha: string; method: MergeMethod; base?: string };  // base: the branch merged into

/** A recorded state change; `payload` is the triggering event (minus sessionId), absent on old rows and for `created`. */
export type TransitionWithPayload = {
  ts: string; event: string; fromState: string | null; toState: string; payload?: unknown;
};

export type Effect =
  | { kind: 'run_saga'; prompt: string }
  | { kind: 'record_handoff' }              // create issue or post comment (+PR note if prNumber)
  | { kind: 'enqueue'; front: boolean }
  | { kind: 'refresh_base' }                // move the task's base to the current origin/<base> and rebuild Eitri's workspace
  | { kind: 'prepare_thor_workspace' }      // on dispatch: with no accepted work yet, rebuild Eitri's workspace from current main with a fresh session
  | { kind: 'run_thor'; prompt: string }
  | { kind: 'push_and_open_pr' }
  | { kind: 'run_forseti' }
  | { kind: 'post_review'; verdict: Verdict }
  | { kind: 'abort_run' }
  | { kind: 'discard_cleanup' }
  | { kind: 'release_thor' }
  | { kind: 'notify_owner'; message: string };

export type TransitionResult = { task: Task; effects: Effect[] };

export class InvalidTransition extends Error {}

/** Heimdall will not merge (or GitHub refused to): `message` is readable for the owner, `statusCode` the HTTP status to answer with. */
export class MergeRefused extends Error {
  statusCode: 403 | 409;
  constructor(message: string, statusCode: 403 | 409 = 409) {
    super(message);
    this.statusCode = statusCode;
  }
}
