import { randomUUID } from 'node:crypto';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { Options, SDKMessage, SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk';
import type { StreamEvent } from '../tasks/taskStore.ts';
import type { TokenUsage } from '../budget/pricing.ts';

export type RunSpec = { taskId: string; agent: 'mimir' | 'eitri' | 'forseti'; prompt: string; options: Options };
export type RunOutcome =
  | { status: 'success'; sessionId: string; totalCostUsd: number; structured: unknown }
  // The subscription's usage window rejected the run. resetsAt is epoch seconds, when the SDK gives it.
  | { status: 'limited'; sessionId?: string; totalCostUsd: number; resetsAt?: number; usage?: TokenUsage[] }
  | { status: 'aborted'; sessionId?: string; totalCostUsd: number; usage?: TokenUsage[] }
  | { status: 'error'; sessionId?: string; totalCostUsd: number; error: string; usage?: TokenUsage[] };
export type EmitFn = (ev: Omit<StreamEvent, 'seq' | 'taskId' | 'agent' | 'runId' | 'ts'>) => void;
export interface AgentRunner {
  run(spec: RunSpec, emit: EmitFn): { runId: string; done: Promise<RunOutcome>; abort(): void };
}

const MAX_TOOL_RESULT = 4000;

function stringifyContent(content: unknown): string {
  let s: string;
  if (typeof content === 'string') s = content;
  else if (Array.isArray(content)) {
    s = content.map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text'
      ? String((b as { text?: unknown }).text ?? '') : JSON.stringify(b))).join('\n');
  } else s = JSON.stringify(content) ?? '';
  return s.slice(0, MAX_TOOL_RESULT);
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

// Token usage per API message, for pricing runs whose cost the SDK never reported.
// Assistant messages arrive once per content block and stream events repeat a
// message's usage, so each message keeps the largest figures seen for it.
class UsageTracker {
  private byMessage = new Map<string, TokenUsage>();
  private current = new Map<string, string>(); // stream (main or a sub-agent) -> message id
  private fallbackModel: string;

  constructor(fallbackModel: string) {
    this.fallbackModel = fallbackModel;
  }

  observe(m: any): void {
    const stream = String(m.parent_tool_use_id ?? 'main');
    if (m.type === 'assistant' && m.message) {
      this.add(String(m.message.id ?? m.uuid ?? this.byMessage.size), m.message.model, m.message.usage);
    } else if (m.type === 'stream_event' && m.event?.type === 'message_start' && m.event.message) {
      const id = String(m.event.message.id ?? `${stream}:${this.byMessage.size}`);
      this.current.set(stream, id);
      this.add(id, m.event.message.model, m.event.message.usage);
    } else if (m.type === 'stream_event' && m.event?.type === 'message_delta') {
      const id = this.current.get(stream);
      if (id !== undefined) this.add(id, undefined, m.event.usage);
    }
  }

  private add(id: string, model: unknown, usage: any): void {
    const prev = this.byMessage.get(id) ?? { model: this.fallbackModel, inputTokens: 0, outputTokens: 0 };
    const input = num(usage?.input_tokens) + num(usage?.cache_creation_input_tokens) + num(usage?.cache_read_input_tokens);
    this.byMessage.set(id, {
      model: typeof model === 'string' && model ? model : prev.model,
      inputTokens: Math.max(prev.inputTokens, input),
      outputTokens: Math.max(prev.outputTokens, num(usage?.output_tokens)),
    });
  }

  usage(): TokenUsage[] {
    return [...this.byMessage.values()].filter((u) => u.inputTokens > 0 || u.outputTokens > 0);
  }
}

/** Readable failure for a run the claude.ai subscription rate limit stopped. resetsAt is epoch seconds. */
export function usageLimitMessage(resetsAt?: number): string {
  const when = typeof resetsAt === 'number' && Number.isFinite(resetsAt)
    ? new Date(resetsAt * 1000).toLocaleString() : 'an unknown time';
  return `Pro usage limit reached — resets at ${when}`;
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createSdkRunner(queryFn: typeof query = query): AgentRunner {
  return {
    run(spec, emit) {
      const runId = randomUUID();
      const controller = new AbortController();
      let sessionId: string | undefined;
      let totalCostUsd = 0;
      let costReported = false;
      let rateLimit: SDKRateLimitInfo | undefined; // latest subscription rate-limit info of this run
      const tracker = new UsageTracker(typeof spec.options.model === 'string' ? spec.options.model : 'unknown');
      // Without a reported cost (no result, or a crash result with zeroed cost) the caller prices the tokens seen.
      const unpriced = (): { usage?: TokenUsage[] } => {
        const usage = tracker.usage();
        return !costReported && usage.length > 0 ? { usage } : {};
      };

      // An error while the subscription limit is rejecting requests is that limit, not a failure of the task.
      const explain = (o: RunOutcome): RunOutcome => {
        if (o.status !== 'error' || rateLimit?.status !== 'rejected') return o;
        const { error: _error, ...rest } = o;
        return { ...rest, status: 'limited', ...(typeof rateLimit.resetsAt === 'number' ? { resetsAt: rateLimit.resetsAt } : {}) };
      };

      const done = (async (): Promise<RunOutcome> => {
        let final: RunOutcome | undefined;
        try {
          const q = queryFn({
            prompt: spec.prompt,
            options: { ...spec.options, includePartialMessages: true, abortController: controller },
          });
          for await (const msg of q as AsyncIterable<SDKMessage>) {
            const m = msg as any;
            const sub = m.parent_tool_use_id != null;
            const out = (kind: Parameters<EmitFn>[0]['kind'], payload: Record<string, unknown>) =>
              emit({ kind, payload: sub ? { ...payload, subagent: true } : payload });

            if (m.session_id) sessionId = m.session_id;
            if (typeof m.total_cost_usd === 'number') totalCostUsd = m.total_cost_usd;
            if (totalCostUsd > 0) costReported = true;
            tracker.observe(m);

            if (m.type === 'system' && m.subtype === 'init') {
              out('state', { sessionId: m.session_id });
            } else if (m.type === 'rate_limit_event' && m.rate_limit_info && typeof m.rate_limit_info === 'object') {
              rateLimit = m.rate_limit_info as SDKRateLimitInfo;
              out('rate_limit', { ...rateLimit });
            } else if (m.type === 'stream_event') {
              const ev = m.event;
              if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
                out('text_delta', { text: ev.delta.text });
              }
            } else if (m.type === 'assistant') {
              for (const b of m.message?.content ?? []) {
                if (b.type === 'text') out('text', { text: b.text });
                else if (b.type === 'thinking') out('thinking', { text: b.thinking });
                else if (b.type === 'tool_use') out('tool_use', { name: b.name, input: b.input });
              }
            } else if (m.type === 'user') {
              const blocks = m.message?.content;
              if (Array.isArray(blocks)) {
                for (const b of blocks) {
                  if (b.type === 'tool_result') {
                    out('tool_result', { toolUseId: b.tool_use_id, content: stringifyContent(b.content) });
                  }
                }
              }
            } else if (m.type === 'result') {
              out('result', { subtype: m.subtype, total_cost_usd: m.total_cost_usd, num_turns: m.num_turns });
              if (m.subtype === 'success' && m.is_error === true) {
                final = { status: 'error', sessionId, totalCostUsd, error: String(m.result ?? 'agent reported an error'), ...unpriced() };
              } else if (m.subtype === 'success' && m.structured_output === undefined) {
                final = { status: 'error', sessionId, totalCostUsd, error: 'agent returned no structured output', ...unpriced() };
              } else if (m.subtype === 'success') {
                final = { status: 'success', sessionId: m.session_id, totalCostUsd, structured: m.structured_output };
              } else {
                final = { status: 'error', sessionId, totalCostUsd, error: String(m.subtype), ...unpriced() };
              }
            }
          }
          if (controller.signal.aborted) return { status: 'aborted', sessionId, totalCostUsd, ...unpriced() };
          return final ?? { status: 'error', sessionId, totalCostUsd, error: 'agent ended without a result', ...unpriced() };
        } catch (e) {
          if (controller.signal.aborted) return { status: 'aborted', sessionId, totalCostUsd, ...unpriced() };
          // The SDK may throw after yielding a result. A success outcome already read must survive;
          // for an error result the thrown message is more specific.
          if (final && final.status !== 'error') return final;
          return { status: 'error', sessionId, totalCostUsd, error: errMessage(e), ...unpriced() };
        }
      })().then(explain);

      return { runId, done, abort: () => controller.abort() };
    },
  };
}
