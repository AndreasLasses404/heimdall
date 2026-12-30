import { describe, it, expect } from 'vitest';
import { transition, newTask, holdsEitri, renderFindings, renderRefinedTask } from '../../src/tasks/stateMachine.ts';
import { InvalidTransition, MAX_BLOCKED_BOUNCES, MAX_CONFLICT_ROUNDS, MAX_TEST_RETRIES } from '../../src/tasks/types.ts';
import type { AgentReport, Task, TaskEvent, TaskState, Verdict, MimirReply, EitriReport, RefinedTask } from '../../src/tasks/types.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const LATER = '2026-01-02T00:00:00.000Z';
const now = () => LATER;

const refined: RefinedTask = {
  title: 'Add widget', goal: 'Make a widget', context: 'ctx',
  acceptanceCriteria: ['it works'], outOfScope: ['gadgets'], notesForEitri: 'be careful',
};
const reply: MimirReply = { findings: 'f', questions: [], refinedTask: refined };
const report: EitriReport = { summary: 's', filesChanged: ['a.ts'], testsRun: 'vitest', testsPassed: true, concerns: [] };
const verdict = (v: Verdict['verdict']): Verdict => ({
  verdict: v, summary: 'sum', findings: [{ severity: 'major', file: 'a.ts', line: 3, explanation: 'bad', suggestion: 'fix it' }],
});

function base(state: TaskState, extra: Partial<Task> = {}): Task {
  return {
    id: 't1', repo: 'o/r', state, source: { kind: 'prompt' }, fixRound: 0, handoffCount: 0, conversation: [],
    sessions: {}, createdAt: NOW, updatedAt: NOW, ...extra,
  };
}
type AgentFrom = AgentReport['from'];
const kinds = (r: { effects: { kind: string }[] }) => r.effects.map((e) => e.kind);
const run = (t: Task, e: TaskEvent) => transition(t, e, now);

describe('conversation', () => {
  it('newTask seeds the owner prompt', () => {
    const r = newTask({ id: 't1', repo: 'o/r', source: { kind: 'prompt' }, prompt: 'do it', now: NOW });
    expect(r.task.conversation).toEqual([{ role: 'owner', text: 'do it', ts: NOW }]);
  });
  it('owner_message appends an owner entry', () => {
    const r = run(base('refinement_review'), { type: 'owner_message', text: 'also X' });
    expect(r.task.conversation).toEqual([{ role: 'owner', text: 'also X', ts: LATER }]);
  });
  it('mimir_replied appends a mimir entry', () => {
    const r = run(base('refining'), { type: 'mimir_replied', reply, sessionId: 's' });
    expect(r.task.conversation).toEqual([{ role: 'mimir', reply, ts: LATER }]);
  });
  it('owner_decision mimir appends the rendered re-refinement prompt', () => {
    const r = run(base('awaiting_decision', { lastVerdict: verdict('re_refine') }), { type: 'owner_decision', choice: 'mimir', notes: 'n' });
    const prompt = (r.effects[0] as { prompt: string }).prompt;
    expect(r.task.conversation).toEqual([{ role: 'owner', text: prompt, ts: LATER }]);
  });
});

describe('newTask', () => {
  it('(new) → refining with run_mimir(prompt)', () => {
    const r = newTask({ id: 't1', repo: 'o/r', source: { kind: 'prompt' }, prompt: 'do it', now: NOW });
    expect(r.task.state).toBe('refining');
    expect(r.task.fixRound).toBe(0);
    expect(r.task.handoffCount).toBe(0);
    expect(r.task.sessions).toEqual({});
    expect(r.task.createdAt).toBe(NOW);
    expect(r.task.updatedAt).toBe(NOW);
    expect(r.effects).toEqual([{ kind: 'run_mimir', prompt: 'do it' }]);
  });
});

describe('transition table', () => {
  it('refining + mimir_replied → refinement_review', () => {
    const r = run(base('refining'), { type: 'mimir_replied', reply, sessionId: 'S1' });
    expect(r.task.state).toBe('refinement_review');
    expect(r.task.refined).toEqual(refined);
    expect(r.task.sessions.mimir).toBe('S1');
    expect(r.task.updatedAt).toBe(LATER);
    expect(r.effects).toEqual([]);
  });

  it('refinement_review + owner_message → refining', () => {
    const r = run(base('refinement_review'), { type: 'owner_message', text: 'more' });
    expect(r.task.state).toBe('refining');
    expect(r.effects).toEqual([{ kind: 'run_mimir', prompt: 'more' }]);
  });

  it('mimir_replied without a refined task clears the earlier draft (F2/F6: questions only, or a decline)', () => {
    const r = run(base('refining', { refined }), { type: 'mimir_replied', reply: { findings: 'not worth doing', questions: [] }, sessionId: 'S1' });
    expect(r.task.state).toBe('refinement_review');
    expect(r.task.refined).toBeUndefined();
  });

  it('refinement_review + handoff without a refined task throws: Eitri needs one', () => {
    expect(() => run(base('refinement_review'), { type: 'handoff' })).toThrow(/refined task/);
  });

  it('refinement_review + owner_decision(discard) → discarded with cleanup (F6)', () => {
    const r = run(base('refinement_review', { refined }), { type: 'owner_decision', choice: 'discard' });
    expect(r.task.state).toBe('discarded');
    expect(r.effects).toEqual([{ kind: 'discard_cleanup' }]);
  });

  it('refinement_review + owner_decision other than discard throws', () => {
    for (const choice of ['mimir', 'eitri'] as const) {
      expect(() => run(base('refinement_review', { refined }), { type: 'owner_decision', choice })).toThrow(InvalidTransition);
    }
  });

  it('refinement_review + handoff → queued', () => {
    const r = run(base('refinement_review', { refined, fixRound: 2, handoffCount: 0 }), { type: 'handoff' });
    expect(r.task.state).toBe('queued');
    expect(r.task.handoffCount).toBe(1);
    expect(r.task.fixRound).toBe(0);
    expect(r.effects).toEqual([{ kind: 'record_handoff' }, { kind: 'enqueue', front: false }]);
  });

  it('queued + eitri_dispatched → building', () => {
    const r = run(base('queued', { refined, handoffCount: 1, queuePosition: 0 }), { type: 'eitri_dispatched' });
    expect(r.task.state).toBe('building');
    expect(kinds(r)).toEqual(['prepare_eitri_workspace', 'run_eitri']);
    const p = (r.effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
    expect(p).toContain('Add widget');
    expect(p).not.toContain('revised');
  });

  it('queued + eitri_dispatched with handoffCount>1 mentions revision and existing branch', () => {
    const r = run(base('queued', { refined, handoffCount: 2, branch: 'heimdall/1-x' }), { type: 'eitri_dispatched' });
    const p = (r.effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
    expect(p).toMatch(/revised/);
    expect(p).toMatch(/existing branch/);
  });

  it('queued + eitri_dispatched includes owner notes and clears them', () => {
    const r = run(base('queued', { refined, handoffCount: 1, ownerNotes: 'watch out' }), { type: 'eitri_dispatched' });
    const p = (r.effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
    expect(p).toContain('Notes from the owner');
    expect(p).toContain('watch out');
    expect(r.task.ownerNotes).toBeUndefined();
  });

  describe('ci_failed (the CI of the approved PR turned red)', () => {
    const sha = 'a'.repeat(40);
    const approved = (extra: Partial<Task> = {}) => base('approved', { refined, handoffCount: 1, prNumber: 9, reviewedSha: sha, fixRound: 2, testRetries: 1, ...extra });

    it('approved → reviewing: fix rounds reset, the SHA remembered, a CI-focused Forseti run started', () => {
      const r = run(approved(), { type: 'ci_failed', sha });
      expect(r.task).toMatchObject({ state: 'reviewing', fixRound: 0, testRetries: 0, ciReviewedSha: sha, ciFocus: true, prNumber: 9, reviewedSha: sha });
      expect(r.effects).toEqual([{ kind: 'run_forseti', ciFocus: true }]);
      expect(holdsEitri(r.task.state, r.task.pausedFrom)).toBe(true);
    });

    it.each(['refining', 'refinement_review', 'queued', 'building', 'reviewing', 'awaiting_decision', 'paused_budget', 'merged', 'closed', 'discarded'] as const)(
      'is rejected in %s', (state) => {
        expect(() => run(base(state, { prNumber: 9 }), { type: 'ci_failed', sha })).toThrow(InvalidTransition);
      });

    it("then Forseti's verdict is handled as usual and clears the focus: approve → approved, fix → Eitri, re_refine → decision", () => {
      const reviewing = run(approved(), { type: 'ci_failed', sha }).task;
      const done = run(reviewing, { type: 'forseti_verdict', verdict: verdict('approve'), sessionId: 'f' });
      expect(done.task).toMatchObject({ state: 'approved', ciReviewedSha: sha });
      expect(done.task.ciFocus).toBeUndefined();
      const fix = run(reviewing, { type: 'forseti_verdict', verdict: verdict('fix'), sessionId: 'f' });
      expect(fix.task).toMatchObject({ state: 'building', fixRound: 1 });
      expect(fix.effects.map((e) => e.kind)).toEqual(['post_review', 'run_eitri']);
      expect(fix.task.ciFocus).toBeUndefined();
      const re = run(reviewing, { type: 'forseti_verdict', verdict: verdict('re_refine'), sessionId: 'f' });
      expect(re.task).toMatchObject({ state: 'awaiting_decision', decisionReason: 're_refine' });
    });

    it('a normal review (pr_ready) is not CI-focused, and a usage-limit resume keeps the focus only for a CI review', () => {
      const reviewing = run(approved(), { type: 'ci_failed', sha }).task;
      const paused = run(reviewing, { type: 'budget_exceeded' }).task;
      expect(run(paused, { type: 'budget_raised' }).effects).toEqual([{ kind: 'run_forseti', ciFocus: true, resumed: true }]);
      expect(run({ ...reviewing, ciFocus: true }, { type: 'pr_ready', prNumber: 9 }).task.ciFocus).toBeUndefined();
      expect(run({ ...reviewing, ciFocus: true }, { type: 'pr_ready', prNumber: 9 }).effects).toEqual([{ kind: 'run_forseti' }]);
    });
  });

  describe('merge_conflict (Heimdall found the branch conflicts with its base)', () => {
    const expectedFix = { base: 'main', branchState: 'dirty', failingChecks: [], automatic: true };
    const inState = (state: TaskState, extra: Partial<Task> = {}) =>
      base(state, { refined, handoffCount: 1, prNumber: 9, issueNumber: 7, branch: 'heimdall/7-x', ...extra });

    it.each(['reviewing', 'approved'] as const)('%s → queued while rounds remain: automatic dirty fixContext, counter up, refresh then enqueue at the front', (state) => {
      const r = run(inState(state), { type: 'merge_conflict', base: 'main' });
      expect(r.task.state).toBe('queued');
      expect(r.task.fixContext).toEqual(expectedFix);
      expect(r.task.conflictRounds).toBe(1);
      expect(r.effects).toEqual([{ kind: 'refresh_base' }, { kind: 'enqueue', front: true }]);
    });

    it('a missing counter reads as 0, and the second round is still automatic', () => {
      expect(inState('reviewing').conflictRounds).toBeUndefined();
      const r = run(inState('approved', { conflictRounds: MAX_CONFLICT_ROUNDS - 1 }), { type: 'merge_conflict', base: 'develop' });
      expect(r.task.state).toBe('queued');
      expect(r.task.conflictRounds).toBe(MAX_CONFLICT_ROUNDS);
      expect(r.task.fixContext).toEqual({ ...expectedFix, base: 'develop' });
    });

    it.each(['reviewing', 'approved'] as const)('%s → awaiting_decision (conflict_cap_reached) at the cap, keeping the fixContext', (state) => {
      const r = run(inState(state, { conflictRounds: MAX_CONFLICT_ROUNDS }), { type: 'merge_conflict', base: 'main' });
      expect(r.task.state).toBe('awaiting_decision');
      expect(r.task.decisionReason).toBe('conflict_cap_reached');
      expect(r.task.fixContext).toEqual(expectedFix);
      expect(r.task.conflictRounds).toBe(MAX_CONFLICT_ROUNDS);
      expect(kinds(r)).toEqual(['release_eitri', 'notify_owner']);
    });

    it('MAX_CONFLICT_ROUNDS is 2', () => {
      expect(MAX_CONFLICT_ROUNDS).toBe(2);
    });

    it.each(['refining', 'refinement_review', 'queued', 'building', 'awaiting_decision', 'paused_budget', 'merged', 'closed', 'discarded'] as const)(
      'is not allowed in %s', (state) => {
        expect(() => run(inState(state), { type: 'merge_conflict', base: 'main' })).toThrow(InvalidTransition);
      });

    it('Eitri\'s prompt says Heimdall found the conflicts, and carries the merge instructions', () => {
      const queued = run(inState('reviewing'), { type: 'merge_conflict', base: 'main' }).task;
      const r = run(queued, { type: 'eitri_dispatched' });
      const p = (r.effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
      expect(p).toContain('Heimdall found that this branch no longer merges cleanly into its base');
      expect(p).not.toContain('The owner sent this PR back');
      expect(p).toContain('### The branch conflicts with `origin/main`');
      expect(p).toContain('git merge origin/main');
      expect(p).toContain('Do not rebase');
      expect(p).toContain('must not fetch');
      expect(r.task.fixContext).toBeUndefined();
      expect(r.task.conflictRounds).toBe(1); // dispatch keeps the count
    });

    it('the owner-triggered prompt keeps its wording', () => {
      const queued = run(inState('approved'), { type: 'owner_fix_merge', fix: { base: 'main', branchState: 'dirty', failingChecks: [] } }).task;
      const p = (run(queued, { type: 'eitri_dispatched' }).effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
      expect(p).toContain('The owner sent this PR back because it cannot be merged as it is.');
      expect(p).not.toContain('Heimdall found');
    });

    it('owner_fix_merge keeps its fixContext unchanged (no automatic marker)', () => {
      const fix = { base: 'main', branchState: 'dirty' as const, failingChecks: [] };
      expect(run(inState('approved'), { type: 'owner_fix_merge', fix }).task.fixContext).toEqual(fix);
    });

    it('the counter resets on handoff, owner_decision eitri and owner_fix_merge', () => {
      expect(run(base('refinement_review', { refined, conflictRounds: 2 }), { type: 'handoff' }).task.conflictRounds).toBe(0);
      const capped = run(inState('approved', { conflictRounds: MAX_CONFLICT_ROUNDS }), { type: 'merge_conflict', base: 'main' }).task;
      const retried = run(capped, { type: 'owner_decision', choice: 'eitri' });
      expect(retried.task.conflictRounds).toBe(0);
      expect(retried.task.state).toBe('queued');
      expect(kinds(retried)).toEqual(['refresh_base', 'enqueue']); // the fixContext is kept, so the base is refreshed again
      expect(run(inState('approved', { conflictRounds: 2 }), { type: 'owner_fix_merge' }).task.conflictRounds).toBe(0);
      expect(run(inState('approved', { conflictRounds: 2 }), { type: 'owner_fix_merge', fix: { base: 'main', failingChecks: [] } }).task.conflictRounds).toBe(0);
    });
  });

  describe('owner_fix_merge (sending an approved PR back to fix its merge)', () => {
    const failing = [
      { name: 'build', conclusion: 'failure', detailsUrl: 'https://ci/1', title: 'Build failed', summary: '2 type errors' },
      { name: 'ci/legacy', conclusion: 'error' },
    ];
    const approved = (extra: Partial<Task> = {}) => base('approved', { refined, handoffCount: 1, fixRound: 2, prNumber: 9, issueNumber: 7, branch: 'heimdall/7-x', ...extra });

    it('approved → queued with fixRound 0, refreshing the base and enqueueing at the front', () => {
      const fix = { base: 'main', branchState: 'dirty' as const, failingChecks: failing };
      const r = run(approved(), { type: 'owner_fix_merge', fix });
      expect(r.task.state).toBe('queued');
      expect(r.task.fixRound).toBe(0);
      expect(r.task.fixContext).toEqual(fix);
      expect(r.effects).toEqual([{ kind: 'refresh_base' }, { kind: 'enqueue', front: true }]);
    });

    it('is accepted without a context too', () => {
      const r = run(approved(), { type: 'owner_fix_merge' });
      expect(r.task.state).toBe('queued');
      expect(r.task.fixContext).toBeUndefined();
      expect(kinds(r)).toEqual(['refresh_base', 'enqueue']);
    });

    it.each(['refining', 'refinement_review', 'queued', 'building', 'reviewing', 'awaiting_decision', 'paused_budget', 'merged', 'closed', 'discarded'] as const)(
      'is not allowed in %s', (state) => {
        expect(() => run(base(state, { refined }), { type: 'owner_fix_merge', fix: { base: 'main', failingChecks: [] } })).toThrow(InvalidTransition);
      });

    it('Eitri\'s prompt is the refined task followed by the merge fix: a conflict', () => {
      const queued = run(approved(), { type: 'owner_fix_merge', fix: { base: 'main', branchState: 'dirty', failingChecks: [] } }).task;
      const r = run(queued, { type: 'eitri_dispatched' });
      const p = (r.effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
      expect(p.startsWith(renderRefinedTask(refined))).toBe(true);
      expect(p.indexOf('conflicts with `origin/main`')).toBeGreaterThan(renderRefinedTask(refined).length);
      expect(p).toContain('git merge origin/main');
      expect(p).toMatch(/merge commit/);
      expect(p).toMatch(/Do not rebase/);
      expect(p).toMatch(/force/);
      expect(p).toMatch(/Resolve every conflict/);
      expect(p).toMatch(/acceptance criterion above met/);
      expect(p).not.toContain('Failing checks');
      expect(r.task.state).toBe('building');
      expect(r.task.fixContext).toBeUndefined(); // rendered once, then cleared
    });

    it('says "behind" for a branch that is behind its base', () => {
      const queued = run(approved(), { type: 'owner_fix_merge', fix: { base: 'develop', branchState: 'behind', failingChecks: [] } }).task;
      const p = (run(queued, { type: 'eitri_dispatched' }).effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
      expect(p).toContain('is behind `origin/develop`');
      expect(p).toContain('git merge origin/develop');
    });

    it('lists each failing check with its name, conclusion, summary and details URL, and says to fix the cause', () => {
      const queued = run(approved(), { type: 'owner_fix_merge', fix: { base: 'main', failingChecks: failing } }).task;
      const p = (run(queued, { type: 'eitri_dispatched' }).effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
      expect(p).toContain('### Failing checks');
      expect(p).toContain('- **build** (failure): Build failed: 2 type errors (details: https://ci/1)');
      expect(p).toContain('- **ci/legacy** (error)');
      expect(p).toMatch(/fix it in the code/);
      expect(p).not.toContain('git merge');
    });

    it('both problems, and the owner notes after them', () => {
      const queued = { ...run(approved(), { type: 'owner_fix_merge', fix: { base: 'main', branchState: 'dirty' as const, failingChecks: failing } }).task, ownerNotes: 'careful' };
      const p = (run(queued, { type: 'eitri_dispatched' }).effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
      expect(p.indexOf('conflicts with')).toBeLessThan(p.indexOf('### Failing checks'));
      expect(p.indexOf('### Failing checks')).toBeLessThan(p.indexOf('Notes from the owner'));
    });

    it('a failed base refresh (queued → awaiting_decision) can be retried: choosing Eitri refreshes the base again', () => {
      const fix = { base: 'main', branchState: 'behind' as const, failingChecks: [] };
      const queued = run(approved(), { type: 'owner_fix_merge', fix }).task;
      const failed = run(queued, { type: 'run_failed', error: 'could not fetch' }).task;
      expect(failed.state).toBe('awaiting_decision');
      expect(failed.fixContext).toEqual(fix);
      const retry = run(failed, { type: 'owner_decision', choice: 'eitri' });
      expect(retry.task.state).toBe('queued');
      expect(retry.effects).toEqual([{ kind: 'refresh_base' }, { kind: 'enqueue', front: true }]);
    });

    it('a normal Eitri retry (no merge fix pending) does not refresh the base', () => {
      const t = base('awaiting_decision', { decisionReason: 'error', refined, issueNumber: 7 });
      expect(run(t, { type: 'owner_decision', choice: 'eitri' }).effects).toEqual([{ kind: 'enqueue', front: true }]);
    });

    it('the usual flow follows: building → reviewing → approved again, with fixRound reset (not counted against the cap)', () => {
      let t = run(approved(), { type: 'owner_fix_merge', fix: { base: 'main', failingChecks: failing } }).task;
      t = run(t, { type: 'eitri_dispatched' }).task;
      t = run(t, { type: 'eitri_finished', report, sessionId: 'T' }).task;
      t = run(t, { type: 'pr_ready', prNumber: 9 }).task;
      const r = run(t, { type: 'forseti_verdict', verdict: { verdict: 'approve', summary: 's', findings: [] }, sessionId: 'F' });
      expect(r.task.state).toBe('approved');
      expect(r.task.fixRound).toBe(0);
    });
  });

  it('building + eitri_finished → reviewing', () => {
    const r = run(base('building'), { type: 'eitri_finished', report, sessionId: 'T1' });
    expect(r.task.state).toBe('reviewing');
    expect(r.task.lastReport).toEqual(report);
    expect(r.task.sessions.eitri).toBe('T1');
    expect(kinds(r)).toEqual(['push_and_open_pr']);
  });

  describe('the test gate on eitri_finished', () => {
    const failing: EitriReport = { summary: 's', filesChanged: ['a.ts'], testsRun: 'npm test (2 failed)', testsPassed: false, concerns: ['flaky db test'] };

    it('a failing report under the limit keeps building and sends Eitri back in his session', () => {
      const r = run(base('building', { sessions: { eitri: 'T0' } }), { type: 'eitri_finished', report: failing, sessionId: 'T1' });
      expect(r.task.state).toBe('building');
      expect(r.task.lastReport).toEqual(failing);
      expect(r.task.sessions.eitri).toBe('T1');
      expect(r.task.testRetries).toBe(1);
      expect(kinds(r)).toEqual(['run_eitri']);
      const p = (r.effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
      expect(p).toMatch(/refused/);
      expect(p).toContain('npm test (2 failed)');
      expect(p).toContain('flaky db test');
      expect(p).toMatch(/full test suite/);
      expect(p).toContain('Pre-existing failure:');
      expect(p).toContain('origin/<base>');
    });

    it('retries up to MAX_TEST_RETRIES, counting from an existing value', () => {
      const r = run(base('building', { testRetries: 1 }), { type: 'eitri_finished', report: failing, sessionId: 'T1' });
      expect(r.task.state).toBe('building');
      expect(r.task.testRetries).toBe(2);
      expect(kinds(r)).toEqual(['run_eitri']);
    });

    it.each(['', '   \n\t'])('an empty testsRun (%j) under the limit is refused even when testsPassed is true', (testsRun) => {
      const r = run(base('building'), { type: 'eitri_finished', report: { ...report, testsRun }, sessionId: 'T1' });
      expect(r.task.state).toBe('building');
      expect(r.task.testRetries).toBe(1);
      expect(kinds(r)).toEqual(['run_eitri']);
      expect((r.effects[0] as { prompt: string }).prompt).toContain('(empty)');
    });

    it('a failing report at the limit escalates to the owner without pushing', () => {
      const r = run(base('building', { testRetries: MAX_TEST_RETRIES, sessions: { eitri: 'T0' } }), { type: 'eitri_finished', report: failing, sessionId: 'T3' });
      expect(r.task.state).toBe('awaiting_decision');
      expect(r.task.decisionReason).toBe('tests_failed');
      expect(r.task.decisionDetail).toContain('npm test (2 failed)');
      expect(r.task.decisionDetail).toContain('flaky db test');
      expect(r.task.lastReport).toEqual(failing);
      expect(r.task.sessions.eitri).toBe('T3');
      expect(kinds(r)).toEqual(['release_eitri', 'notify_owner']);
    });

    it('omits the concerns from the detail when there are none', () => {
      const r = run(base('building', { testRetries: MAX_TEST_RETRIES }), { type: 'eitri_finished', report: { ...failing, concerns: [] }, sessionId: 'T3' });
      expect(r.task.decisionDetail).toContain('npm test (2 failed)');
      expect(r.task.decisionDetail).not.toContain('Concerns');
    });

    it('a passing report behaves as before', () => {
      const r = run(base('building', { testRetries: 1 }), { type: 'eitri_finished', report, sessionId: 'T1' });
      expect(r.task.state).toBe('reviewing');
      expect(kinds(r)).toEqual(['push_and_open_pr']);
    });

    it('a failing report during a Forseti fix round does not touch the PR', () => {
      const r = run(base('building', { fixRound: 1, prNumber: 9 }), { type: 'eitri_finished', report: failing, sessionId: 'T1' });
      expect(r.task.state).toBe('building');
      expect(kinds(r)).toEqual(['run_eitri']);
    });

    it('testRetries resets on eitri_dispatched', () => {
      const r = run(base('queued', { refined, handoffCount: 1, testRetries: 2 }), { type: 'eitri_dispatched' });
      expect(r.task.testRetries).toBe(0);
    });

    it('testRetries resets on a Forseti fix verdict', () => {
      const r = run(base('reviewing', { testRetries: 2 }), { type: 'forseti_verdict', verdict: verdict('fix'), sessionId: 'F1' });
      expect(r.task.state).toBe('building');
      expect(r.task.testRetries).toBe(0);
    });

    it('testRetries resets on owner_fix_merge', () => {
      const r = run(base('approved', { testRetries: 2, refined }), { type: 'owner_fix_merge' });
      expect(r.task.testRetries).toBe(0);
    });

    it.each([
      ['eitri', 'queued'],
      ['mimir', 'refining'],
      ['discard', 'discarded'],
    ] as const)('from tests_failed the owner choice %s works', (choice, state) => {
      const t = base('awaiting_decision', { decisionReason: 'tests_failed', refined, issueNumber: 7, testRetries: 2 });
      expect(run(t, { type: 'owner_decision', choice }).task.state).toBe(state);
    });
  });

  describe("a blocked report (Eitri cannot build the task as specified)", () => {
    const blockedReport: EitriReport = {
      summary: 'cannot do it', filesChanged: [], testsRun: '', testsPassed: false, concerns: [],
      outcome: 'blocked', blocked: { reason: 'criteria 2 and 4 conflict in src/a.ts', suggestedChanges: ['drop criterion 4', 'allow X in the out-of-scope list'] },
    };
    const finish = (t: Task, report: EitriReport = blockedReport) => run(t, { type: 'eitri_finished', report, sessionId: 'T1' });

    it('MAX_BLOCKED_BOUNCES is 2', () => {
      expect(MAX_BLOCKED_BOUNCES).toBe(2);
    });

    it.each([undefined, 0, 1])('below the cap (blockedBounces %s) goes back to Mímir, skipping the test gate, push and review', (n) => {
      const r = finish(base('building', { refined, ...(n === undefined ? {} : { blockedBounces: n }), sessions: { eitri: 'T0' }, testRetries: 1 }));
      expect(r.task.state).toBe('refining');
      expect(r.task.blockedBounces).toBe((n ?? 0) + 1);
      expect(r.task.lastReport).toEqual(blockedReport);
      expect(r.task.sessions.eitri).toBe('T1');
      expect(r.task.testRetries).toBe(1);
      expect(kinds(r)).toEqual(['import_eitri_work', 'release_eitri', 'notify_owner', 'run_mimir']);
      const prompt = (r.effects.find((e) => e.kind === 'run_mimir') as { prompt: string }).prompt;
      expect(prompt).toContain('criteria 2 and 4 conflict in src/a.ts');
      expect(prompt).toContain('- drop criterion 4');
      expect(prompt).toContain('- allow X in the out-of-scope list');
      expect(prompt).toMatch(/revise the refined task/);
      const note = (r.effects.find((e) => e.kind === 'notify_owner') as { message: string }).message;
      expect(note).toContain("Eitri can't build it as specified");
      expect(note).toContain('criteria 2 and 4 conflict');
    });

    it('adds no owner conversation entry, and Mímir\'s reply then goes to refinement_review', () => {
      const r = finish(base('building', { refined }));
      expect(r.task.conversation).toEqual([]);
      const next = run(r.task, { type: 'mimir_replied', reply, sessionId: 'S1' });
      expect(next.task.state).toBe('refinement_review');
      expect(kinds(next)).toEqual([]);
      expect(() => run(r.task, { type: 'handoff' })).toThrow(InvalidTransition);
      expect(run(next.task, { type: 'handoff' }).task.state).toBe('queued');
    });

    it('a blocked report with failing tests still takes the blocked path', () => {
      const r = finish(base('building', { testRetries: MAX_TEST_RETRIES }), { ...blockedReport, testsPassed: false, testsRun: 'npm test (3 failed)' });
      expect(r.task.state).toBe('refining');
      expect(kinds(r)).not.toContain('push_and_open_pr');
      expect(kinds(r)).not.toContain('run_forseti');
      expect(kinds(r)).not.toContain('run_eitri');
    });

    it.each([{ blocked: undefined }, { blocked: { reason: '  \n', suggestedChanges: [] } }])('a missing or blank reason uses the summary (%j)', ({ blocked }) => {
      const r = finish(base('building', { refined }), { ...blockedReport, summary: 'the summary is the reason', blocked });
      expect(r.task.state).toBe('refining');
      const prompt = (r.effects.find((e) => e.kind === 'run_mimir') as { prompt: string }).prompt;
      expect(prompt).toContain('the summary is the reason');
    });

    it('at the cap the owner is asked (eitri_blocked) without Mímir, push or review', () => {
      const r = finish(base('building', { refined, blockedBounces: MAX_BLOCKED_BOUNCES, sessions: { eitri: 'T0' } }));
      expect(r.task.state).toBe('awaiting_decision');
      expect(r.task.decisionReason).toBe('eitri_blocked');
      expect(r.task.decisionDetail).toContain('criteria 2 and 4 conflict in src/a.ts');
      expect(r.task.decisionDetail).toContain('drop criterion 4');
      expect(r.task.blockedBounces).toBe(MAX_BLOCKED_BOUNCES);
      expect(r.task.lastReport).toEqual(blockedReport);
      expect(r.task.sessions.eitri).toBe('T1');
      expect(kinds(r)).toEqual(['import_eitri_work', 'release_eitri', 'notify_owner']);
      expect((r.effects.find((e) => e.kind === 'notify_owner') as { message: string }).message).toBe(
        `Task t1: Eitri needs your decision: Eitri cannot build the task as specified, even after ${MAX_BLOCKED_BOUNCES} revisions. Recommends: send back to Mímir.`,
      );
    });

    it('a report with outcome done, or without outcome, behaves as before', () => {
      for (const rep of [report, { ...report, outcome: 'done' as const }]) {
        const r = finish(base('building', { blockedBounces: MAX_BLOCKED_BOUNCES }), rep);
        expect(r.task.state).toBe('reviewing');
        expect(kinds(r)).toEqual(['push_and_open_pr']);
        expect(r.task.blockedBounces).toBe(MAX_BLOCKED_BOUNCES);
      }
    });

    it("owner_decision 'mimir' from eitri_blocked sends Eitri's last blocked report and the owner's notes, not Forseti's verdict", () => {
      const t = base('awaiting_decision', {
        decisionReason: 'eitri_blocked', refined, lastReport: blockedReport, lastVerdict: verdict('fix'), blockedBounces: MAX_BLOCKED_BOUNCES,
      });
      const r = run(t, { type: 'owner_decision', choice: 'mimir', notes: 'please drop criterion 4' });
      expect(r.task.state).toBe('refining');
      expect(r.task.decisionReason).toBeUndefined();
      expect(r.task.blockedBounces).toBe(MAX_BLOCKED_BOUNCES);
      const prompt = (r.effects[0] as { prompt: string }).prompt;
      expect(prompt).toContain('criteria 2 and 4 conflict in src/a.ts');
      expect(prompt).toContain('- allow X in the out-of-scope list');
      expect(prompt).toContain('please drop criterion 4');
      expect(prompt).not.toContain('Review verdict');
      expect(prompt).not.toContain('bad');
    });

    it("owner_decision 'eitri' from eitri_blocked still queues Eitri", () => {
      const t = base('awaiting_decision', { decisionReason: 'eitri_blocked', refined, issueNumber: 7, lastReport: blockedReport, lastVerdict: verdict('fix') });
      const r = run(t, { type: 'owner_decision', choice: 'eitri' });
      expect(r.task.state).toBe('queued');
      expect(r.task.ownerFindings).toBeUndefined();
    });
  });

  it('reviewing + pr_ready → reviewing', () => {
    const r = run(base('reviewing'), { type: 'pr_ready', prNumber: 9 });
    expect(r.task.state).toBe('reviewing');
    expect(r.task.prNumber).toBe(9);
    expect(r.effects).toEqual([{ kind: 'run_forseti' }]);
  });

  it('reviewing + forseti_verdict approve → approved', () => {
    const v = verdict('approve');
    const r = run(base('reviewing', { prNumber: 9 }), { type: 'forseti_verdict', verdict: v, sessionId: 'F1' });
    expect(r.task.state).toBe('approved');
    expect(r.task.lastVerdict).toEqual(v);
    expect(r.task.sessions.forseti).toBe('F1');
    expect(kinds(r)).toEqual(['post_review', 'release_eitri', 'notify_owner']);
  });

  describe('the in-flight flag on run_eitri', () => {
    const eitriEffect = (r: ReturnType<typeof run>) => r.effects.find((e) => e.kind === 'run_eitri') as { kind: 'run_eitri'; withInFlight?: true };
    const failingReport: EitriReport = { summary: 's', filesChanged: [], testsRun: 'npm test', testsPassed: false, concerns: [] };

    it('eitri_dispatched sets it', () => {
      expect(eitriEffect(run(base('queued', { refined, handoffCount: 1 }), { type: 'eitri_dispatched' })).withInFlight).toBe(true);
    });
    it('a test retry does not', () => {
      const r = run(base('building'), { type: 'eitri_finished', report: failingReport, sessionId: 'T1' });
      expect(eitriEffect(r)).toBeDefined();
      expect(eitriEffect(r).withInFlight).toBeUndefined();
    });
    it('a fix round does not', () => {
      const r = run(base('reviewing'), { type: 'forseti_verdict', verdict: verdict('fix'), sessionId: 'F1' });
      expect(eitriEffect(r)).toBeDefined();
      expect(eitriEffect(r).withInFlight).toBeUndefined();
    });
    it('budget_raised does not, whether the run had started or not', () => {
      for (const pausedPrompt of [undefined, 'Build the thing']) {
        const r = run(base('paused_budget', { pausedFrom: 'building', pausedPrompt }), { type: 'budget_raised' });
        expect(eitriEffect(r)).toBeDefined();
        expect(eitriEffect(r).withInFlight).toBeUndefined();
      }
    });
  });

  it('reviewing + fix at fixRound 0 → building', () => {
    const v = verdict('fix');
    const r = run(base('reviewing'), { type: 'forseti_verdict', verdict: v, sessionId: 'F1' });
    expect(r.task.state).toBe('building');
    expect(r.task.fixRound).toBe(1);
    expect(kinds(r)).toEqual(['post_review', 'run_eitri']);
    expect(r.effects[1]).toEqual({ kind: 'run_eitri', prompt: renderFindings(v) });
  });

  it('reviewing + fix at fixRound 2 → awaiting_decision(fix_cap_reached)', () => {
    const r = run(base('reviewing', { fixRound: 2 }), { type: 'forseti_verdict', verdict: verdict('fix'), sessionId: 'F1' });
    expect(r.task.state).toBe('awaiting_decision');
    expect(r.task.decisionReason).toBe('fix_cap_reached');
    expect(r.task.fixRound).toBe(2);
    expect(kinds(r)).toEqual(['post_review', 'release_eitri', 'notify_owner']);
  });

  it('reviewing + re_refine → awaiting_decision(re_refine)', () => {
    const r = run(base('reviewing'), { type: 'forseti_verdict', verdict: verdict('re_refine'), sessionId: 'F1' });
    expect(r.task.state).toBe('awaiting_decision');
    expect(r.task.decisionReason).toBe('re_refine');
    expect(kinds(r)).toEqual(['post_review', 'release_eitri', 'notify_owner']);
  });

  it('awaiting_decision + owner_decision mimir → refining', () => {
    const v = verdict('re_refine');
    const t = base('awaiting_decision', { decisionReason: 're_refine', lastVerdict: v });
    const r = run(t, { type: 'owner_decision', choice: 'mimir', notes: 'rethink' });
    expect(r.task.state).toBe('refining');
    expect(kinds(r)).toEqual(['run_mimir']);
    const p = (r.effects[0] as { prompt: string }).prompt;
    expect(p).toContain('bad');
    expect(p).toContain('rethink');
    expect(p).toMatch(/re-refinement/);
  });

  it('awaiting_decision + owner_decision eitri → queued', () => {
    const t = base('awaiting_decision', { decisionReason: 'fix_cap_reached', fixRound: 2, refined, issueNumber: 7 });
    const r = run(t, { type: 'owner_decision', choice: 'eitri', notes: 'try again' });
    expect(r.task.state).toBe('queued');
    expect(r.task.fixRound).toBe(0);
    expect(r.task.ownerNotes).toBe('try again');
    expect(r.effects).toEqual([{ kind: 'enqueue', front: true }]);
  });

  it('awaiting_decision + owner_decision eitri without an issue records the handoff before queueing', () => {
    const t = base('awaiting_decision', { decisionReason: 'error', refined });
    const r = run(t, { type: 'owner_decision', choice: 'eitri' });
    expect(r.task.state).toBe('queued');
    expect(r.effects).toEqual([{ kind: 'record_handoff' }, { kind: 'enqueue', front: true }]);
  });

  it('awaiting_decision + owner_decision eitri without a refined task is rejected', () => {
    const t = base('awaiting_decision', { decisionReason: 'error' });
    expect(() => run(t, { type: 'owner_decision', choice: 'eitri' })).toThrow(InvalidTransition);
  });

  it('awaiting_decision + owner_decision discard → discarded', () => {
    const r = run(base('awaiting_decision'), { type: 'owner_decision', choice: 'discard' });
    expect(r.task.state).toBe('discarded');
    expect(r.effects).toEqual([{ kind: 'discard_cleanup' }]);
  });

  it.each(['refining', 'building', 'reviewing'] as const)('%s + budget_exceeded → paused_budget', (state) => {
    const r = run(base(state), { type: 'budget_exceeded' });
    expect(r.task.state).toBe('paused_budget');
    expect(r.task.pausedFrom).toBe(state);
    expect(r.effects).toEqual([]);
  });

  it('paused_budget + budget_raised → refining re-emits run_mimir', () => {
    const r = run(base('paused_budget', { pausedFrom: 'refining' }), { type: 'budget_raised' });
    expect(r.task.state).toBe('refining');
    expect(r.task.pausedFrom).toBeUndefined();
    expect(r.effects).toEqual([{ kind: 'run_mimir', prompt: 'Continue where you left off.' }]);
  });
  it('paused_budget + budget_raised → building re-emits run_eitri', () => {
    const r = run(base('paused_budget', { pausedFrom: 'building' }), { type: 'budget_raised' });
    expect(r.task.state).toBe('building');
    expect(r.effects).toEqual([{ kind: 'run_eitri', prompt: 'Continue where you left off.' }]);
  });
  it('budget_exceeded before the run started keeps its prompt for the resume', () => {
    const r = run(base('building'), { type: 'budget_exceeded', unstartedPrompt: 'Build the thing' });
    expect(r.task.pausedFrom).toBe('building');
    expect(r.task.pausedPrompt).toBe('Build the thing');
  });
  it('budget_exceeded records when the usage window resets, and the resume clears it', () => {
    const paused = run(base('building'), { type: 'budget_exceeded', resumeAt: '2026-12-07T15:00:00.000Z' });
    expect(paused.task.resumeAt).toBe('2026-12-07T15:00:00.000Z');
    expect(run(paused.task, { type: 'budget_raised' }).task.resumeAt).toBeUndefined();
    expect(run(paused.task, { type: 'owner_stop' }).task.resumeAt).toBeUndefined();
  });
  it('paused_budget + budget_raised resumes a run that never started with its own prompt', () => {
    const r = run(base('paused_budget', { pausedFrom: 'building', pausedPrompt: 'Build the thing' }), { type: 'budget_raised' });
    expect(r.task.state).toBe('building');
    expect(r.task.pausedPrompt).toBeUndefined();
    expect(r.effects).toEqual([{ kind: 'run_eitri', prompt: 'Build the thing' }]);
  });
  it('paused_budget + budget_raised → reviewing re-emits run_forseti', () => {
    const r = run(base('paused_budget', { pausedFrom: 'reviewing' }), { type: 'budget_raised' });
    expect(r.task.state).toBe('reviewing');
    expect(kinds(r)).toEqual(['run_forseti']);
    expect(r.effects).toEqual([{ kind: 'run_forseti', resumed: true }]); // a resume reads the CI once and never waits
  });

  it('paused_budget + owner_stop → awaiting_decision(stopped)', () => {
    const r = run(base('paused_budget', { pausedFrom: 'building' }), { type: 'owner_stop' });
    expect(r.task.state).toBe('awaiting_decision');
    expect(r.task.decisionReason).toBe('stopped');
    expect(r.task.pausedFrom).toBeUndefined();
    expect(kinds(r)).toEqual(['release_eitri', 'notify_owner']);
  });

  it.each(['refining', 'building', 'reviewing'] as const)('%s + owner_stop → awaiting_decision(stopped)', (state) => {
    const r = run(base(state), { type: 'owner_stop' });
    expect(r.task.state).toBe('awaiting_decision');
    expect(r.task.decisionReason).toBe('stopped');
    expect(kinds(r)).toEqual(['abort_run', 'release_eitri', 'notify_owner']);
  });

  it('queued + owner_stop → awaiting_decision(stopped), queuePosition cleared', () => {
    const r = run(base('queued', { queuePosition: 2 }), { type: 'owner_stop' });
    expect(r.task.state).toBe('awaiting_decision');
    expect(r.task.decisionReason).toBe('stopped');
    expect(r.task.queuePosition).toBeUndefined();
    expect(kinds(r)).toEqual(['notify_owner']);
  });

  it.each(['refining', 'building', 'reviewing'] as const)('%s + run_failed → awaiting_decision(error)', (state) => {
    const r = run(base(state), { type: 'run_failed', error: 'boom' });
    expect(r.task.state).toBe('awaiting_decision');
    expect(r.task.decisionReason).toBe('error');
    expect(r.task.decisionDetail).toBe('boom');
    expect(kinds(r)).toEqual(['release_eitri', 'notify_owner']);
  });

  it('queued + run_failed → awaiting_decision(error) and leaves the queue', () => {
    const r = run(base('queued', { queuePosition: 2 }), { type: 'run_failed', error: 'GitHub down' });
    expect(r.task.state).toBe('awaiting_decision');
    expect(r.task.decisionReason).toBe('error');
    expect(r.task.decisionDetail).toBe('GitHub down');
    expect(r.task.queuePosition).toBeUndefined();
    expect(kinds(r)).toEqual(['release_eitri', 'notify_owner']);
  });

  it.each(['refining', 'building', 'reviewing'] as const)('%s + interrupted → awaiting_decision(interrupted)', (state) => {
    const r = run(base(state), { type: 'interrupted' });
    expect(r.task.state).toBe('awaiting_decision');
    expect(r.task.decisionReason).toBe('interrupted');
    expect(kinds(r)).toEqual(['release_eitri', 'notify_owner']);
  });

  it.each([
    ['reviewing', true, 'merged', ['abort_run', 'release_eitri']],
    ['building', false, 'closed', ['abort_run', 'release_eitri']],
    ['approved', true, 'merged', ['release_eitri']],
    ['awaiting_decision', false, 'closed', ['release_eitri']],
  ] as const)('%s + pr_closed(merged=%s) → %s', (state, merged, to, fx) => {
    const r = run(base(state, { prNumber: 7 }), { type: 'pr_closed', merged });
    expect(r.task.state).toBe(to);
    expect(kinds(r)).toEqual([...fx]);
  });

  it.each(['merged', 'closed', 'discarded'] as const)('pr_closed in %s throws', (state) => {
    expect(() => run(base(state, { prNumber: 7 }), { type: 'pr_closed', merged: true })).toThrow(InvalidTransition);
  });
  it('pr_closed without prNumber throws', () => {
    expect(() => run(base('reviewing'), { type: 'pr_closed', merged: true })).toThrow(InvalidTransition);
  });

  it('merge_done in approved → merged with only release_eitri (no effect merges)', () => {
    const r = run(base('approved', { prNumber: 7 }), { type: 'merge_done', sha: 'abc', method: 'squash' });
    expect(r.task.state).toBe('merged');
    expect(r.task.updatedAt).toBe(LATER);
    expect(kinds(r)).toEqual(['release_eitri']);
  });
  it.each([
    'refining', 'refinement_review', 'queued', 'building', 'reviewing', 'awaiting_decision', 'paused_budget', 'merged', 'closed', 'discarded',
  ] as const)('merge_done in %s throws', (state) => {
    expect(() => run(base(state, { prNumber: 7 }), { type: 'merge_done', sha: 'abc', method: 'merge' })).toThrow(InvalidTransition);
  });
  it('a merged task takes no pr_closed after merge_done', () => {
    const merged = run(base('approved', { prNumber: 7 }), { type: 'merge_done', sha: 'abc', method: 'rebase' }).task;
    expect(() => run(merged, { type: 'pr_closed', merged: true })).toThrow(InvalidTransition);
  });
});

describe('scenarios', () => {
  it('full happy path', () => {
    let r = newTask({ id: 't1', repo: 'o/r', source: { kind: 'prompt' }, prompt: 'p', now: NOW });
    const steps: TaskEvent[] = [
      { type: 'mimir_replied', reply, sessionId: 'S' },
      { type: 'handoff' },
      { type: 'eitri_dispatched' },
      { type: 'eitri_finished', report, sessionId: 'T' },
      { type: 'pr_ready', prNumber: 5 },
      { type: 'forseti_verdict', verdict: verdict('approve'), sessionId: 'F' },
    ];
    for (const e of steps) r = transition(r.task, e, now);
    expect(r.task.state).toBe('approved');
    expect(r.task.fixRound).toBe(0);
  });

  it('two fix rounds then escalate', () => {
    let t = base('reviewing', { prNumber: 5 });
    const eitriRuns: number[] = [];
    for (let i = 0; i < 3; i++) {
      if (t.state === 'building') t = run(t, { type: 'eitri_finished', report, sessionId: 'T' }).task;
      if (i > 0) t = run(t, { type: 'pr_ready', prNumber: 5 }).task;
      const r = run(t, { type: 'forseti_verdict', verdict: verdict('fix'), sessionId: 'F' });
      if (r.effects.some((e) => e.kind === 'run_eitri')) eitriRuns.push(r.task.fixRound);
      t = r.task;
      if (i < 2) expect(t.state).toBe('building');
    }
    expect(eitriRuns).toEqual([1, 2]);
    expect(t.state).toBe('awaiting_decision');
    expect(t.decisionReason).toBe('fix_cap_reached');
  });

  it('back to Mímir keeps PR and branch', () => {
    const t = base('awaiting_decision', { decisionReason: 're_refine', prNumber: 7, branch: 'heimdall/3-x', refined, handoffCount: 1, fixRound: 1 });
    let r = run(t, { type: 'owner_decision', choice: 'mimir' });
    expect(r.task.state).toBe('refining');
    expect(r.task.prNumber).toBe(7);
    expect(r.task.branch).toBe('heimdall/3-x');
    r = run(r.task, { type: 'mimir_replied', reply, sessionId: 'S2' });
    r = run(r.task, { type: 'handoff' });
    expect(r.task.handoffCount).toBe(2);
    expect(r.task.fixRound).toBe(0);
  });

  it('back to Eitri resets rounds and goes to front', () => {
    const r = run(base('awaiting_decision', { fixRound: 2, decisionReason: 'fix_cap_reached', refined }), { type: 'owner_decision', choice: 'eitri' });
    expect(r.task.fixRound).toBe(0);
    expect(r.effects).toContainEqual({ kind: 'enqueue', front: true });
  });

  it('invalid event throws', () => {
    expect(() => run(base('building'), { type: 'handoff' })).toThrow(InvalidTransition);
  });

  it('transition is pure', () => {
    const t = base('reviewing', { prNumber: 5 });
    const copy = structuredClone(t);
    run(t, { type: 'forseti_verdict', verdict: verdict('fix'), sessionId: 'F' });
    expect(t).toEqual(copy);
  });

  it('default now produces an ISO timestamp', () => {
    const r = transition(base('refining'), { type: 'mimir_replied', reply, sessionId: 'S' });
    expect(new Date(r.task.updatedAt).toISOString()).toBe(r.task.updatedAt);
    expect(r.task.updatedAt).not.toBe(NOW);
  });
});

describe('holdsEitri', () => {
  it('is true for building, reviewing, and paused_budget from those', () => {
    expect(holdsEitri('building')).toBe(true);
    expect(holdsEitri('reviewing')).toBe(true);
    expect(holdsEitri('paused_budget', 'building')).toBe(true);
    expect(holdsEitri('paused_budget', 'reviewing')).toBe(true);
  });
  it('is false otherwise', () => {
    expect(holdsEitri('paused_budget', 'refining')).toBe(false);
    expect(holdsEitri('paused_budget')).toBe(false);
    for (const s of ['refining', 'refinement_review', 'queued', 'awaiting_decision', 'approved', 'merged', 'closed', 'discarded'] as const) {
      expect(holdsEitri(s)).toBe(false);
    }
  });
});

describe('renderers', () => {
  it('renderRefinedTask renders markdown', () => {
    const s = renderRefinedTask(refined);
    expect(s).toContain('# Add widget');
    expect(s).toContain('- it works');
    expect(s).toContain('gadgets');
  });
  it('renderFindings renders location and suggestion', () => {
    const s = renderFindings(verdict('fix'));
    expect(s).toContain('a.ts:3');
    expect(s).toContain('fix it');
  });
});

describe('every move into awaiting_decision appends one agent report (see agentReport.test.ts for their content)', () => {
  const failing: EitriReport = { ...report, testsPassed: false, testsRun: 'vitest (1 failed)' };
  const cases: Array<[string, Task, TaskEvent, AgentFrom]> = [
    ['fix_cap_reached', base('reviewing', { fixRound: 2, refined }), { type: 'forseti_verdict', verdict: verdict('fix'), sessionId: 'F' }, 'forseti'],
    ['re_refine', base('reviewing', { refined }), { type: 'forseti_verdict', verdict: verdict('re_refine'), sessionId: 'F' }, 'forseti'],
    ['tests_failed', base('building', { refined, testRetries: MAX_TEST_RETRIES }), { type: 'eitri_finished', report: failing, sessionId: 'T' }, 'eitri'],
    ['error', base('refining'), { type: 'run_failed', error: 'boom' }, 'mimir'],
    ['error', base('queued', { refined }), { type: 'run_failed', error: 'boom' }, 'heimdall'],
    ['interrupted', base('reviewing', { refined }), { type: 'interrupted' }, 'forseti'],
    ['stopped', base('building', { refined }), { type: 'owner_stop' }, 'eitri'],
    ['stopped', base('paused_budget', { refined, pausedFrom: 'refining' }), { type: 'owner_stop' }, 'mimir'],
    ['stopped', base('queued', { refined }), { type: 'owner_stop' }, 'heimdall'],
    ['eitri_blocked', base('building', { refined, blockedBounces: MAX_BLOCKED_BOUNCES }), { type: 'eitri_finished', report: { ...report, outcome: 'blocked', blocked: { reason: 'cannot', suggestedChanges: [] } }, sessionId: 'T' }, 'eitri'],
    ['conflict_cap_reached', base('reviewing', { refined, conflictRounds: MAX_CONFLICT_ROUNDS }), { type: 'merge_conflict', base: 'main' }, 'heimdall'],
    ['conflict_cap_reached', base('approved', { refined, conflictRounds: MAX_CONFLICT_ROUNDS }), { type: 'merge_conflict', base: 'main' }, 'heimdall'],
  ];

  it.each(cases)('%s from %s', (reason, task, event, from) => {
    const r = run(task, event);
    expect(r.task.decisionReason).toBe(reason);
    const added = r.task.conversation.slice(task.conversation.length);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ role: 'report', ts: LATER, report: { reason, from } });
    expect(r.effects.filter((e) => e.kind === 'notify_owner')).toHaveLength(1);
  });
});
