import { describe, it, expect } from 'vitest';
import { transition } from '../../src/tasks/stateMachine.ts';
import { buildAgentReport, readEscalation, reportNotification } from '../../src/tasks/agentReport.ts';
import { MAX_BLOCKED_BOUNCES, MAX_CONFLICT_ROUNDS, MAX_FIX_ROUNDS, MAX_TEST_RETRIES } from '../../src/tasks/types.ts';
import type { AgentReport, DecisionReason, RefinedTask, Task, TaskEvent, TaskState, EitriReport, Verdict } from '../../src/tasks/types.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const LATER = '2026-01-02T00:00:00.000Z';
const now = () => LATER;

const refined: RefinedTask = {
  title: 'Add widget', goal: 'Make a widget', context: 'ctx',
  acceptanceCriteria: ['it works'], outOfScope: ['gadgets'], notesForEitri: 'be careful',
};
const failing: EitriReport = {
  summary: 'Built the widget', filesChanged: ['a.ts'], testsRun: 'npm test (2 failed)', testsPassed: false, concerns: ['flaky db test'],
};
const blockedReport: EitriReport = {
  summary: 'Cannot build it', filesChanged: [], testsRun: '', testsPassed: false, concerns: [], outcome: 'blocked',
  blocked: { reason: 'The criteria contradict each other', suggestedChanges: ['Drop the second criterion'] },
};
const fixVerdict = (extra: Partial<Verdict> = {}): Verdict => ({
  verdict: 'fix', summary: 'Two things remain',
  findings: [
    { severity: 'blocker', file: 'a.ts', line: 3, explanation: 'null is not handled' },
    { severity: 'minor', explanation: 'naming is off' },
  ],
  ...extra,
});

function base(state: TaskState, extra: Partial<Task> = {}): Task {
  return {
    id: 't1', repo: 'o/r', state, source: { kind: 'prompt' }, fixRound: 0, handoffCount: 0, conversation: [],
    sessions: {}, createdAt: NOW, updatedAt: NOW, ...extra,
  };
}

/** Run the event and return the one report it must append. */
function reportOf(task: Task, event: TaskEvent): { report: AgentReport; result: ReturnType<typeof transition> } {
  const result = transition(task, event, now);
  expect(result.task.state).toBe('awaiting_decision');
  const added = result.task.conversation.slice(task.conversation.length);
  expect(added).toHaveLength(1);
  const entry = added[0]!;
  if (entry.role !== 'report') throw new Error(`expected a report entry, got ${entry.role}`);
  expect(entry.ts).toBe(LATER);
  expect(entry.report.reason).toBe(result.task.decisionReason);
  return { report: entry.report, result };
}

const notifications = (r: ReturnType<typeof transition>) => r.effects.flatMap((e) => (e.kind === 'notify_owner' ? [e.message] : []));

describe('a report whenever the task waits on the owner', () => {
  const REASONS: Array<[DecisionReason, TaskState, TaskEvent, Partial<Task>]> = [
    ['fix_cap_reached', 'reviewing', { type: 'forseti_verdict', verdict: fixVerdict(), sessionId: 'F' }, { fixRound: MAX_FIX_ROUNDS }],
    ['re_refine', 'reviewing', { type: 'forseti_verdict', verdict: { ...fixVerdict(), verdict: 're_refine' }, sessionId: 'F' }, {}],
    ['tests_failed', 'building', { type: 'eitri_finished', report: failing, sessionId: 'T' }, { testRetries: MAX_TEST_RETRIES }],
    ['error', 'building', { type: 'run_failed', error: 'boom' }, {}],
    ['interrupted', 'building', { type: 'interrupted' }, {}],
    ['stopped', 'building', { type: 'owner_stop' }, {}],
    ['eitri_blocked', 'building', { type: 'eitri_finished', report: blockedReport, sessionId: 'T' }, { blockedBounces: MAX_BLOCKED_BOUNCES }],
    ['conflict_cap_reached', 'reviewing', { type: 'merge_conflict', base: 'main' }, { conflictRounds: MAX_CONFLICT_ROUNDS }],
    ['conflict_cap_reached', 'approved', { type: 'merge_conflict', base: 'main' }, { conflictRounds: MAX_CONFLICT_ROUNDS }],
  ];

  it.each(REASONS)('%s appends exactly one report and exactly one notification', (reason, state, event, extra) => {
    const { report, result } = reportOf(base(state, extra), event);
    expect(result.task.decisionReason).toBe(reason);
    expect(report.reason).toBe(reason);
    expect(report.happened).not.toBe('');
    expect(report.blocking).not.toBe('');
    expect(report.recommendationReason).not.toBe('');
    expect(notifications(result)).toEqual([reportNotification('t1', report)]);
  });

  it('keeps the earlier conversation and the decisionDetail as before', () => {
    const owner = { role: 'owner' as const, text: 'hi', ts: NOW };
    const r = transition(base('building', { conversation: [owner] }), { type: 'run_failed', error: 'boom' }, now);
    expect(r.task.conversation[0]).toEqual(owner);
    expect(r.task.conversation).toHaveLength(2);
    expect(r.task.decisionDetail).toBe('boom');
  });

  describe('who is reporting', () => {
    it.each([
      ['refining', 'mimir'], ['building', 'eitri'], ['reviewing', 'forseti'], ['queued', 'heimdall'],
    ] as const)('a run_failed in %s is reported by %s', (state, from) => {
      expect(reportOf(base(state), { type: 'run_failed', error: 'boom' }).report.from).toBe(from);
    });

    it.each([['refining', 'mimir'], ['building', 'eitri'], ['reviewing', 'forseti']] as const)('an interrupted %s is reported by %s', (state, from) => {
      expect(reportOf(base(state), { type: 'interrupted' }).report.from).toBe(from);
    });

    it.each([
      ['refining', 'mimir'], ['building', 'eitri'], ['reviewing', 'forseti'], ['queued', 'heimdall'],
    ] as const)('an owner_stop in %s is reported by %s', (state, from) => {
      expect(reportOf(base(state), { type: 'owner_stop' }).report.from).toBe(from);
    });

    it.each([['refining', 'mimir'], ['building', 'eitri'], ['reviewing', 'forseti']] as const)(
      'an owner_stop in paused_budget (paused from %s) is reported by %s', (pausedFrom, from) => {
        expect(reportOf(base('paused_budget', { pausedFrom }), { type: 'owner_stop' }).report.from).toBe(from);
      });

    it('fix_cap_reached and re_refine are Forseti, tests_failed is Eitri', () => {
      expect(reportOf(base('reviewing', { fixRound: MAX_FIX_ROUNDS }), { type: 'forseti_verdict', verdict: fixVerdict(), sessionId: 'F' }).report.from).toBe('forseti');
      expect(reportOf(base('reviewing'), { type: 'forseti_verdict', verdict: { ...fixVerdict(), verdict: 're_refine' }, sessionId: 'F' }).report.from).toBe('forseti');
      expect(reportOf(base('building', { testRetries: MAX_TEST_RETRIES }), { type: 'eitri_finished', report: failing, sessionId: 'T' }).report.from).toBe('eitri');
    });
  });

  describe('the recommendation', () => {
    const events: Array<[string, TaskState, TaskEvent, Partial<Task>]> = [
      ['tests_failed', 'building', { type: 'eitri_finished', report: failing, sessionId: 'T' }, { testRetries: MAX_TEST_RETRIES }],
      ['error', 'building', { type: 'run_failed', error: 'boom' }, {}],
      ['error (queued)', 'queued', { type: 'run_failed', error: 'GitHub down' }, {}],
      ['interrupted', 'reviewing', { type: 'interrupted' }, {}],
      ['stopped', 'refining', { type: 'owner_stop' }, {}],
      ['stopped (queued)', 'queued', { type: 'owner_stop' }, {}],
      ['stopped (paused)', 'paused_budget', { type: 'owner_stop' }, { pausedFrom: 'building' }],
    ];

    it.each(events)('%s recommends Eitri when there is a refined task', (_name, state, event, extra) => {
      expect(reportOf(base(state, { refined, ...extra }), event).report.recommendation).toBe('eitri');
    });

    it.each(events)('%s recommends Mímir when there is no refined task', (_name, state, event, extra) => {
      expect(reportOf(base(state, extra), event).report.recommendation).toBe('mimir');
    });

    it('re_refine always recommends Mímir', () => {
      const event: TaskEvent = { type: 'forseti_verdict', verdict: { ...fixVerdict(), verdict: 're_refine' }, sessionId: 'F' };
      expect(reportOf(base('reviewing', { refined }), event).report.recommendation).toBe('mimir');
      expect(reportOf(base('reviewing'), event).report.recommendation).toBe('mimir');
    });
  });

  describe('tests_failed', () => {
    it("uses Eitri's last report and says how many automatic retries were made", () => {
      const { report } = reportOf(base('building', { refined, testRetries: MAX_TEST_RETRIES }), { type: 'eitri_finished', report: failing, sessionId: 'T' });
      expect(report.happened).toContain('Built the widget');
      expect(report.blocking).toContain('npm test (2 failed)');
      expect(report.blocking).toContain('flaky db test');
      expect(report.tried.join(' ')).toContain(`${MAX_TEST_RETRIES} automatic retries`);
    });

    it('says so when no tests were reported', () => {
      const { report } = reportOf(base('building', { testRetries: MAX_TEST_RETRIES }), {
        type: 'eitri_finished', report: { ...failing, testsRun: ' ', testsPassed: true, concerns: [] }, sessionId: 'T',
      });
      expect(report.blocking).toContain('(none reported)');
    });
  });

  describe('error, interrupted and stopped', () => {
    it('explain the failure from the error, and from the last progress when there is some', () => {
      const withProgress = reportOf(base('building'), { type: 'run_failed', error: 'sandbox crashed', progress: 'Running the test suite' }).report;
      expect(withProgress.happened).toContain('sandbox crashed');
      expect(withProgress.happened).toContain('Running the test suite');
      expect(withProgress.blocking).toContain('sandbox crashed');
      const without = reportOf(base('building'), { type: 'run_failed', error: 'sandbox crashed' }).report;
      expect(without.happened).toContain('sandbox crashed');
      expect(without.happened).not.toContain('Last progress');
    });

    it('a queued failure is Heimdall failing to hand the task over, not an agent run', () => {
      const { report, result } = reportOf(base('queued', { refined }), { type: 'run_failed', error: 'GitHub: could not record the handoff' });
      expect(report.from).toBe('heimdall');
      expect(report.happened).toContain('handoff');
      expect(notifications(result)[0]).toContain('Heimdall needs your decision');
    });

    it('interrupted and stopped carry the progress too', () => {
      expect(reportOf(base('reviewing'), { type: 'interrupted', progress: 'Reading src/a.ts' }).report.happened).toContain('Reading src/a.ts');
      expect(reportOf(base('refining'), { type: 'owner_stop', progress: 'Searching the repo' }).report.happened).toContain('Searching the repo');
    });

    it('a stop from the queue and from a paused run say where the owner stopped it', () => {
      expect(reportOf(base('queued'), { type: 'owner_stop' }).report.happened).toContain('queue');
      expect(reportOf(base('paused_budget', { pausedFrom: 'reviewing' }), { type: 'owner_stop' }).report.happened).toContain('usage limit');
    });
  });

  describe('fix_cap_reached', () => {
    const capped = (task: Partial<Task>, verdict: Verdict) =>
      reportOf(base('reviewing', { fixRound: MAX_FIX_ROUNDS, ...task }), { type: 'forseti_verdict', verdict, sessionId: 'F' });

    it("holds the last verdict's findings and says how many fix rounds were made", () => {
      const v = fixVerdict();
      const { report } = capped({ refined }, v);
      expect(report.openFindings).toEqual(v.findings);
      expect(report.tried.join(' ')).toContain(`${MAX_FIX_ROUNDS} fix rounds`);
      expect(report.happened).toContain('Two things remain');
    });

    it("uses Forseti's escalation when he gave one", () => {
      const { report } = capped({ refined }, fixVerdict({ escalation: { fixable: true, recommendation: 'eitri', explanation: 'One more round will do it' } }));
      expect(report.fixable).toBe(true);
      expect(report.recommendation).toBe('eitri');
      expect(report.recommendationReason).toBe('One more round will do it');
    });

    it("never recommends Eitri without a refined task, even when Forseti does", () => {
      const { report } = capped({}, fixVerdict({ escalation: { fixable: true, recommendation: 'eitri', explanation: 'One more round' } }));
      expect(report.recommendation).toBe('mimir');
      expect(report.fixable).toBe(true);
      expect(report.recommendationReason).toBe('One more round');
    });

    it('passes on a discard recommendation', () => {
      const { report } = capped({ refined }, fixVerdict({ escalation: { fixable: false, recommendation: 'discard', explanation: 'Not worth it' } }));
      expect(report.recommendation).toBe('discard');
      expect(report.fixable).toBe(false);
    });

    it.each([
      ['absent', undefined],
      ['not an object', 'fixable'],
      ['a missing fixable', { recommendation: 'eitri', explanation: 'x' }],
      ['an unknown recommendation', { fixable: true, recommendation: 'forseti', explanation: 'x' }],
      ['an empty explanation', { fixable: true, recommendation: 'eitri', explanation: ' ' }],
    ])('without a usable escalation (%s): fixability is not judged and Mímir is recommended', (_name, escalation) => {
      const { report } = capped({ refined }, { ...fixVerdict(), escalation } as unknown as Verdict);
      expect(report).not.toHaveProperty('fixable');
      expect(report.blocking).toMatch(/not judged/);
      expect(report.recommendation).toBe('mimir');
    });
  });

  describe('eitri_blocked', () => {
    const event: TaskEvent = { type: 'eitri_finished', report: blockedReport, sessionId: 'T' };
    it("is Eitri's report with his reason and suggested changes, and recommends Mímir", () => {
      const { report, result } = reportOf(base('building', { refined, blockedBounces: MAX_BLOCKED_BOUNCES }), event);
      expect(report.from).toBe('eitri');
      expect(report.happened).toContain('The criteria contradict each other');
      expect(report.blocking).toContain('Drop the second criterion');
      expect(report.tried.join(' ')).toContain(`${MAX_BLOCKED_BOUNCES} times`);
      expect(report.recommendation).toBe('mimir');
      expect(notifications(result)).toHaveLength(1);
      expect(notifications(result)[0]).toContain('Eitri needs your decision');
      expect(result.effects.map((e) => e.kind)).toContain('import_eitri_work');
    });
    it('falls back to the summary when Eitri gave no reason', () => {
      const bare: EitriReport = { ...blockedReport, blocked: undefined };
      expect(reportOf(base('building', { blockedBounces: MAX_BLOCKED_BOUNCES }), { type: 'eitri_finished', report: bare, sessionId: 'T' }).report.happened).toContain('Cannot build it');
    });
  });

  describe('conflict_cap_reached', () => {
    const event: TaskEvent = { type: 'merge_conflict', base: 'develop' };
    it("is Heimdall's report, names the base and the automatic attempts, and recommends Eitri with a refined task", () => {
      const { report, result } = reportOf(base('reviewing', { refined, conflictRounds: MAX_CONFLICT_ROUNDS }), event);
      expect(report.from).toBe('heimdall');
      expect(report.happened).toContain('develop');
      expect(report.tried.join(' ')).toContain(`${MAX_CONFLICT_ROUNDS} automatic attempts`);
      expect(report.recommendation).toBe('eitri');
      expect(notifications(result)).toEqual([
        `Task t1: Heimdall needs your decision: merge conflicts remain after ${MAX_CONFLICT_ROUNDS} automatic attempts. Recommends: send to Eitri.`,
      ]);
    });
    it('never recommends Eitri without a refined task', () => {
      expect(reportOf(base('approved', { conflictRounds: MAX_CONFLICT_ROUNDS }), event).report.recommendation).toBe('mimir');
    });
  });

  describe('re_refine', () => {
    it('says the task itself is wrong and carries the findings', () => {
      const v = { ...fixVerdict(), verdict: 're_refine' as const, summary: 'Criteria contradict' };
      const { report } = reportOf(base('reviewing', { fixRound: 1 }), { type: 'forseti_verdict', verdict: v, sessionId: 'F' });
      expect(report.happened).toContain('Criteria contradict');
      expect(report.openFindings).toEqual(v.findings);
      expect(report.tried.join(' ')).toContain('1 fix round');
    });
  });
});

describe('reportNotification', () => {
  const report = (over: Partial<AgentReport>): AgentReport => ({
    from: 'forseti', reason: 'fix_cap_reached', happened: 'h', tried: [], blocking: 'b', recommendation: 'mimir', recommendationReason: 'r', ...over,
  });

  it('names the task, the agent, the reason and the recommended step', () => {
    expect(reportNotification('t1', report({}))).toBe(
      `Task t1: Forseti needs your decision: findings remain after ${MAX_FIX_ROUNDS} fix rounds. Recommends: send back to Mímir.`,
    );
  });

  it.each([
    [report({ from: 'mimir', reason: 'error' }), 'Mímir needs your decision: the run failed'],
    [report({ from: 'eitri', reason: 'tests_failed', recommendation: 'eitri' }), `Eitri needs your decision: tests still fail after ${MAX_TEST_RETRIES} automatic retries. Recommends: send to Eitri.`],
    [report({ from: 'heimdall', reason: 'error' }), 'Heimdall needs your decision: the handoff failed'],
    [report({ from: 'eitri', reason: 'interrupted' }), 'Eitri needs your decision: the run was interrupted'],
    [report({ from: 'eitri', reason: 'stopped', recommendation: 'discard' }), 'the task was stopped. Recommends: discard.'],
    [report({ reason: 're_refine' }), 'the task needs re-refinement'],
  ])('%#', (r, text) => {
    expect(reportNotification('t1', r)).toContain(text);
  });
});

describe('readEscalation', () => {
  it('returns a well formed escalation and nothing else', () => {
    const e = { fixable: false, recommendation: 'mimir', explanation: 'x' } as const;
    expect(readEscalation(fixVerdict({ escalation: e }))).toEqual(e);
    expect(readEscalation(fixVerdict())).toBeUndefined();
    expect(readEscalation({ ...fixVerdict(), escalation: null } as unknown as Verdict)).toBeUndefined();
  });
});

describe('buildAgentReport', () => {
  it('is pure: the task it is given is not changed', () => {
    const t = base('building', { refined });
    const copy = structuredClone(t);
    buildAgentReport(t, { type: 'run_failed', error: 'boom' }, 'error');
    expect(t).toEqual(copy);
  });
});
