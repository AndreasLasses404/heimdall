import { randomUUID } from 'node:crypto';
import type { AgentRunner, EmitFn, RunOutcome, RunSpec } from '../../src/agents/runner.ts';

type Ev = Parameters<EmitFn>[0];
type Script = { outcome: RunOutcome; events: Ev[]; hold: boolean; abortOutcome: RunOutcome };
type Agent = RunSpec['agent'];

export class FakeRunner implements AgentRunner {
  specs: RunSpec[] = [];
  private scripts: Record<string, Script[]> = {};
  private held: Record<string, Array<() => void>> = {};

  /** Queue a scripted run for `agent` (FIFO). `hold: true` keeps it pending until release(agent) or abort(). */
  script(agent: Agent, outcome: RunOutcome, events: Ev[] = [], opts: { hold?: boolean; abortOutcome?: RunOutcome } = {}): this {
    const abortOutcome = opts.abortOutcome ?? { status: 'aborted', totalCostUsd: 0 };
    (this.scripts[agent] ??= []).push({ outcome, events, hold: opts.hold ?? false, abortOutcome });
    return this;
  }

  /** Resolve the oldest held run of `agent` with its scripted outcome. */
  release(agent: Agent): void {
    this.held[agent]?.shift()?.();
  }

  run(spec: RunSpec, emit: EmitFn) {
    const s = this.scripts[spec.agent]?.shift();
    if (!s) throw new Error(`FakeRunner: no scripted run for agent '${spec.agent}'`);
    this.specs.push(spec);
    let settle!: (o: RunOutcome) => void;
    let settled = false;
    const done = new Promise<RunOutcome>((res) => { settle = (o) => { if (!settled) { settled = true; res(o); } }; });
    const finish = () => settle(s.outcome);
    for (const ev of s.events) emit(ev);
    if (s.hold) (this.held[spec.agent] ??= []).push(finish);
    else queueMicrotask(finish);
    return {
      runId: randomUUID(),
      done,
      abort: () => settle(s.abortOutcome),
    };
  }
}
