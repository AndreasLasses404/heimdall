import { describe, it, expect } from 'vitest';
import { buildDialogue } from '../../src/tasks/dialogue.ts';
import type { RefinedTask, Task, EitriReport, TransitionWithPayload, Verdict } from '../../src/tasks/types.ts';

const refined: RefinedTask = {
  title: 'Add login', goal: 'Users can log in', context: 'c', acceptanceCriteria: ['form works', 'errors shown'],
  outOfScope: [], notesForEitri: 'use the existing hook',
};
const report: EitriReport = { summary: 'Built it', filesChanged: ['a.ts', 'b.ts'], testsRun: 'vitest', testsPassed: true, concerns: [] };
const mk = (extra: Partial<Task> = {}): Task => ({
  id: 't', repo: 'o/r', state: 'reviewing', source: { kind: 'prompt' }, fixRound: 0, sessions: {}, handoffCount: 1,
  conversation: [{ role: 'owner', text: 'please add login', ts: 'x' }], createdAt: 'x', updatedAt: 'x', ...extra,
});
let n = 0;
const tr = (event: string, payload?: unknown): TransitionWithPayload =>
  ({ ts: `2026-01-01T00:00:0${n++}Z`, event, fromState: null, toState: 'x', ...(payload === undefined ? {} : { payload }) });

describe('buildDialogue', () => {
  it('created asks Mímir with the first owner message', () => {
    const [e] = buildDialogue(mk(), [tr('created')]);
    expect(e).toMatchObject({ from: 'owner', to: 'mimir', kind: 'created', title: 'Asked Mímir', body: 'please add login' });
  });

  it('created from an issue with no conversation names the issue', () => {
    const [e] = buildDialogue(mk({ conversation: [], source: { kind: 'issue', issueNumber: 12 } }), [tr('created')]);
    expect(e!.body).toBe('Issue #12');
  });

  it('owner_message goes owner to Mímir with the text', () => {
    const [e] = buildDialogue(mk(), [tr('owner_message', { type: 'owner_message', text: 'also dark mode' })]);
    expect(e).toMatchObject({ from: 'owner', to: 'mimir', body: 'also dark mode' });
  });

  it('owner_fix_merge goes owner to Eitri and lists what he is to fix; a bare event still shows', () => {
    const fix = { base: 'main', branchState: 'dirty', failingChecks: [{ name: 'build', conclusion: 'failure' }] };
    const [e, bare] = buildDialogue(mk(), [tr('owner_fix_merge', { type: 'owner_fix_merge', fix }), tr('owner_fix_merge', { type: 'owner_fix_merge' })]);
    expect(e).toMatchObject({
      from: 'owner', to: 'eitri', kind: 'owner_fix_merge', title: 'Sent back to Eitri to fix the PR',
      items: ['The branch conflicts with its base', 'Failing check: build (failure)'],
    });
    expect(bare).toMatchObject({ from: 'owner', to: 'eitri', kind: 'owner_fix_merge' });
    expect(bare!.items).toBeUndefined();
  });

  it('mimir_replied goes Mímir to owner with the first paragraph of findings and questions as items', () => {
    const reply = { findings: 'Found auth code', questions: ['OAuth?', 'Which provider?'], refinedTask: refined };
    const [e] = buildDialogue(mk(), [tr('mimir_replied', { type: 'mimir_replied', reply })]);
    expect(e).toMatchObject({ from: 'mimir', to: 'owner', body: 'Found auth code', items: ['OAuth?', 'Which provider?'] });
  });

  it('mimir_replied shows her summary as the body when she wrote one', () => {
    const reply = { findings: 'Long findings.\n\nMore detail.', summary: 'Short version', questions: ['OAuth?'] };
    const [e] = buildDialogue(mk(), [tr('mimir_replied', { type: 'mimir_replied', reply })]);
    expect(e).toMatchObject({ body: 'Short version', items: ['OAuth?'] });
  });

  it('mimir_replied without a summary falls back to the first paragraph of the findings', () => {
    const reply = { findings: 'First paragraph.\n\nSecond paragraph.', questions: [] };
    const [e] = buildDialogue(mk(), [tr('mimir_replied', { type: 'mimir_replied', reply })]);
    expect(e!.body).toBe('First paragraph.');
  });

  it('mimir_replied with blank findings and no summary has no body', () => {
    const reply = { findings: '  ', questions: [] };
    const [e] = buildDialogue(mk(), [tr('mimir_replied', { type: 'mimir_replied', reply })]);
    expect(e!.body).toBeUndefined();
  });

  it('handoff is the brief: title, goal, notes, acceptance criteria as items', () => {
    const reply = { findings: 'f', questions: [], refinedTask: refined };
    const [, e] = buildDialogue(mk(), [tr('mimir_replied', { type: 'mimir_replied', reply }), tr('handoff', { type: 'handoff' })]);
    expect(e).toMatchObject({ from: 'mimir', to: 'eitri', title: 'Brief for Eitri', items: ['form works', 'errors shown'] });
    expect(e!.body).toContain('Add login');
    expect(e!.body).toContain('Users can log in');
    expect(e!.body).toContain('use the existing hook');
  });

  it('each handoff shows the refinedTask of the Mímir reply before it, even after a re-refine', () => {
    const second: RefinedTask = { ...refined, title: 'Add SSO login', goal: 'SSO', acceptanceCriteria: ['sso works'] };
    const reply = (r: RefinedTask) => ({ type: 'mimir_replied', reply: { findings: 'f', questions: [], refinedTask: r } });
    const out = buildDialogue(mk({ refined: second }), [
      tr('mimir_replied', reply(refined)), tr('handoff', { type: 'handoff' }),
      tr('mimir_replied', reply(second)), tr('handoff', { type: 'handoff' }),
    ]).filter((e) => e.kind === 'handoff');
    expect(out.map((e) => e.items)).toEqual([['form works', 'errors shown'], ['sso works']]);
    expect(out[0]!.body).toContain('Add login');
    expect(out[1]!.body).toContain('Add SSO login');
    expect(out.every((e) => e.title === 'Brief for Eitri')).toBe(true);
  });

  it('a handoff with no earlier Mímir reply falls back to the current refined task, labelled (current)', () => {
    const [e] = buildDialogue(mk({ refined }), [tr('handoff', { type: 'handoff' })]);
    expect(e!.title).toBe('Brief for Eitri (current)');
    expect(e!.items).toEqual(['form works', 'errors shown']);
    expect(buildDialogue(mk(), [tr('handoff', { type: 'handoff' })])[0]!.title).toBe('Brief for Eitri');
  });

  it('eitri_finished goes Eitri to Forseti; tests passed is ok, failed is bad', () => {
    const ok = buildDialogue(mk(), [tr('eitri_finished', { type: 'eitri_finished', report })])[0]!;
    expect(ok).toMatchObject({ from: 'eitri', to: 'forseti', body: 'Built it', items: ['a.ts', 'b.ts'], tone: 'ok' });
    expect(ok.title).toContain('tests passed');
    const bad = buildDialogue(mk(), [tr('eitri_finished', { type: 'eitri_finished', report: { ...report, testsPassed: false } })])[0]!;
    expect(bad).toMatchObject({ tone: 'bad' });
    expect(bad.title).toContain('tests failed');
  });

  it("a blocked eitri_finished goes Eitri to Mímir with the reason, the suggested changes and a warn tone", () => {
    const blocked: EitriReport = { ...report, outcome: 'blocked', blocked: { reason: 'criteria 2 and 4 conflict', suggestedChanges: ['drop criterion 4', 'allow X'] } };
    const [e] = buildDialogue(mk(), [tr('eitri_finished', { type: 'eitri_finished', report: blocked })]);
    expect(e).toMatchObject({
      from: 'eitri', to: 'mimir', kind: 'eitri_finished', title: "Eitri → Mímir: can't build as specified",
      body: 'criteria 2 and 4 conflict', items: ['drop criterion 4', 'allow X'], tone: 'warn',
    });
  });

  it("a report with outcome 'done' or none renders as a normal work report", () => {
    const [e] = buildDialogue(mk(), [tr('eitri_finished', { type: 'eitri_finished', report: { ...report, outcome: 'done' } })]);
    expect(e).toMatchObject({ from: 'eitri', to: 'forseti', tone: 'ok' });
  });

  it('pr_ready is a Heimdall entry', () => {
    const [e] = buildDialogue(mk(), [tr('pr_ready', { type: 'pr_ready', prNumber: 9 })]);
    expect(e).toMatchObject({ from: 'heimdall', title: 'Opened PR #9' });
  });

  it('forseti_verdict: fix goes to Eitri (warn), approve and re_refine go to the owner (ok / bad)', () => {
    const v = (verdict: Verdict['verdict']): Verdict => ({
      verdict, summary: 'sum',
      findings: [
        { severity: 'major', file: 'x.ts', line: 4, explanation: 'bad null' },
        { severity: 'minor', explanation: 'naming' },
      ],
    });
    const run = (verdict: Verdict['verdict']) =>
      buildDialogue(mk(), [tr('forseti_verdict', { type: 'forseti_verdict', verdict: v(verdict) })])[0]!;
    expect(run('fix')).toMatchObject({ from: 'forseti', to: 'eitri', tone: 'warn', body: 'sum' });
    expect(run('fix').items).toEqual(['major x.ts:4 — bad null', 'minor naming']);
    expect(run('approve')).toMatchObject({ to: 'owner', tone: 'ok' });
    expect(run('re_refine')).toMatchObject({ to: 'owner', tone: 'bad' });
  });

  it('owner_decision: mimir/eitri carry notes, discard is a plain entry', () => {
    const d = (choice: string, notes?: string) =>
      buildDialogue(mk(), [tr('owner_decision', { type: 'owner_decision', choice, notes })])[0]!;
    expect(d('mimir', 'rethink')).toMatchObject({ from: 'owner', to: 'mimir', body: 'rethink' });
    expect(d('eitri', 'try again')).toMatchObject({ from: 'owner', to: 'eitri', body: 'try again' });
    expect(d('discard')).toMatchObject({ from: 'owner', title: 'Discarded' });
    expect(d('discard').to).toBeUndefined();
  });

  it('owner_decision eitri lists the findings the owner sent, resolved against the latest verdict', () => {
    const verdict: Verdict = { verdict: 'fix', summary: 'sum', findings: [
      { severity: 'major', file: 'x.ts', line: 4, explanation: 'bad null' }, { severity: 'minor', explanation: 'naming' },
    ] };
    const fv = () => tr('forseti_verdict', { type: 'forseti_verdict', verdict });
    const eitri = (extra: object = {}) => tr('owner_decision', { type: 'owner_decision', choice: 'eitri', ...extra });
    const pick = buildDialogue(mk(), [fv(), eitri({ notes: 'go', findings: [1] })])[1]!;
    expect(pick).toMatchObject({ from: 'owner', to: 'eitri', title: "Sent to Eitri with Forseti's findings", body: 'go', items: ['minor naming'] });
    // findings omitted straight after an escalating verdict means all of them
    expect(buildDialogue(mk(), [fv(), eitri()])[1]!.items).toEqual(['major x.ts:4 — bad null', 'minor naming']);
    // an empty selection lists nothing
    const none = buildDialogue(mk(), [fv(), eitri({ findings: [] })])[1]!;
    expect(none).toMatchObject({ title: 'Sent to Eitri' });
    expect(none.items).toBeUndefined();
    // a payload-less decision still renders
    expect(buildDialogue(mk(), [fv(), tr('owner_decision')])[1]).toMatchObject({ title: 'Decided' });
    // something happened since the verdict: an omitted selection is not assumed to be all of it
    expect(buildDialogue(mk(), [fv(), tr('run_failed', { type: 'run_failed', error: 'e' }), eitri()])[2]!.items).toBeUndefined();
    // payload-less verdict rows fall back to task.lastVerdict
    const legacy = buildDialogue(mk({ lastVerdict: verdict }), [tr('forseti_verdict'), eitri({ findings: [0] })])[1]!;
    expect(legacy.items).toEqual(['major x.ts:4 — bad null']);
    // mimir decisions never list findings
    const mimir = tr('owner_decision', { type: 'owner_decision', choice: 'mimir', findings: [0] });
    expect(buildDialogue(mk(), [fv(), mimir])[1]!.items).toBeUndefined();
  });

  it('run_failed, interrupted, budget_exceeded, owner_stop, pr_closed are Heimdall entries with tone', () => {
    const out = buildDialogue(mk(), [
      tr('run_failed', { type: 'run_failed', error: 'boom' }), tr('interrupted', { type: 'interrupted' }),
      tr('budget_exceeded', { type: 'budget_exceeded' }), tr('owner_stop', { type: 'owner_stop' }),
      tr('pr_closed', { type: 'pr_closed', merged: true }), tr('pr_closed', { type: 'pr_closed', merged: false }),
    ]);
    expect(out.every((e) => e.from === 'heimdall')).toBe(true);
    expect(out.map((e) => e.tone)).toEqual(['bad', 'warn', 'warn', 'warn', 'ok', 'warn']);
    expect(out[0]!.body).toBe('boom');
  });

  it('omits eitri_dispatched and keeps chronological order', () => {
    const out = buildDialogue(mk(), [
      tr('created'), tr('eitri_dispatched', { type: 'eitri_dispatched' }), tr('pr_ready', { type: 'pr_ready', prNumber: 1 }),
    ]);
    expect(out.map((e) => e.kind)).toEqual(['created', 'pr_ready']);
    expect(out[0]!.ts < out[1]!.ts).toBe(true);
  });

  it('a usage-limit pause says when it resumes, and the resume is a Heimdall entry', () => {
    const resumeAt = '2026-12-07T15:00:00.000Z';
    const out = buildDialogue(mk(), [
      tr('budget_exceeded', { type: 'budget_exceeded', resumeAt }), tr('budget_raised', { type: 'budget_raised' }),
    ]);
    expect(out[0]).toMatchObject({ from: 'heimdall', title: 'Usage limit reached, paused', tone: 'warn' });
    expect(out[0]!.body).toContain(new Date(resumeAt).toLocaleString());
    expect(out[1]).toMatchObject({ from: 'heimdall', title: 'Usage window reset, resumed' });
  });

  it('without payloads, only the LAST report/verdict falls back to the task; earlier ones are title-only', () => {
    const verdict: Verdict = { verdict: 'approve', summary: 'ship it', findings: [] };
    const out = buildDialogue(mk({ lastReport: report, lastVerdict: verdict }), [
      tr('eitri_finished'), tr('forseti_verdict'), tr('eitri_finished'), tr('forseti_verdict'),
    ]);
    expect(out[0]).toMatchObject({ title: 'Work report' });
    expect(out[0]!.body).toBeUndefined();
    expect(out[1]).toMatchObject({ title: 'Verdict' });
    expect(out[2]).toMatchObject({ body: 'Built it' });
    expect(out[3]).toMatchObject({ body: 'ship it', tone: 'ok' });
  });

  it('merge_done is Eitri merging: an ok entry naming the PR, the base and the method', () => {
    const [e] = buildDialogue(mk({ state: 'merged', prNumber: 7 }), [
      tr('merge_done', { type: 'merge_done', sha: 'abcdef1234567', method: 'squash', base: 'main' }),
    ]);
    expect(e).toMatchObject({ from: 'eitri', kind: 'merge_done', tone: 'ok' });
    expect(e!.title).toContain('#7');
    expect(e!.title).toContain('main');
    expect(e!.title).toContain('squash');
  });

  it('the fallback goes to the last payload-less row even when a later row has a payload', () => {
    const out = buildDialogue(mk({ lastReport: report }), [
      tr('eitri_finished'), tr('eitri_finished', { type: 'eitri_finished', report: { ...report, summary: 'second' } }),
    ]);
    expect(out[0]!.body).toBe('Built it');
    expect(out[1]!.body).toBe('second');
  });
});
