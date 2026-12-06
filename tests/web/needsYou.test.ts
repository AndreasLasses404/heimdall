import { describe, it, expect } from 'vitest';
import type { SpendSummary } from '../../web/src/api.ts';
import { DECISION_HEADINGS, decisionSentence, needsYouReason } from '../../web/src/needsYou.ts';
import { mkTask } from './helpers.ts';

const spend: SpendSummary = { todayUsd: 0, monthUsd: 0, caps: { taskUsd: 5, dailyUsd: 20 }, auth: 'subscription', rateLimits: [] };
const refined = { title: 't', goal: '', context: '', acceptanceCriteria: [], outOfScope: [], notesForThor: '' };
const saga = (questions: string[] | undefined, refinedTask?: typeof refined) =>
  ({ role: 'saga', ts: 't', reply: { findings: '', ...(questions ? { questions } : {}), ...(refinedTask ? { refinedTask } : {}) } }) as never;
const owner = { role: 'owner', text: 'hi', ts: 't' } as const;

describe('needsYouReason', () => {
  describe('refinement_review', () => {
    const review = (conversation: unknown[]) => mkTask('a', { state: 'refinement_review', conversation: conversation as never });

    it('counts the open questions of Saga\'s latest reply, singular and plural', () => {
      expect(needsYouReason(review([saga(['a?'])]))).toBe('Saga has 1 open question');
      expect(needsYouReason(review([saga(['a?', 'b?', 'c?'])]))).toBe('Saga has 3 open questions');
    });

    it('uses the latest saga reply, not an earlier one or an owner message', () => {
      expect(needsYouReason(review([saga(['a?', 'b?']), owner, saga(['c?']), owner]))).toBe('Saga has 1 open question');
      expect(needsYouReason(review([saga(['a?', 'b?']), owner, saga([], refined)]))).toBe('Ready to hand to Thor');
    });

    it('is ready for Thor with no questions and a refined task', () => {
      expect(needsYouReason(review([saga([], refined)]))).toBe('Ready to hand to Thor');
    });

    it('questions win over a refined task', () => {
      expect(needsYouReason(review([saga(['a?'], refined)]))).toBe('Saga has 1 open question');
    });

    it('says Saga advises against the task with neither questions nor a refined task', () => {
      expect(needsYouReason(review([saga([])]))).toBe('Saga advises against this task');
    });

    it('treats missing questions on an old row as none', () => {
      expect(needsYouReason(review([saga(undefined)]))).toBe('Saga advises against this task');
      expect(needsYouReason(review([saga(undefined, refined)]))).toBe('Ready to hand to Thor');
    });

    it('advises against with no Saga reply at all', () => {
      expect(needsYouReason(review([]))).toBe('Saga advises against this task');
      expect(needsYouReason(review([owner]))).toBe('Saga advises against this task');
    });
  });

  describe('awaiting_decision', () => {
    it.each(Object.entries(DECISION_HEADINGS))('gives the DecisionPanel sentence for %s', (reason, sentence) => {
      const t = mkTask('a', { state: 'awaiting_decision', decisionReason: reason as never });
      expect(needsYouReason(t)).toBe(sentence);
    });

    it('covers every decision reason the task type knows', () => {
      expect(Object.keys(DECISION_HEADINGS).sort()).toEqual(['error', 'fix_cap_reached', 'interrupted', 're_refine', 'stopped']);
    });

    it('waits for the decision when the reason is missing or unknown', () => {
      expect(needsYouReason(mkTask('a', { state: 'awaiting_decision' }))).toBe('Waiting for your decision');
      expect(needsYouReason(mkTask('a', { state: 'awaiting_decision', decisionReason: 'nope' as never }))).toBe('Waiting for your decision');
      expect(needsYouReason(mkTask('a', { state: 'awaiting_decision', decisionReason: 'toString' as never }))).toBe('Waiting for your decision');
    });
  });

  describe('paused_budget', () => {
    const paused = (taskSpend: number) => mkTask('a', { state: 'paused_budget', spend: taskSpend });

    it('names the task budget when the task has spent its cap', () => {
      expect(needsYouReason(paused(5), spend)).toBe('Hit the $5.00 task budget');
      expect(needsYouReason(paused(6.5), spend)).toBe('Hit the $5.00 task budget');
    });

    it('names the daily cap otherwise', () => {
      expect(needsYouReason(paused(4.99), spend)).toBe('Hit the $20.00 daily cap');
      expect(needsYouReason(paused(0), { ...spend, caps: { taskUsd: 5, dailyUsd: 12.5 } })).toBe('Hit the $12.50 daily cap');
    });

    it('is generic before spend has loaded', () => {
      expect(needsYouReason(paused(5))).toBe('Paused: budget reached');
    });
  });
});

describe('decisionSentence', () => {
  it('is undefined for a missing or unknown reason', () => {
    expect(decisionSentence(undefined)).toBeUndefined();
    expect(decisionSentence('weird')).toBeUndefined();
    expect(decisionSentence('stopped')).toBe('You stopped this task');
  });
});
