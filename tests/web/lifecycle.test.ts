import { describe, it, expect } from 'vitest';
import { lifecycleOf } from '../../web/src/lifecycle.ts';
import type { LifecycleInput, NodeStatus } from '../../web/src/lifecycle.ts';
import { LIFECYCLE_STEPS } from '../../web/src/tasks.ts';

const tr = (fromState: string | null, toState: string, event = 'e') => ({ ts: 't', event, fromState, toState });
const input = (extra: Partial<LifecycleInput> & { state: string }): LifecycleInput => ({ fixRound: 0, transitions: [], ...extra });
const statuses = (i: LifecycleInput): NodeStatus[] => lifecycleOf(i).nodes.map((n) => n.status);
const todo = (n: number): NodeStatus[] => Array(n).fill('todo');
const done = (n: number): NodeStatus[] => Array(n).fill('done');

describe('lifecycleOf: main path', () => {
  it('has one node per LIFECYCLE_STEPS entry, in order', () => {
    expect(lifecycleOf(input({ state: 'queued' })).nodes.map((n) => n.state)).toEqual([...LIFECYCLE_STEPS]);
  });

  it.each(['refining', 'refinement_review', 'queued', 'building', 'reviewing', 'approved'] as const)('%s is current, earlier nodes done, later nodes todo', (state) => {
    const i = LIFECYCLE_STEPS.indexOf(state);
    const lc = lifecycleOf(input({ state }));
    expect(lc.nodes.map((n) => n.status)).toEqual([...done(i), 'current', ...todo(LIFECYCLE_STEPS.length - i - 1)]);
    expect(lc.side).toBeUndefined();
    expect(lc.reachedIndex).toBe(i);
    expect(lc.here).toBe(state);
    expect(lc.needsYou).toBe(state === 'refinement_review');
  });

  it('ignores earlier transitions: progress is where the task is now', () => {
    const transitions = [tr('refining', 'refinement_review'), tr('refinement_review', 'queued'), tr('queued', 'building'), tr('building', 'reviewing'), tr('reviewing', 'refining', 're_refine')];
    expect(statuses(input({ state: 'refining', transitions }))).toEqual(['current', ...todo(6)]);
  });

  it('merged reaches all 7 nodes, with nothing current or pulsing', () => {
    const lc = lifecycleOf(input({ state: 'merged' }));
    expect(lc.nodes.map((n) => n.status)).toEqual(done(7));
    expect(lc.nodes.some((n) => n.status === 'current')).toBe(false);
    expect(lc.reachedIndex).toBe(6);
    expect(lc.here).toBe('merged');
    expect(lc.needsYou).toBe(false);
    expect(lc.side).toBeUndefined();
  });
});

describe('lifecycleOf: paused_budget', () => {
  it.each(['refining', 'building', 'reviewing'] as const)('pausedFrom %s makes that node current with the paused label; it resumes by itself, so it does not need the owner', (from) => {
    const i = LIFECYCLE_STEPS.indexOf(from);
    const lc = lifecycleOf(input({ state: 'paused_budget', pausedFrom: from }));
    expect(lc.nodes.map((n) => n.status)).toEqual([...done(i), 'current', ...todo(LIFECYCLE_STEPS.length - i - 1)]);
    expect(lc.side).toBe('paused_budget');
    expect(lc.needsYou).toBe(false);
    expect(lc.nodes[i]!.label).toBe(`${from} · paused`);
    expect(lc.nodes.filter((n) => n.label.endsWith('· paused'))).toHaveLength(1);
    expect(lc.here).toBe(from);
  });

  it('falls back to the fromState of the latest transition into paused_budget when pausedFrom is missing', () => {
    const transitions = [tr('queued', 'building'), tr('building', 'paused_budget'), tr('paused_budget', 'building'), tr('reviewing', 'paused_budget')];
    const lc = lifecycleOf(input({ state: 'paused_budget', transitions }));
    expect(lc.nodes[4]!.status).toBe('current');
    expect(lc.nodes[4]!.label).toBe('reviewing · paused');
    expect(lc.nodes.slice(0, 4).every((n) => n.status === 'done')).toBe(true);
    expect(lc.needsYou).toBe(false);
  });

  it('marks no main node without pausedFrom or a usable transition, and points at the side state', () => {
    const lc = lifecycleOf(input({ state: 'paused_budget' }));
    expect(lc.nodes.map((n) => n.status)).toEqual(todo(7));
    expect(lc.side).toBe('paused_budget');
    expect(lc.needsYou).toBe(false);
    expect(lc.here).toBe('paused_budget');
  });
});

describe('lifecycleOf: awaiting_decision origin', () => {
  const halted = (i: number): NodeStatus[] => [...done(i), 'halted', ...todo(LIFECYCLE_STEPS.length - i - 1)];

  it('fix_cap_reached from reviewing halts at reviewing', () => {
    const transitions = [tr('building', 'reviewing'), tr('reviewing', 'awaiting_decision', 'fix_cap_reached')];
    const lc = lifecycleOf(input({ state: 'awaiting_decision', decisionReason: 'fix_cap_reached', transitions }));
    expect(lc.nodes.map((n) => n.status)).toEqual(halted(4));
    expect(lc.side).toBe('awaiting_decision');
    expect(lc.needsYou).toBe(true);
    expect(lc.here).toBe('awaiting_decision');
    expect(lc.nodes.some((n) => n.status === 'current')).toBe(false);
  });

  it('stopped from building halts at building', () => {
    const transitions = [tr('queued', 'building'), tr('building', 'awaiting_decision', 'stop')];
    expect(statuses(input({ state: 'awaiting_decision', decisionReason: 'stopped', transitions }))).toEqual(halted(3));
  });

  it('stopped after a budget pause still halts at building', () => {
    const transitions = [tr('queued', 'building'), tr('building', 'paused_budget'), tr('paused_budget', 'awaiting_decision', 'stop')];
    expect(statuses(input({ state: 'awaiting_decision', decisionReason: 'stopped', transitions }))).toEqual(halted(3));
  });

  it('skips a null fromState (the created row)', () => {
    const transitions = [tr(null, 'refining', 'created'), tr('refining', 'awaiting_decision', 'error')];
    expect(statuses(input({ state: 'awaiting_decision', decisionReason: 'error', transitions }))).toEqual(halted(0));
    expect(statuses(input({ state: 'awaiting_decision', decisionReason: 'error', transitions: [tr(null, 'awaiting_decision', 'created')] }))).toEqual(todo(7));
  });

  it.each(['fix_cap_reached', 're_refine'] as const)('%s without transitions halts at reviewing', (decisionReason) => {
    expect(statuses(input({ state: 'awaiting_decision', decisionReason }))).toEqual(halted(4));
  });

  it.each(['error', 'stopped', 'interrupted'] as const)('%s without transitions halts no main node', (decisionReason) => {
    const lc = lifecycleOf(input({ state: 'awaiting_decision', decisionReason }));
    expect(lc.nodes.map((n) => n.status)).toEqual(todo(7));
    expect(lc.side).toBe('awaiting_decision');
    expect(lc.needsYou).toBe(true);
  });

  it('prefers the transitions over the reason fallback', () => {
    const transitions = [tr('building', 'awaiting_decision', 'interrupted')];
    expect(statuses(input({ state: 'awaiting_decision', decisionReason: 'fix_cap_reached', transitions }))).toEqual(halted(3));
  });
});

describe('lifecycleOf: closed and discarded', () => {
  it.each(['closed', 'discarded'] as const)('%s halts at the origin node and names the side state', (state) => {
    const transitions = [tr('queued', 'building'), tr('building', state)];
    const lc = lifecycleOf(input({ state, transitions }));
    expect(lc.nodes.map((n) => n.status)).toEqual([...done(3), 'halted', ...todo(3)]);
    expect(lc.side).toBe(state);
    expect(lc.needsYou).toBe(false);
    expect(lc.here).toBe('building');
  });

  it.each(['closed', 'discarded'] as const)('%s with no origin marks no node', (state) => {
    const lc = lifecycleOf(input({ state }));
    expect(lc.nodes.map((n) => n.status)).toEqual(todo(7));
    expect(lc.side).toBe(state);
    expect(lc.here).toBe(state);
  });
});

describe('lifecycleOf: fix loop', () => {
  it.each(['building', 'reviewing', 'paused_budget', 'awaiting_decision'])('is active in %s once a fix round has run', (state) => {
    expect(lifecycleOf(input({ state, fixRound: 1 })).fix).toEqual({ round: 1, active: true });
    expect(lifecycleOf(input({ state, fixRound: 2 })).fix).toEqual({ round: 2, active: true });
  });

  it.each(['building', 'reviewing', 'paused_budget', 'awaiting_decision'])('is inactive in %s at round 0', (state) => {
    expect(lifecycleOf(input({ state, fixRound: 0 })).fix).toEqual({ round: 0, active: false });
  });

  it.each(['refining', 'refinement_review', 'queued', 'approved', 'merged', 'closed', 'discarded'])('is inactive in %s even with a round recorded', (state) => {
    expect(lifecycleOf(input({ state, fixRound: 1 })).fix).toEqual({ round: 1, active: false });
  });
});
