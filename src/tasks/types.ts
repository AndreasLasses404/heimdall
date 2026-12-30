export type TaskState =
  | 'refining'            // Mímir is running
  | 'refinement_review'   // Mímir replied; owner's turn
  | 'queued'              // handed off, waiting for Eitri
  | 'building'            // Eitri is running
  | 'reviewing'           // push/PR + Forseti running
  | 'awaiting_decision'   // owner must pick mimir | eitri | discard
  | 'paused_budget'
  | 'approved' | 'merged' | 'closed' | 'discarded';

/** Autonomous fix rounds Eitri gets after a `fix` verdict before the owner is asked. */
export const MAX_FIX_ROUNDS = 2;

/** Automatic merge-conflict runs Eitri gets (started by Heimdall, not the owner) before the owner is asked. */
export const MAX_CONFLICT_ROUNDS = 2;

/** Automatic retries Eitri gets after a report with failing or missing tests before the owner is asked. */
export const MAX_TEST_RETRIES = 2;

/** Times Eitri may send a task he cannot build as specified back to Mímir before the owner is asked. Counted per task, never reset. */
export const MAX_BLOCKED_BOUNCES = 2;

export type MergeMethod = 'squash' | 'merge' | 'rebase';

export type DecisionReason = 'fix_cap_reached' | 'conflict_cap_reached' | 're_refine' | 'stopped' | 'error' | 'interrupted' | 'tests_failed' | 'eitri_blocked';

export type RefinedTask = {
  title: string; goal: string; context: string;
  acceptanceCriteria: string[]; outOfScope: string[]; notesForEitri: string;
};
// No refinedTask while Mímir still has only questions, or when it advises against the task.
export type MimirReply = { findings: string; summary?: string; questions: string[]; refinedTask?: RefinedTask };
export type EitriReport = {
  summary: string; filesChanged: string[]; testsRun: string; testsPassed: boolean; concerns: string[];
  /** Absent reads as 'done'. 'blocked': the task itself cannot be built as specified; `blocked` says why. */
  outcome?: 'done' | 'blocked';
  blocked?: { reason: string; suggestedChanges: string[] };
};
export type Finding = {
  severity: 'blocker' | 'major' | 'minor'; file?: string; line?: number; explanation: string; suggestion?: string;
};
/** Forseti's own call on the last fix round: can Eitri still fix the findings, and where should the owner send the task? */
export type Escalation = { fixable: boolean; recommendation: 'eitri' | 'mimir' | 'discard'; explanation: string };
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

/** The overall CI state of a commit: `none` when it has no check runs or commit statuses at all. */
export type CiState = 'none' | 'pending' | 'passing' | 'failing';

/** One check run or commit status on a commit, as GitHub reports it (the latest per check name / status context). */
export type CiCheck = {
  kind: 'check_run' | 'status';
  name: string;
  /** A check run's status (queued, in_progress, completed, ...); a commit status is `pending` or `completed`. */
  status: string;
  /** A check run's conclusion or a commit status's state (success, failure, error, ...); absent while unfinished. */
  conclusion?: string;
  detailsUrl?: string;
  /** The check run's output title / summary, or the status's description. Never the job log. */
  title?: string;
  summary?: string;
  /** Check runs only: the check run id (a GitHub Actions job id when `app` is `github-actions`) and the app's slug. */
  id?: number;
  app?: string;
};

/** Every check run and commit status on a commit, with the overall state. */
export type CiStatus = { sha: string; state: CiState; checks: CiCheck[] };

/** The tail of a CI job's log, or why it could not be read. */
export type CiJobLog = { available: true; text: string; truncated: boolean } | { available: false; reason: string };

/** What Forseti is shown about a commit's CI. Held in memory for one review; only the CiSummary is stored on the task. */
export type CiReport = {
  sha: string;
  state: CiState | 'unavailable';
  checks: CiCheck[];
  /** Log excerpts of failing checks (at most CI_LOG_MAX_JOBS), by check name. */
  logs: { name: string; log: CiJobLog }[];
  /** Failing checks whose log was left out because of the per-review limits. */
  logsOmitted: string[];
  /** Heimdall stopped waiting while checks were still pending. */
  timedOut?: boolean;
  /** Why the CI could not be read (state `unavailable`). */
  error?: string;
  /** How many minutes Heimdall waited at most. */
  waitedMinutes?: number;
};

/** The CI of the commit Forseti reviewed (or the approved head), kept on the task for the UI. No logs. */
export type CiSummary = {
  sha: string;
  state: CiState | 'unavailable';
  checks: { name: string; conclusion: string | null }[];
  checkedAt: string;
  /** Heimdall stopped waiting for the checks to finish. */
  timedOut?: boolean;
  /** Why the CI could not be read. */
  error?: string;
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
  from: 'mimir' | 'eitri' | 'forseti' | 'heimdall';
  reason: DecisionReason;
  happened: string;
  tried: string[];
  blocking: string;
  recommendation: 'eitri' | 'mimir' | 'discard';
  recommendationReason: string;
  /** Forseti's judgement of whether Eitri can still fix the findings; absent when nobody judged it. */
  fixable?: boolean;
  openFindings?: Finding[];
};

export type ConversationEntry =
  | { role: 'owner'; text: string; ts: string }
  | { role: 'mimir'; reply: MimirReply; ts: string }
  | { role: 'report'; report: AgentReport; ts: string };

export type Task = {
  id: string; repo: string; state: TaskState;
  source: { kind: 'prompt' } | { kind: 'issue'; issueNumber: number };
  issueNumber?: number; branch?: string; prNumber?: number;
  refined?: RefinedTask; lastVerdict?: Verdict; lastReport?: EitriReport;
  /** Full SHA of refs/heimdall/eitri in the trusted clone when the latest Forseti run started: what Forseti reviewed. */
  reviewedSha?: string;
  /** The latest CI Heimdall read for the task's PR (the pre-review wait, then every poll of the approved PR). */
  ci?: CiSummary;
  /** The head SHA whose red CI already got an automatic CI review: a red SHA is reviewed once. */
  ciReviewedSha?: string;
  /** The running or paused review was started because CI turned red after approval (so a resume keeps its focus). */
  ciFocus?: boolean;
  fixRound: number;                       // 0..2
  conflictRounds?: number;                // automatic merge-conflict runs so far (missing reads as 0), up to MAX_CONFLICT_ROUNDS
  testRetries?: number;                   // automatic retries after a failing or empty test report; absent means 0
  blockedBounces?: number;                // times Eitri sent the task back to Mímir as unbuildable (missing reads as 0), up to MAX_BLOCKED_BOUNCES; never reset
  queuePosition?: number;
  decisionReason?: DecisionReason; decisionDetail?: string;
  ownerNotes?: string;                    // owner notes for the next Eitri run
  ownerFindings?: Verdict;                // Forseti's findings the owner picked for the next Eitri run (his summary kept)
  fixContext?: FixContext;                // the merge problems Eitri's next run must fix; cleared when he is dispatched
  pausedFrom?: 'refining' | 'building' | 'reviewing';
  pausedPrompt?: string;                  // prompt of a run the usage limit stopped before it started
  resumeAt?: string;                      // when a paused task is resent (ISO); unset means at once
  sessions: Partial<Record<'mimir' | 'eitri' | 'forseti', string>>;
  handoffCount: number;
  conversation: ConversationEntry[];      // owner <-> Mímir back-and-forth, plus an agent report each time the task waits on the owner's decision
  createdAt: string; updatedAt: string;
};

export type TaskEvent =
  | { type: 'owner_message'; text: string }
  | { type: 'mimir_replied'; reply: MimirReply; sessionId: string }
  | { type: 'handoff' }
  | { type: 'eitri_dispatched' }
  // The owner sends an approved PR back to Eitri to fix its merge conflicts, being behind its base, or failing checks.
  | { type: 'owner_fix_merge'; fix?: FixContext }
  // Heimdall found that the branch no longer merges cleanly into `base` (before the push, or on the approved PR).
  | { type: 'merge_conflict'; base: string }
  | { type: 'eitri_finished'; report: EitriReport; sessionId: string }
  | { type: 'pr_ready'; prNumber: number }
  // pollPrs found the CI of the approved PR's reviewed head `sha` failing: Forseti reviews that failure.
  | { type: 'ci_failed'; sha: string }
  | { type: 'forseti_verdict'; verdict: Verdict; sessionId: string }
  | { type: 'owner_decision'; choice: 'mimir' | 'eitri' | 'discard'; notes?: string; findings?: number[] }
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
  | { kind: 'run_mimir'; prompt: string }
  | { kind: 'record_handoff' }              // create issue or post comment (+PR note if prNumber)
  | { kind: 'enqueue'; front: boolean }
  | { kind: 'refresh_base' }                // move the task's base to the current origin/<base> and rebuild Eitri's workspace
  | { kind: 'prepare_eitri_workspace' }      // on dispatch: with no accepted work yet, rebuild Eitri's workspace from current main with a fresh session
  // withInFlight: only eitri_dispatched sets it; Heimdall then adds the "Other work in progress" section to Eitri's prompt.
  | { kind: 'run_eitri'; prompt: string; withInFlight?: true }
  | { kind: 'push_and_open_pr' }
  | { kind: 'import_eitri_work' }            // best effort: bring Eitri's commits into the trusted clone without pushing (a blocked run)
  // ciFocus: review the CI failure of an approved PR. resumed: a usage-limit resume, which reads the CI once and never waits.
  | { kind: 'run_forseti'; ciFocus?: boolean; resumed?: boolean }
  | { kind: 'post_review'; verdict: Verdict }
  | { kind: 'abort_run' }
  | { kind: 'discard_cleanup' }
  | { kind: 'release_eitri' }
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
