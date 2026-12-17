import { InvalidTransition, MAX_BLOCKED_BOUNCES, MAX_CONFLICT_ROUNDS, MAX_FIX_ROUNDS, MAX_TEST_RETRIES } from './types.ts';
import type { Effect, FixContext, RefinedTask, Task, TaskEvent, TaskState, ThorReport, TransitionResult, Verdict } from './types.ts';

const CONTINUE_PROMPT = 'Continue where you left off.';
const RUNNING: readonly TaskState[] = ['refining', 'building', 'reviewing'];
const TERMINAL: readonly TaskState[] = ['merged', 'closed', 'discarded'];

export function holdsThor(state: TaskState, pausedFrom?: Task['pausedFrom']): boolean {
  if (state === 'building' || state === 'reviewing') return true;
  return state === 'paused_budget' && (pausedFrom === 'building' || pausedFrom === 'reviewing');
}

export function renderRefinedTask(r: RefinedTask): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- (none)');
  return [
    `# ${r.title}`,
    `## Goal\n${r.goal}`,
    `## Context\n${r.context}`,
    `## Acceptance criteria\n${list(r.acceptanceCriteria)}`,
    `## Out of scope\n${list(r.outOfScope)}`,
    `## Notes for implementer\n${r.notesForThor}`,
  ].join('\n\n');
}

export function renderFindings(v: Verdict): string {
  const lines = [`# Review verdict: ${v.verdict}`, v.summary, '## Findings'];
  if (v.findings.length === 0) lines.push('- (none)');
  for (const f of v.findings) {
    const loc = f.file ? ` \`${f.file}${f.line !== undefined ? `:${f.line}` : ''}\`` : '';
    lines.push(`- **${f.severity}**${loc}: ${f.explanation}${f.suggestion ? `\n  Suggestion: ${f.suggestion}` : ''}`);
  }
  return lines.join('\n');
}

/** The section of Eitri's prompt that says what the owner wants fixed on the PR. */
export function renderFixContext(fix: FixContext): string {
  const why = fix.automatic
    ? 'Heimdall found that this branch no longer merges cleanly into its base, so it cannot be merged as it is.'
    : 'The owner sent this PR back because it cannot be merged as it is.';
  const parts = [`## Fix the pull request so it can be merged\n${why} Fix the problems below, keeping every acceptance criterion above met.`];
  const remote = `origin/${fix.base}`;
  if (fix.branchState) {
    const state = fix.branchState === 'dirty' ? `conflicts with \`${remote}\`` : `is behind \`${remote}\``;
    parts.push([
      `### The branch ${state}`,
      `Merge \`${remote}\` into your branch with a merge commit (\`git merge ${remote}\`). Do not rebase, do not force anything, and do not rewrite or reset the branch's history. Resolve every conflict so that the work and the changes from \`${fix.base}\` both stay correct, then run the tests. \`${remote}\` is already in your workspace: you have no network access and must not fetch.`,
    ].join('\n'));
  }
  if (fix.failingChecks.length > 0) {
    const lines = fix.failingChecks.map((c) => {
      const detail = [c.title, c.summary].filter((x): x is string => Boolean(x?.trim())).join(': ');
      return `- **${c.name}** (${c.conclusion})${detail ? `: ${detail}` : ''}${c.detailsUrl ? ` (details: ${c.detailsUrl})` : ''}`;
    });
    parts.push([
      '### Failing checks',
      ...lines,
      "Find the cause of each failing check and fix it in the code. You cannot open the links (no network access) and CI logs are not provided: reproduce the failure locally, for example by running the project's tests, linters or build.",
    ].join('\n'));
  }
  return parts.join('\n\n');
}

/** Eitri's handoff is accepted only when he reports passing tests and says what he ran. */
export function reportGatePasses(report: ThorReport): boolean {
  return report.testsPassed !== false && report.testsRun.trim() !== '';
}

const FULL_SUITE_INSTRUCTIONS = [
  "Run the project's full test suite, plus its lint and type-check commands where the project defines them: running only the tests for the code you changed is not enough.",
  'Report every exact command you ran in that final step, with its result, in testsRun, and set testsPassed to false if any of them failed or could not be run.',
  "If a failure also happens on the base branch, confirm it by checking it on `origin/<base>` (already in your workspace, do not fetch), and list it in concerns as an entry starting with `Pre-existing failure:` that names the command and the evidence that it fails on `origin/<base>`. Such failures alone do not make testsPassed false.",
].join('\n');

/** The prompt that sends Eitri back after a handoff with failing or unreported tests. */
export function renderTestsRefused(report: ThorReport): string {
  const concerns = report.concerns.length ? report.concerns.map((c) => `- ${c}`).join('\n') : '- (none)';
  return [
    '# Handoff refused: the tests failed or were not reported',
    'Heimdall will not push your work or start the review until you report passing tests.',
    `## Your last report\n**testsPassed:** ${report.testsPassed}\n**testsRun:** ${report.testsRun.trim() || '(empty)'}\n**Concerns:**\n${concerns}`,
    FULL_SUITE_INSTRUCTIONS,
    'Fix what is failing, commit, then run everything again and report.',
  ].join('\n\n');
}

function blockedReason(report: ThorReport): string {
  return (report.blocked?.reason ?? '').trim() || (report.summary ?? '').trim();
}

/** Eitri's reason for not building the task as specified (the report's summary when he gave none) and his suggested edits. */
export function renderBlockedReport(report: ThorReport): string {
  const reason = blockedReason(report) || '(no reason given)';
  const changes = (report.blocked?.suggestedChanges ?? []).map((c) => c.trim()).filter(Boolean);
  return [
    `## Eitri's reason\n${reason}`,
    `## Eitri's suggested changes to the refined task\n${changes.length ? changes.map((c) => `- ${c}`).join('\n') : '- (none)'}`,
  ].join('\n\n');
}

function without<T extends object, K extends keyof T>(o: T, ...keys: K[]): Omit<T, K> {
  const c = { ...o };
  for (const k of keys) delete c[k];
  return c;
}

export function newTask(init: { id: string; repo: string; source: Task['source']; prompt: string; now: string }): TransitionResult {
  const task: Task = {
    id: init.id, repo: init.repo, state: 'refining', source: init.source,
    fixRound: 0, handoffCount: 0, sessions: {},
    conversation: [{ role: 'owner', text: init.prompt, ts: init.now }], createdAt: init.now, updatedAt: init.now,
  };
  if (init.source.kind === 'issue') task.issueNumber = init.source.issueNumber;
  return { task, effects: [{ kind: 'run_saga', prompt: init.prompt }] };
}

export function transition(task: Task, event: TaskEvent, now: () => string = () => new Date().toISOString()): TransitionResult {
  const bad = (): never => {
    throw new InvalidTransition(`event ${event.type} not allowed in state ${task.state}`);
  };
  const to = (changes: Partial<Task>, effects: Effect[] = []): TransitionResult => ({
    task: { ...task, ...changes, updatedAt: now() },
    effects,
  });
  const decide = (reason: NonNullable<Task['decisionReason']>, effects: Effect[], more: Partial<Task> = {}) =>
    to({ state: 'awaiting_decision', decisionReason: reason, decisionDetail: undefined, ...more }, effects);
  const s = task.state;

  switch (event.type) {
    case 'owner_message':
      if (s !== 'refinement_review') return bad();
      return to({ state: 'refining', conversation: [...task.conversation, { role: 'owner', text: event.text, ts: now() }] }, [{ kind: 'run_saga', prompt: event.text }]);

    case 'saga_replied':
      if (s !== 'refining') return bad();
      return to({ state: 'refinement_review', refined: event.reply.refinedTask, conversation: [...task.conversation, { role: 'saga', reply: event.reply, ts: now() }], sessions: { ...task.sessions, saga: event.sessionId } });

    case 'handoff':
      if (s !== 'refinement_review') return bad();
      if (!task.refined) throw new InvalidTransition('Eitri needs a refined task: ask Mímir to revise, or discard the task');
      return to(
        { state: 'queued', handoffCount: task.handoffCount + 1, fixRound: 0, conflictRounds: 0 },
        [{ kind: 'record_handoff' }, { kind: 'enqueue', front: false }],
      );

    case 'thor_dispatched': {
      if (s !== 'queued' || !task.refined) return bad();
      const parts = [renderRefinedTask(task.refined)];
      if (task.handoffCount > 1) {
        parts.push('This task was revised after an earlier attempt. Update the existing branch rather than starting over.');
      }
      if (task.fixContext) parts.push(renderFixContext(task.fixContext));
      if (task.ownerFindings) parts.push(`## Forseti's findings the owner wants addressed\n${renderFindings(task.ownerFindings)}`);
      if (task.ownerNotes) parts.push(`## Notes from the owner\n${task.ownerNotes}`);
      const { ownerNotes: _drop, fixContext: _fix, ownerFindings: _findings, ...rest } = task;
      return { task: { ...rest, state: 'building', testRetries: 0, queuePosition: undefined, updatedAt: now() }, effects: [{ kind: 'prepare_thor_workspace' }, { kind: 'run_thor', prompt: parts.join('\n\n'), withInFlight: true }] };
    }

    // Approved means Forseti accepted the work, so a PR sent back to be fixed starts a fresh round (not counted against MAX_FIX_ROUNDS).
    case 'owner_fix_merge': {
      if (s !== 'approved') return bad();
      const changes: Partial<Task> = { state: 'queued', fixRound: 0, conflictRounds: 0, testRetries: 0 };
      if (event.fix) changes.fixContext = event.fix;
      return to(changes, [{ kind: 'refresh_base' }, { kind: 'enqueue', front: true }]);
    }

    // Heimdall's own check (before the push, or the poll of an approved PR) found conflicts with the base: Eitri
    // merges the base in, up to MAX_CONFLICT_ROUNDS times; then the owner is asked.
    case 'merge_conflict': {
      if (s !== 'reviewing' && s !== 'approved') return bad();
      const rounds = task.conflictRounds ?? 0;
      const fixContext: FixContext = { base: event.base, branchState: 'dirty', failingChecks: [], automatic: true };
      if (rounds < MAX_CONFLICT_ROUNDS) {
        return to({ state: 'queued', fixContext, conflictRounds: rounds + 1 }, [{ kind: 'refresh_base' }, { kind: 'enqueue', front: true }]);
      }
      const note = `Task ${task.id} still conflicts with ${event.base} after ${MAX_CONFLICT_ROUNDS} automatic attempts; your decision is needed.`;
      return decide('conflict_cap_reached', [{ kind: 'release_thor' }, { kind: 'notify_owner', message: note }], { fixContext });
    }

    case 'thor_finished': {
      if (s !== 'building') return bad();
      const saved = { lastReport: event.report, sessions: { ...task.sessions, thor: event.sessionId } };
      // Eitri says the task itself cannot be built as specified: no test gate, no push, no review. Mímir revises it,
      // up to MAX_BLOCKED_BOUNCES times per task; then the owner is asked. His commits are kept (best effort).
      if (event.report.outcome === 'blocked') {
        const bounces = task.blockedBounces ?? 0;
        const kept: Effect[] = [{ kind: 'import_thor_work' }, { kind: 'release_thor' }];
        const reason = blockedReason(event.report) || 'no reason given';
        if (bounces < MAX_BLOCKED_BOUNCES) {
          const prompt = [
            "# Eitri cannot build the task as specified",
            'Eitri tried to implement your refined task and reported that it cannot be built as written.',
            renderBlockedReport(event.report),
            'Check his claims against the repository, then revise the refined task based on the reason and suggestions (or explain why no change is needed).',
          ].join('\n\n');
          return to({ state: 'refining', blockedBounces: bounces + 1, ...saved }, [
            ...kept,
            { kind: 'notify_owner', message: `Task ${task.id}: Eitri can't build it as specified; sent back to Mímir: ${reason}` },
            { kind: 'run_saga', prompt },
          ]);
        }
        return decide('thor_blocked', [
          ...kept,
          { kind: 'notify_owner', message: `Task ${task.id}: Eitri can't build it as specified, even after ${MAX_BLOCKED_BOUNCES} bounces to Mímir; your decision is needed: ${reason}` },
        ], { ...saved, decisionDetail: renderBlockedReport(event.report) });
      }
      if (reportGatePasses(event.report)) return to({ state: 'reviewing', ...saved }, [{ kind: 'push_and_open_pr' }]);
      const retries = task.testRetries ?? 0;
      if (retries < MAX_TEST_RETRIES) {
        return to({ state: 'building', testRetries: retries + 1, ...saved }, [{ kind: 'run_thor', prompt: renderTestsRefused(event.report) }]);
      }
      const detail = [`Tests run: ${event.report.testsRun.trim() || '(none reported)'}`];
      if (event.report.concerns.length) detail.push(`Concerns:\n${event.report.concerns.map((c) => `- ${c}`).join('\n')}`);
      return decide('tests_failed', [
        { kind: 'release_thor' },
        { kind: 'notify_owner', message: `Task ${task.id}: Eitri's tests still fail after ${MAX_TEST_RETRIES} automatic retries; your decision is needed.` },
      ], { ...saved, decisionDetail: detail.join('\n\n') });
    }

    case 'pr_ready':
      if (s !== 'reviewing') return bad();
      return to({ prNumber: event.prNumber, ciFocus: undefined }, [{ kind: 'run_forseti' }]);

    // CI turned red on the approved PR's reviewed commit: Forseti reviews that failure. It is a fresh round (as for
    // owner_fix_merge), and the SHA is remembered so the same red commit is reviewed only once.
    case 'ci_failed':
      if (s !== 'approved') return bad();
      return to({ state: 'reviewing', fixRound: 0, testRetries: 0, ciReviewedSha: event.sha, ciFocus: true }, [{ kind: 'run_forseti', ciFocus: true }]);

    case 'forseti_verdict': {
      if (s !== 'reviewing') return bad();
      const v = event.verdict;
      const common = { lastVerdict: v, ciFocus: undefined, sessions: { ...task.sessions, forseti: event.sessionId } };
      const review: Effect = { kind: 'post_review', verdict: v };
      if (v.verdict === 'approve') {
        return to({ state: 'approved', ...common }, [review, { kind: 'release_thor' }, { kind: 'notify_owner', message: `Task ${task.id} approved by Forseti: ${v.summary}` }]);
      }
      if (v.verdict === 'fix' && task.fixRound < MAX_FIX_ROUNDS) {
        return to({ state: 'building', fixRound: task.fixRound + 1, testRetries: 0, ...common }, [review, { kind: 'run_thor', prompt: renderFindings(v) }]);
      }
      const reason = v.verdict === 'fix' ? 'fix_cap_reached' : 're_refine';
      const message = reason === 'fix_cap_reached'
        ? `Task ${task.id} still has findings after ${MAX_FIX_ROUNDS} fix rounds; your decision is needed.`
        : `Task ${task.id} needs re-refinement: ${v.summary}`;
      return decide(reason, [review, { kind: 'release_thor' }, { kind: 'notify_owner', message }], common);
    }

    case 'owner_decision': {
      const cleared = { decisionReason: undefined, decisionDetail: undefined };
      // Declining Mímir's proposal is a discard; revising is an owner_message.
      if (event.choice === 'discard' && (s === 'awaiting_decision' || s === 'refinement_review')) {
        return to({ state: 'discarded', ...cleared }, [{ kind: 'discard_cleanup' }]);
      }
      if (s !== 'awaiting_decision') return bad();
      if (event.choice === 'thor') {
        // Eitri can only build a refined task; without one the queue head would jam dispatch.
        if (!task.refined) {
          throw new InvalidTransition('Eitri needs a refined task: send this task back to Mímir or discard it');
        }
        const changes: Partial<Task> = { state: 'queued', fixRound: 0, conflictRounds: 0, ...cleared };
        if (event.notes) changes.ownerNotes = event.notes;
        // Forseti's findings are current only when he escalated; for any other reason lastVerdict may be stale.
        if ((task.decisionReason === 'fix_cap_reached' || task.decisionReason === 're_refine') && task.lastVerdict) {
          const all = task.lastVerdict.findings;
          const picked = event.findings;
          if (picked?.some((i) => !Number.isInteger(i) || i < 0 || i >= all.length)) {
            throw new InvalidTransition("A selected finding does not exist in Forseti's last verdict");
          }
          const chosen = picked ? all.filter((_, i) => picked.includes(i)) : all;
          if (chosen.length > 0) changes.ownerFindings = { ...task.lastVerdict, findings: chosen };
        }
        // A handoff whose issue failed to record left no issue; record it now, or Eitri cannot run.
        const record: Effect[] = task.issueNumber === undefined ? [{ kind: 'record_handoff' }] : [];
        // A fix whose base refresh failed is retried here: Eitri must still get the fresh base.
        const refresh: Effect[] = task.fixContext ? [{ kind: 'refresh_base' }] : [];
        return to(changes, [...record, ...refresh, { kind: 'enqueue', front: true }]);
      }
      const parts: string[] = [];
      // Forseti's verdict may be stale after Eitri's blocked report: send his reason and suggestions instead.
      if (task.decisionReason === 'thor_blocked' && task.lastReport) parts.push(`# Eitri cannot build the task as specified\n\n${renderBlockedReport(task.lastReport)}`);
      else if (task.lastVerdict) parts.push(renderFindings(task.lastVerdict));
      if (event.notes) parts.push(`## Notes from the owner\n${event.notes}`);
      parts.push('The owner sent this task back for re-refinement. Revise the refined task to address the above.');
      const prompt = parts.join('\n\n');
      return to({ state: 'refining', conversation: [...task.conversation, { role: 'owner', text: prompt, ts: now() }], ...cleared }, [{ kind: 'run_saga', prompt }]);
    }

    case 'budget_exceeded':
      if (s !== 'refining' && s !== 'building' && s !== 'reviewing') return bad();
      return to({ state: 'paused_budget', pausedFrom: s, pausedPrompt: event.unstartedPrompt, resumeAt: event.resumeAt });

    case 'budget_raised': {
      if (s !== 'paused_budget' || !task.pausedFrom) return bad();
      const from = task.pausedFrom;
      // A run stopped before it started has no session to continue: give it its own prompt again.
      const prompt = task.pausedPrompt ?? CONTINUE_PROMPT;
      const effect: Effect =
        from === 'refining' ? { kind: 'run_saga', prompt }
        : from === 'building' ? { kind: 'run_thor', prompt }
        : { kind: 'run_forseti', resumed: true, ...(task.ciFocus ? { ciFocus: true } : {}) };
      return { task: { ...without(task, 'pausedFrom', 'pausedPrompt', 'resumeAt'), state: from, updatedAt: now() }, effects: [effect] };
    }

    case 'owner_stop':
      if (s === 'paused_budget') {
        return decide('stopped', [{ kind: 'release_thor' }], { pausedFrom: undefined, pausedPrompt: undefined, resumeAt: undefined });
      }
      if (RUNNING.includes(s)) return decide('stopped', [{ kind: 'abort_run' }, { kind: 'release_thor' }]);
      if (s === 'queued') return decide('stopped', [], { queuePosition: undefined });
      return bad();

    case 'run_failed':
      // queued: a handoff side effect (e.g. recording it on GitHub) failed before Eitri started.
      if (s === 'queued') return decide('error', [{ kind: 'release_thor' }], { decisionDetail: event.error, queuePosition: undefined });
      if (!RUNNING.includes(s)) return bad();
      return decide('error', [{ kind: 'release_thor' }], { decisionDetail: event.error });

    case 'interrupted':
      if (!RUNNING.includes(s)) return bad();
      return decide('interrupted', [{ kind: 'release_thor' }]);

    // The merge itself is done by Heimdall's trusted side on the owner's request; this only records it.
    case 'merge_done':
      if (s !== 'approved') return bad();
      return to({ state: 'merged' }, [{ kind: 'release_thor' }]);

    case 'pr_closed': {
      if (task.prNumber === undefined || TERMINAL.includes(s)) return bad();
      const effects: Effect[] = [];
      if (RUNNING.includes(s)) effects.push({ kind: 'abort_run' });
      effects.push({ kind: 'release_thor' });
      return to({ state: event.merged ? 'merged' : 'closed', queuePosition: undefined, pausedFrom: undefined }, effects);
    }
  }
}
