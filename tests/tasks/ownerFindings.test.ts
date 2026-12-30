import { describe, it, expect } from 'vitest';
import { transition, renderRefinedTask } from '../../src/tasks/stateMachine.ts';
import { InvalidTransition } from '../../src/tasks/types.ts';
import type { Task, TaskEvent, TaskState, Verdict, RefinedTask } from '../../src/tasks/types.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const now = () => '2026-01-02T00:00:00.000Z';
const refined: RefinedTask = {
  title: 'Add widget', goal: 'Make a widget', context: 'ctx',
  acceptanceCriteria: ['it works'], outOfScope: ['gadgets'], notesForEitri: 'be careful',
};
const base = (state: TaskState, extra: Partial<Task> = {}): Task => ({
  id: 't1', repo: 'o/r', state, source: { kind: 'prompt' }, fixRound: 0, handoffCount: 0, conversation: [],
  sessions: {}, createdAt: NOW, updatedAt: NOW, ...extra,
});
const run = (t: Task, e: TaskEvent) => transition(t, e, now);

const HEADING = "## Forseti's findings the owner wants addressed";
const multi: Verdict = {
  verdict: 'fix', summary: 'still broken',
  findings: [
    { severity: 'blocker', file: 'a.ts', line: 1, explanation: 'first problem' },
    { severity: 'major', explanation: 'second problem' },
    { severity: 'minor', file: 'c.ts', explanation: 'third problem', suggestion: 'rename it' },
  ],
};

function decide(extra: Partial<Task>, event: Partial<Extract<TaskEvent, { type: 'owner_decision' }>> = {}) {
  const t = base('awaiting_decision', { fixRound: 2, decisionReason: 'fix_cap_reached', refined, handoffCount: 1, issueNumber: 1, lastVerdict: multi, ...extra });
  const decided = run(t, { type: 'owner_decision', choice: 'eitri', ...event });
  const dispatched = run(decided.task, { type: 'eitri_dispatched' });
  const prompt = (dispatched.effects.find((e) => e.kind === 'run_eitri') as { prompt: string }).prompt;
  return { decided, dispatched, prompt };
}

describe("owner_decision 'eitri' carries Forseti's findings to Eitri", () => {
  it('puts every finding and the notes in the prompt, resets rounds and clears the stored findings', () => {
    const { decided, dispatched, prompt } = decide({}, { notes: 'mind the edge case' });
    expect(decided.effects).toContainEqual({ kind: 'enqueue', front: true });
    expect(decided.task.ownerFindings).toEqual(multi);
    for (const f of multi.findings) expect(prompt).toContain(f.explanation);
    expect(prompt).toContain(HEADING);
    expect(prompt).toContain('mind the edge case');
    expect(prompt.indexOf(HEADING)).toBeLessThan(prompt.indexOf('## Notes from the owner'));
    expect(dispatched.task.fixRound).toBe(0);
    expect(dispatched.task.ownerFindings).toBeUndefined();
    expect(dispatched.task.ownerNotes).toBeUndefined();
  });

  it('works for re_refine too', () => {
    expect(decide({ decisionReason: 're_refine' }).prompt).toContain('third problem');
  });

  it('a selection keeps only the listed findings, in verdict order', () => {
    const { decided, prompt } = decide({}, { findings: [2, 0] });
    expect(decided.task.ownerFindings).toEqual({ ...multi, findings: [multi.findings[0], multi.findings[2]] });
    expect(prompt).toContain('first problem');
    expect(prompt).toContain('third problem');
    expect(prompt).not.toContain('second problem');
  });

  it('an empty selection sends none', () => {
    const { decided, prompt } = decide({}, { findings: [], notes: 'just this' });
    expect(decided.task.ownerFindings).toBeUndefined();
    expect(prompt).not.toContain(HEADING);
    expect(prompt).toContain('just this');
  });

  it.each(['error', 'stopped', 'interrupted', 'tests_failed'] as const)('reason %s ignores the last verdict', (reason) => {
    const { decided, prompt } = decide({ decisionReason: reason });
    expect(decided.task.ownerFindings).toBeUndefined();
    expect(prompt).not.toContain(HEADING);
    expect(prompt).not.toContain('first problem');
  });

  it('an out-of-range index throws', () => {
    const t = base('awaiting_decision', { decisionReason: 'fix_cap_reached', refined, lastVerdict: multi });
    expect(() => run(t, { type: 'owner_decision', choice: 'eitri', findings: [3] })).toThrow(InvalidTransition);
    expect(() => run(t, { type: 'owner_decision', choice: 'eitri', findings: [-1] })).toThrow(InvalidTransition);
  });

  it('without stored findings the prompt is unchanged', () => {
    expect(decide({ lastVerdict: undefined }).prompt).toBe(renderRefinedTask(refined));
  });
});
