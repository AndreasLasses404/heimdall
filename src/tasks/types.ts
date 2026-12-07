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

export type MergeMethod = 'squash' | 'merge' | 'rebase';

export type DecisionReason = 'fix_cap_reached' | 're_refine' | 'stopped' | 'error' | 'interrupted';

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
export type Verdict = { verdict: 'approve' | 'fix' | 're_refine'; summary: string; findings: Finding[] };

export type ConversationEntry =
  | { role: 'owner'; text: string; ts: string }
  | { role: 'saga'; reply: SagaReply; ts: string };

export type Task = {
  id: string; repo: string; state: TaskState;
  source: { kind: 'prompt' } | { kind: 'issue'; issueNumber: number };
  issueNumber?: number; branch?: string; prNumber?: number;
  refined?: RefinedTask; lastVerdict?: Verdict; lastReport?: ThorReport;
  /** Full SHA of refs/heimdall/thor in the trusted clone when the latest Forseti run started: what Forseti reviewed. */
  reviewedSha?: string;
  fixRound: number;                       // 0..2
  queuePosition?: number;
  decisionReason?: DecisionReason; decisionDetail?: string;
  ownerNotes?: string;                    // owner notes for the next Eitri run
  pausedFrom?: 'refining' | 'building' | 'reviewing';
  pausedPrompt?: string;                  // prompt of a run the usage limit stopped before it started
  resumeAt?: string;                      // when a paused task is resent (ISO); unset means at once
  sessions: Partial<Record<'saga' | 'thor' | 'forseti', string>>;
  handoffCount: number;
  conversation: ConversationEntry[];      // owner <-> Mímir back-and-forth
  createdAt: string; updatedAt: string;
};

export type TaskEvent =
  | { type: 'owner_message'; text: string }
  | { type: 'saga_replied'; reply: SagaReply; sessionId: string }
  | { type: 'handoff' }
  | { type: 'thor_dispatched' }
  | { type: 'thor_finished'; report: ThorReport; sessionId: string }
  | { type: 'pr_ready'; prNumber: number }
  | { type: 'forseti_verdict'; verdict: Verdict; sessionId: string }
  | { type: 'owner_decision'; choice: 'saga' | 'thor' | 'discard'; notes?: string }
  // The subscription's usage window stopped a run. resumeAt: when to resend it (ISO). unstartedPrompt: the
  // run never started, so the resume needs the run's own prompt rather than "continue".
  | { type: 'budget_exceeded'; resumeAt?: string; unstartedPrompt?: string }
  | { type: 'budget_raised' }
  | { type: 'owner_stop' }
  | { type: 'run_failed'; error: string }
  | { type: 'interrupted' }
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
