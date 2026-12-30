import { describe, it, expect } from 'vitest';
import { FakeRunner } from './fakeRunner.ts';
import type { RunSpec, RunOutcome } from '../../src/agents/runner.ts';

const spec = (agent: RunSpec['agent']): RunSpec => ({ taskId: 't', agent, prompt: 'p', options: {} });
const ok: RunOutcome = { status: 'success', sessionId: 's', totalCostUsd: 1, structured: {} };

describe('FakeRunner', () => {
  it('replays scripts FIFO per agent, emits events, records specs', async () => {
    const f = new FakeRunner();
    f.script('eitri', ok, [{ kind: 'text', payload: { text: 'a' } }]);
    f.script('eitri', { status: 'limited', sessionId: 's', totalCostUsd: 2 });
    f.script('mimir', ok);
    const got: unknown[] = [];
    expect(await f.run(spec('eitri'), (e) => got.push(e)).done).toEqual(ok);
    expect(got).toEqual([{ kind: 'text', payload: { text: 'a' } }]);
    expect((await f.run(spec('eitri'), () => {}).done).status).toBe('limited');
    expect((await f.run(spec('mimir'), () => {}).done).status).toBe('success');
    expect(f.specs.map((s) => s.agent)).toEqual(['eitri', 'eitri', 'mimir']);
  });

  it('throws a clear error when nothing is scripted', () => {
    expect(() => new FakeRunner().run(spec('forseti'), () => {})).toThrow(/forseti/);
  });

  it('hold keeps a run pending until release or abort', async () => {
    const f = new FakeRunner();
    f.script('eitri', ok, [], { hold: true });
    f.script('eitri', ok, [], { hold: true });
    const h1 = f.run(spec('eitri'), () => {});
    let settled = false;
    void h1.done.then(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 5));
    expect(settled).toBe(false);
    f.release('eitri');
    expect(await h1.done).toEqual(ok);
    const h2 = f.run(spec('eitri'), () => {});
    h2.abort();
    expect(await h2.done).toEqual({ status: 'aborted', totalCostUsd: 0 });
  });

  it('abort after completion keeps the original outcome', async () => {
    const f = new FakeRunner();
    f.script('eitri', ok);
    const h = f.run(spec('eitri'), () => {});
    await h.done;
    h.abort();
    expect(await h.done).toEqual(ok);
  });
});
