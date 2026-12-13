import { LIFECYCLE_STEPS } from './tasks.ts';

/** The pure state-to-node mapping behind the Yggdrasil panel. No React, no DOM: both the folded track and the whole tree read this. */

export type LifecycleStep = (typeof LIFECYCLE_STEPS)[number];
export type NodeStatus = 'done' | 'current' | 'halted' | 'todo';
export type SideState = 'awaiting_decision' | 'paused_budget' | 'closed' | 'discarded';

/** The slice of a TaskDetail the mapping reads. */
export type LifecycleInput = {
  state: string;
  pausedFrom?: string;
  decisionReason?: string;
  fixRound: number;
  transitions: ReadonlyArray<{ fromState?: string | null; toState?: string | null }>;
};

export type LifecycleNode = {
  state: LifecycleStep;
  status: NodeStatus;
  /** The folded track's state label: the state, or '<state> · paused' for the node a usage-limit pause interrupted. */
  label: string;
};

export type Lifecycle = {
  /** One entry per LIFECYCLE_STEPS node, in order. */
  nodes: LifecycleNode[];
  /** The side state the task is in, if any. */
  side?: SideState;
  /** The task is waiting for the owner. */
  needsYou: boolean;
  /** Index of the node the lit trunk reaches (the current or halted one; the crown for merged), or -1. */
  reachedIndex: number;
  /** Which element carries aria-current="step": a main node, a side state, or null when nothing marks the position. */
  here: LifecycleStep | SideState | null;
  fix: { round: number; active: boolean };
};

const isStep = (s: string | null | undefined): s is LifecycleStep => !!s && (LIFECYCLE_STEPS as readonly string[]).includes(s);

const FIX_ACTIVE_STATES: ReadonlySet<string> = new Set(['building', 'reviewing', 'paused_budget', 'awaiting_decision']);

/** The main-path node a task left to reach a side state: the fromState of the newest transition that left a main-path state. */
function originOf(input: LifecycleInput): LifecycleStep | undefined {
  for (let i = input.transitions.length - 1; i >= 0; i--) {
    const from = input.transitions[i]!.fromState;
    if (isStep(from)) return from;
  }
  // No usable transitions: a fix cap or a re-refine verdict can only come from the review.
  if (input.decisionReason === 'fix_cap_reached' || input.decisionReason === 'conflict_cap_reached' || input.decisionReason === 're_refine') return 'reviewing';
  return undefined;
}

/** Where a usage-limit pause interrupted the task: pausedFrom, else the fromState of the newest transition into paused_budget. */
function pausedOrigin(input: LifecycleInput): LifecycleStep | undefined {
  if (isStep(input.pausedFrom)) return input.pausedFrom;
  for (let i = input.transitions.length - 1; i >= 0; i--) {
    const t = input.transitions[i]!;
    if (t.toState === 'paused_budget' && isStep(t.fromState)) return t.fromState;
  }
  return undefined;
}

export function lifecycleOf(input: LifecycleInput): Lifecycle {
  const { state } = input;
  let current: LifecycleStep | undefined;
  let halted: LifecycleStep | undefined;
  let side: SideState | undefined;
  let allDone = false;

  if (state === 'merged') allDone = true;
  else if (isStep(state)) current = state;
  else if (state === 'paused_budget') { side = state; current = pausedOrigin(input); }
  else if (state === 'awaiting_decision' || state === 'closed' || state === 'discarded') { side = state; halted = originOf(input); }

  const marked = current ?? halted;
  const markedIndex = marked ? LIFECYCLE_STEPS.indexOf(marked) : -1;
  const nodes: LifecycleNode[] = LIFECYCLE_STEPS.map((step, i) => {
    const status: NodeStatus = allDone ? 'done'
      : step === current ? 'current'
      : step === halted ? 'halted'
      : markedIndex >= 0 && i < markedIndex ? 'done'
      : 'todo';
    return { state: step, status, label: side === 'paused_budget' && step === current ? `${step} · paused` : step };
  });

  const here: Lifecycle['here'] = allDone ? 'merged'
    : state === 'awaiting_decision' ? 'awaiting_decision'
    : marked ?? side ?? null;

  return {
    nodes,
    side,
    needsYou: state === 'refinement_review' || state === 'awaiting_decision',
    reachedIndex: allDone ? LIFECYCLE_STEPS.length - 1 : markedIndex,
    here,
    fix: { round: input.fixRound, active: input.fixRound > 0 && FIX_ACTIVE_STATES.has(state) },
  };
}
