import { describe, it, expect } from 'vitest';
import { createSdkRunner } from '../../src/agents/runner.ts';
import type { RunSpec } from '../../src/agents/runner.ts';

type Emitted = { kind: string; payload: any };
const spec: RunSpec = { taskId: 't1', agent: 'thor', prompt: 'go', options: {} };

function fakeQuery(gen: (args: { prompt: unknown; options: any }) => AsyncGenerator<any>) {
  return ((args: any) => gen(args)) as any;
}

async function runWith(msgs: any[]) {
  const runner = createSdkRunner(fakeQuery(async function* () { for (const m of msgs) yield m; }));
  const events: Emitted[] = [];
  const h = runner.run(spec, (e) => events.push(e as Emitted));
  const outcome = await h.done;
  return { events, outcome };
}

const init = { type: 'system', subtype: 'init', session_id: 's1' };
const result = (over: object = {}) => ({
  type: 'result', subtype: 'success', total_cost_usd: 1.5, session_id: 's1', num_turns: 3,
  is_error: false, structured_output: { ok: true }, ...over,
});

describe('createSdkRunner', () => {
  it('maps init/assistant/tool/result to stream events in order', async () => {
    const { events } = await runWith([
      init,
      { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'he' } } },
      { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start' } },
      { type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'hello' },
        { type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'ls' } },
      ] } },
      { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'out' }] } },
      { type: 'rate_limit_event' },
      result(),
    ]);
    expect(events.map((e) => e.kind)).toEqual(['state', 'text_delta', 'thinking', 'text', 'tool_use', 'tool_result', 'result']);
    expect(events[0].payload).toEqual({ sessionId: 's1' });
    expect(events[1].payload.text).toBe('he');
    expect(events[4].payload).toMatchObject({ name: 'Bash', input: { command: 'ls' } });
    expect(events[5].payload.content).toBe('out');
    expect(events[6].payload).toMatchObject({ subtype: 'success', total_cost_usd: 1.5, num_turns: 3 });
  });

  it('flags subagent messages', async () => {
    const { events } = await runWith([
      { type: 'assistant', parent_tool_use_id: 'p1', session_id: 's1', message: { content: [{ type: 'text', text: 'sub' }] } },
      { type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { content: [{ type: 'text', text: 'main' }] } },
    ]);
    expect(events[0].payload.subagent).toBe(true);
    expect(events[1].payload.subagent).toBeUndefined();
  });

  it('success returns structured_output and session id', async () => {
    const { outcome } = await runWith([init, result()]);
    expect(outcome).toEqual({ status: 'success', sessionId: 's1', totalCostUsd: 1.5, structured: { ok: true } });
  });

  it('success with is_error maps to error using the result text', async () => {
    const { outcome } = await runWith([init, result({ is_error: true, result: 'API Error: 529' })]);
    expect(outcome).toMatchObject({ status: 'error', sessionId: 's1', error: 'API Error: 529' });
  });

  it('success without structured_output maps to error', async () => {
    const { outcome } = await runWith([init, result({ structured_output: undefined })]);
    expect(outcome).toMatchObject({ status: 'error', error: 'agent returned no structured output' });
  });

  it('error_max_budget_usd maps to budget', async () => {
    const { outcome } = await runWith([init, result({ subtype: 'error_max_budget_usd', total_cost_usd: 5.1, is_error: true })]);
    expect(outcome).toEqual({ status: 'budget', sessionId: 's1', totalCostUsd: 5.1 });
  });

  it('other error subtypes map to error', async () => {
    const { outcome } = await runWith([init, result({ subtype: 'error_max_turns', is_error: true })]);
    expect(outcome).toMatchObject({ status: 'error', sessionId: 's1', totalCostUsd: 1.5 });
  });

  it('abort() yields aborted', async () => {
    const runner = createSdkRunner(fakeQuery(async function* ({ options }) {
      yield init;
      await new Promise<void>((resolve) => options.abortController.signal.addEventListener('abort', () => resolve()));
      yield result({ subtype: 'error_during_execution', is_error: true });
    }));
    const h = runner.run(spec, () => {});
    await new Promise((r) => setTimeout(r, 5));
    h.abort();
    expect(await h.done).toMatchObject({ status: 'aborted', sessionId: 's1' });
  });

  it('abort wins even when the generator throws', async () => {
    const runner = createSdkRunner(fakeQuery(async function* ({ options }) {
      await new Promise<void>((resolve) => options.abortController.signal.addEventListener('abort', () => resolve()));
      throw new Error('AbortError');
    }));
    const h = runner.run(spec, () => {});
    h.abort();
    expect((await h.done).status).toBe('aborted');
  });

  it('thrown error maps to error with message', async () => {
    const runner = createSdkRunner(fakeQuery(async function* () { yield init; throw new Error('boom'); }));
    const outcome = await runner.run(spec, () => {}).done;
    expect(outcome).toEqual({ status: 'error', sessionId: 's1', totalCostUsd: 0, error: 'boom' });
  });

  it('stream ending without a result is an error', async () => {
    const { outcome } = await runWith([init]);
    expect(outcome.status).toBe('error');
  });

  it('long tool_result is truncated to 4000 chars', async () => {
    const { events } = await runWith([
      { type: 'user', parent_tool_use_id: null, message: { content: [
        { type: 'tool_result', tool_use_id: 'u1', content: 'x'.repeat(9000) },
        { type: 'tool_result', tool_use_id: 'u2', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] },
      ] } },
    ]);
    expect(events[0].payload.content).toHaveLength(4000);
    expect(events[1].payload.content).toBe('a\nb');
  });

  it('passes includePartialMessages and its own abortController over caller options', async () => {
    let seen: any;
    const runner = createSdkRunner(fakeQuery(async function* ({ options }) { seen = options; yield result(); }));
    const mine = new AbortController();
    await runner.run({ ...spec, options: { model: 'm', abortController: mine, includePartialMessages: false } }, () => {}).done;
    expect(seen.model).toBe('m');
    expect(seen.includePartialMessages).toBe(true);
    expect(seen.abortController).not.toBe(mine);
  });
});
