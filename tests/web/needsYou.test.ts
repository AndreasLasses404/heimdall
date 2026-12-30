import { describe, it, expect } from 'vitest';
import { DECISION_HEADINGS, decisionSentence, needsYouReason } from '../../web/src/needsYou.ts';
import { mkTask } from './helpers.ts';

const refined = { title: 't', goal: '', context: '', acceptanceCriteria: [], outOfScope: [], notesForEitri: '' };
const mimir = (questions: string[] | undefined, refinedTask?: typeof refined) =>
  ({ role: 'mimir', ts: 't', reply: { findings: '', ...(questions ? { questions } : {}), ...(refinedTask ? { refinedTask } : {}) } }) as never;
const owner = { role: 'owner', text: 'hi', ts: 't' } as const;

describe('needsYouReason', () => {
  describe('refinement_review', () => {
    const review = (conversation: unknown[]) => mkTask('a', { state: 'refinement_review', conversation: conversation as never });

    it('counts the open questions of Mímir\'s latest reply, singular and plural', () => {
      expect(needsYouReason(review([mimir(['a?'])]))).toBe('Mímir has 1 open question');
      expect(needsYouReason(review([mimir(['a?', 'b?', 'c?'])]))).toBe('Mímir has 3 open questions');
    });

    it('uses the latest mimir reply, not an earlier one or an owner message', () => {
      expect(needsYouReason(review([mimir(['a?', 'b?']), owner, mimir(['c?']), owner]))).toBe('Mímir has 1 open question');
      expect(needsYouReason(review([mimir(['a?', 'b?']), owner, mimir([], refined)]))).toBe('Ready to hand to Eitri');
    });

    it('is ready for Eitri with no questions and a refined task', () => {
      expect(needsYouReason(review([mimir([], refined)]))).toBe('Ready to hand to Eitri');
    });

    it('questions win over a refined task', () => {
      expect(needsYouReason(review([mimir(['a?'], refined)]))).toBe('Mímir has 1 open question');
    });

    it('says Mímir advises against the task with neither questions nor a refined task', () => {
      expect(needsYouReason(review([mimir([])]))).toBe('Mímir advises against this task');
    });

    it('treats missing questions on an old row as none', () => {
      expect(needsYouReason(review([mimir(undefined)]))).toBe('Mímir advises against this task');
      expect(needsYouReason(review([mimir(undefined, refined)]))).toBe('Ready to hand to Eitri');
    });

    it('advises against with no Mímir reply at all', () => {
      expect(needsYouReason(review([]))).toBe('Mímir advises against this task');
      expect(needsYouReason(review([owner]))).toBe('Mímir advises against this task');
    });
  });

  describe('awaiting_decision', () => {
    it.each(Object.entries(DECISION_HEADINGS))('gives the DecisionPanel sentence for %s', (reason, sentence) => {
      const t = mkTask('a', { state: 'awaiting_decision', decisionReason: reason as never });
      expect(needsYouReason(t)).toBe(sentence);
    });

    it('covers every decision reason the task type knows', () => {
      expect(Object.keys(DECISION_HEADINGS).sort()).toEqual(['conflict_cap_reached', 'eitri_blocked', 'error', 'fix_cap_reached', 'interrupted', 're_refine', 'stopped', 'tests_failed']);
    });

    it('waits for the decision when the reason is missing or unknown', () => {
      expect(needsYouReason(mkTask('a', { state: 'awaiting_decision' }))).toBe('Waiting for your decision');
      expect(needsYouReason(mkTask('a', { state: 'awaiting_decision', decisionReason: 'nope' as never }))).toBe('Waiting for your decision');
      expect(needsYouReason(mkTask('a', { state: 'awaiting_decision', decisionReason: 'toString' as never }))).toBe('Waiting for your decision');
    });
  });

  it('has no reason for a task paused by the usage window: it resumes by itself', () => {
    expect(needsYouReason(mkTask('a', { state: 'paused_budget' }))).toBe('');
  });
});

describe('decisionSentence', () => {
  it('is undefined for a missing or unknown reason', () => {
    expect(decisionSentence(undefined)).toBeUndefined();
    expect(decisionSentence('weird')).toBeUndefined();
    expect(decisionSentence('stopped')).toBe('You stopped this task');
  });
});
