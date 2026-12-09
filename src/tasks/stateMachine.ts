import { InvalidTransition, MAX_FIX_ROUNDS } from './types.ts';
import type { Effect, RefinedTask, Task, TaskEvent, TaskState, TransitionResult, Verdict } from './types.ts';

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
        { state: 'queued', handoffCount: task.handoffCount + 1, fixRound: 0 },
        [{ kind: 'record_handoff' }, { kind: 'enqueue', front: false }],
      );

    case 'thor_dispatched': {
      if (s !== 'queued' || !task.refined) return bad();
      const parts = [renderRefinedTask(task.refined)];
      if (task.handoffCount > 1) {
        parts.push('This task was revised after an earlier attempt. Update the existing branch rather than starting over.');
      }
      if (task.ownerNotes) parts.push(`## Notes from the owner\n${task.ownerNotes}`);
      const { ownerNotes: _drop, ...rest } = task;
      return { task: { ...rest, state: 'building', queuePosition: undefined, updatedAt: now() }, effects: [{ kind: 'run_thor', prompt: parts.join('\n\n') }] };
    }

    case 'thor_finished':
      if (s !== 'building') return bad();
      return to({ state: 'reviewing', lastReport: event.report, sessions: { ...task.sessions, thor: event.sessionId } }, [{ kind: 'push_and_open_pr' }]);

    case 'pr_ready':
      if (s !== 'reviewing') return bad();
      return to({ prNumber: event.prNumber }, [{ kind: 'run_forseti' }]);

    case 'forseti_verdict': {
      if (s !== 'reviewing') return bad();
      const v = event.verdict;
      const common = { lastVerdict: v, sessions: { ...task.sessions, forseti: event.sessionId } };
      const review: Effect = { kind: 'post_review', verdict: v };
      if (v.verdict === 'approve') {
        return to({ state: 'approved', ...common }, [review, { kind: 'release_thor' }, { kind: 'notify_owner', message: `Task ${task.id} approved by Forseti: ${v.summary}` }]);
      }
      if (v.verdict === 'fix' && task.fixRound < MAX_FIX_ROUNDS) {
        return to({ state: 'building', fixRound: task.fixRound + 1, ...common }, [review, { kind: 'run_thor', prompt: renderFindings(v) }]);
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
        const changes: Partial<Task> = { state: 'queued', fixRound: 0, ...cleared };
        if (event.notes) changes.ownerNotes = event.notes;
        // A handoff whose issue failed to record left no issue; record it now, or Eitri cannot run.
        const record: Effect[] = task.issueNumber === undefined ? [{ kind: 'record_handoff' }] : [];
        return to(changes, [...record, { kind: 'enqueue', front: true }]);
      }
      const parts: string[] = [];
      if (task.lastVerdict) parts.push(renderFindings(task.lastVerdict));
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
        : { kind: 'run_forseti' };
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
