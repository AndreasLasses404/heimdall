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

  it('error_max_budget_usd stays budget when the SDK then throws', async () => {
    const runner = createSdkRunner(fakeQuery(async function* () {
      yield init;
      yield result({ subtype: 'error_max_budget_usd', total_cost_usd: 0.06, is_error: true });
      throw new Error('Claude Code returned an error result: Reached maximum budget ($0.05)');
    }));
    expect(await runner.run(spec, () => {}).done).toEqual({ status: 'budget', sessionId: 's1', totalCostUsd: 0.06 });
  });

  it('a throw after an error result keeps the thrown message', async () => {
    const runner = createSdkRunner(fakeQuery(async function* () {
      yield init;
      yield result({ subtype: 'error_max_structured_output_retries', is_error: true });
      throw new Error('Claude Code returned an error result: Failed to provide valid structured output');
    }));
    expect(await runner.run(spec, () => {}).done).toMatchObject({
      status: 'error', error: 'Claude Code returned an error result: Failed to provide valid structured output',
    });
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
  describe('token usage for unpriced runs (I4)', () => {
    const asst = (id: string, usage: object, over: object = {}) => ({
      type: 'assistant', parent_tool_use_id: null, session_id: 's1',
      message: { id, model: 'claude-sonnet-5-5', usage, content: [{ type: 'text', text: 'x' }] }, ...over,
    });

    it('aborted run reports per-message usage, deduped by message id, cache tokens counted as input', async () => {
      const runner = createSdkRunner(fakeQuery(async function* ({ options }) {
        yield init;
        yield { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 } } } };
        yield asst('m1', { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 });
        yield asst('m1', { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 });
        yield { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: 40 } } };
        yield asst('m2', { input_tokens: 200, cache_creation_input_tokens: 50, output_tokens: 7 }, { parent_tool_use_id: 'p1' });
        await new Promise<void>((resolve) => options.abortController.signal.addEventListener('abort', () => resolve()));
      }));
      const h = runner.run({ ...spec, options: { model: 'claude-opus-5-5' } }, () => {});
      await new Promise((r) => setTimeout(r, 5));
      h.abort();
      const outcome = await h.done;
      expect(outcome.status).toBe('aborted');
      expect((outcome as { usage?: unknown }).usage).toEqual([
        { model: 'claude-sonnet-5-5', inputTokens: 100, outputTokens: 40 },
        { model: 'claude-sonnet-5-5', inputTokens: 250, outputTokens: 7 },
      ]);
    });

    it('message without a model falls back to the configured model', async () => {
      const { outcome } = await runWith([init, { type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', usage: { input_tokens: 3, output_tokens: 4 }, content: [] } }]);
      expect((outcome as { usage?: unknown }).usage).toEqual([{ model: 'unknown', inputTokens: 3, outputTokens: 4 }]);
    });

    it('crash result with zeroed cost still reports usage', async () => {
      const { outcome } = await runWith([init, asst('m1', { input_tokens: 5, output_tokens: 5 }), result({ subtype: 'error_during_execution', is_error: true, total_cost_usd: 0 })]);
      expect(outcome).toMatchObject({ status: 'error', usage: [{ inputTokens: 5, outputTokens: 5 }] });
    });

    it('a reported cost means no usage estimate', async () => {
      const { outcome } = await runWith([init, asst('m1', { input_tokens: 5, output_tokens: 5 }), result({ subtype: 'error_max_turns', is_error: true })]);
      expect(outcome).not.toHaveProperty('usage');
      const ok = await runWith([init, asst('m1', { input_tokens: 5, output_tokens: 5 }), result()]);
      expect(ok.outcome).not.toHaveProperty('usage');
    });
  });
  describe('subscription rate limits', () => {
    const RESETS = 1795000000; // epoch seconds
    const limit = (info: object, parent: string | null = null) => ({
      type: 'rate_limit_event', parent_tool_use_id: parent, session_id: 's1', uuid: 'u', rate_limit_info: info,
    });
    const resetText = new Date(RESETS * 1000).toLocaleString();

    it('emits a rate_limit event carrying the SDK rate-limit info', async () => {
      const info = { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.82, resetsAt: RESETS };
      const { events, outcome } = await runWith([init, limit(info), result()]);
      expect(events.map((e) => e.kind)).toEqual(['state', 'rate_limit', 'result']);
      expect(events[1].payload).toEqual(info);
      expect(outcome.status).toBe('success');
    });

    it('flags a sub-agent rate_limit event', async () => {
      const { events } = await runWith([limit({ status: 'allowed' }, 'p1')]);
      expect(events[0]).toEqual({ kind: 'rate_limit', payload: { status: 'allowed', subagent: true } });
    });

    it('an error result after a rejected limit becomes a readable Pro usage-limit message', async () => {
      const { outcome } = await runWith([
        init, limit({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESETS }),
        result({ is_error: true, result: 'Claude AI usage limit reached' }),
      ]);
      expect(outcome).toMatchObject({ status: 'error', error: `Pro usage limit reached — resets at ${resetText} (Claude AI usage limit reached)` });
    });

    it('a crash or a missing result after a rejected limit gets the same message', async () => {
      const rejected = limit({ status: 'rejected', resetsAt: RESETS });
      const thrown = createSdkRunner(fakeQuery(async function* () { yield init; yield rejected; throw new Error('exit 1'); }));
      const crashed = await thrown.run(spec, () => {}).done;
      expect(crashed).toMatchObject({ error: `Pro usage limit reached — resets at ${resetText} (exit 1)` });
      const { outcome } = await runWith([init, rejected]);
      expect(outcome).toMatchObject({ status: 'error' });
      // The SDK's own error is kept after the readable message.
      expect(outcome.status === 'error' && outcome.error).toMatch(new RegExp(`^Pro usage limit reached — resets at ${resetText.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} \\(.+\\)$`));
    });

    it('says the reset time is unknown when the SDK gives none', async () => {
      const { outcome } = await runWith([init, limit({ status: 'rejected' }), result({ subtype: 'error_during_execution', is_error: true })]);
      expect(outcome.status === 'error' && outcome.error).toMatch(/^Pro usage limit reached — resets at an unknown time \(.+\)$/);
    });

    it('a non-rejected limit leaves the error as it was', async () => {
      const { outcome } = await runWith([init, limit({ status: 'allowed_warning', resetsAt: RESETS }), result({ is_error: true, result: 'API Error: 529' })]);
      expect(outcome).toMatchObject({ status: 'error', error: 'API Error: 529' });
    });

    it('a rejected limit followed by success stays a success', async () => {
      const { outcome } = await runWith([init, limit({ status: 'rejected', resetsAt: RESETS }), limit({ status: 'allowed' }), result()]);
      expect(outcome.status).toBe('success');
    });
  });
});
