import { randomUUID } from 'node:crypto';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { StreamEvent } from '../tasks/taskStore.ts';

export type RunSpec = { taskId: string; agent: 'saga' | 'thor' | 'forseti'; prompt: string; options: Options };
export type RunOutcome =
  | { status: 'success'; sessionId: string; totalCostUsd: number; structured: unknown }
  | { status: 'budget'; sessionId: string; totalCostUsd: number }
  | { status: 'aborted'; sessionId?: string; totalCostUsd: number }
  | { status: 'error'; sessionId?: string; totalCostUsd: number; error: string };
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

            if (m.type === 'system' && m.subtype === 'init') {
              out('state', { sessionId: m.session_id });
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
                final = { status: 'error', sessionId, totalCostUsd, error: String(m.result ?? 'agent reported an error') };
              } else if (m.subtype === 'success' && m.structured_output === undefined) {
                final = { status: 'error', sessionId, totalCostUsd, error: 'agent returned no structured output' };
              } else if (m.subtype === 'success') {
                final = { status: 'success', sessionId: m.session_id, totalCostUsd, structured: m.structured_output };
              } else if (m.subtype === 'error_max_budget_usd') {
                final = { status: 'budget', sessionId: m.session_id, totalCostUsd };
              } else {
                final = { status: 'error', sessionId, totalCostUsd, error: String(m.subtype) };
              }
            }
          }
          if (controller.signal.aborted) return { status: 'aborted', sessionId, totalCostUsd };
          return final ?? { status: 'error', sessionId, totalCostUsd, error: 'agent ended without a result' };
        } catch (e) {
          if (controller.signal.aborted) return { status: 'aborted', sessionId, totalCostUsd };
          return { status: 'error', sessionId, totalCostUsd, error: errMessage(e) };
        }
      })();

      return { runId, done, abort: () => controller.abort() };
    },
  };
}
