import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { StreamEvent } from '../../../src/tasks/taskStore.ts';
import { API_EQUIVALENT_HINT, money } from './CostBadge.tsx';

type Item = { key: string; sub: boolean; node: ReactNode };

// Kinds toItems renders (besides text_delta). Anything else (e.g. rate_limit) is skipped without ending a text block.
const RENDERED = new Set<StreamEvent['kind']>(['text', 'thinking', 'tool_use', 'tool_result', 'blocked', 'error', 'result', 'state']);

const payloadOf = (e: StreamEvent) => (e.payload ?? {}) as Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v));

function summarize(input: unknown): string {
  const s = str(input).replace(/\s+/g, ' ');
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
}

function toItems(events: StreamEvent[], apiEquivalent: boolean): Item[] {
  const items: Item[] = [];
  let delta: { key: string; sub: boolean; text: string } | undefined;
  let lastDeltaText = '';
  const flush = () => {
    if (!delta) return;
    const d = delta;
    lastDeltaText = d.text;
    items.push({ key: d.key, sub: d.sub, node: <div data-testid="text-block" className="text">{d.text}</div> });
    delta = undefined;
  };
  for (const e of events) {
    const p = payloadOf(e);
    const sub = p.subagent === true;
    const key = `${e.runId}:${e.seq}`;
    if (e.kind === 'text_delta') {
      if (delta && delta.sub === sub) delta.text += str(p.text);
      else { flush(); delta = { key, sub, text: str(p.text) }; }
      continue;
    }
    if (!RENDERED.has(e.kind)) continue;
    flush();
    if (e.kind === 'text') {
      const text = str(p.text);
      if (text.trim() === lastDeltaText.trim()) { lastDeltaText = ''; continue; } // already streamed as deltas
      items.push({ key, sub, node: <div data-testid="text-block" className="text">{text}</div> });
    } else if (e.kind === 'thinking') {
      items.push({ key, sub, node: <details className="thinking"><summary>thinking</summary>{str(p.text)}</details> });
    } else if (e.kind === 'tool_use') {
      items.push({
        key, sub,
        node: (
          <details className="tool">
            <summary>{str(p.name)}({summarize(p.input)})</summary>
            <pre>{JSON.stringify(p.input, null, 2)}</pre>
          </details>
        ),
      });
    } else if (e.kind === 'tool_result') {
      items.push({ key, sub, node: <details className="tool-result"><summary>result</summary><pre>{str(p.content)}</pre></details> });
    } else if (e.kind === 'blocked') {
      items.push({
        key, sub,
        node: <div data-testid="blocked-row" className="blocked">blocked {str(p.tool)}: {str(p.reason)}</div>,
      });
    } else if (e.kind === 'error') {
      items.push({ key, sub, node: <div className="blocked">error: {str(p.message ?? p.error ?? p)}</div> });
    } else if (e.kind === 'result') {
      const total = Number(p.total_cost_usd ?? 0);
      const label = apiEquivalent ? ' API-equivalent' : '';
      items.push({
        key, sub,
        node: p.estimated === true
          ? (
            <div className="result" title={`Run ended without a cost report; estimated from token usage${apiEquivalent ? ` ${API_EQUIVALENT_HINT}` : ''}`}>
              {`ended - ${money(total, true)}${label} (estimated)`}
            </div>
          )
          : (
            <div className="result" title={apiEquivalent ? API_EQUIVALENT_HINT : undefined}>
              {`done - ${str(p.num_turns)} turns, ${money(total, apiEquivalent)}${label}`}
            </div>
          ),
      });
    } else if (e.kind === 'state') {
      items.push({ key, sub, node: <div className="state">{str(p.message ?? p.state)}</div> });
    }
  }
  flush();
  return items;
}

export function StreamPane({ events, apiEquivalent = false }: { events: StreamEvent[]; apiEquivalent?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const runs: Array<{ runId: string; agent: string; events: StreamEvent[] }> = [];
  for (const e of events) {
    let g = runs.find((r) => r.runId === e.runId);
    if (!g) { g = { runId: e.runId, agent: e.agent, events: [] }; runs.push(g); }
    g.events.push(e);
  }
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events]);
  return (
    <div
      className="stream-pane"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {runs.length === 0 && <div className="muted">No output yet.</div>}
      {runs.map((r) => (
        <div className="run" key={r.runId} data-testid="run">
          <div className="run-title">{r.agent} <span className="muted">{r.runId}</span></div>
          {toItems(r.events, apiEquivalent).map((it) => (
            <div key={it.key} data-testid="event" className={`event${it.sub ? ' subagent' : ''}`}>
              {it.sub && <span className="label">helper</span>}
              {it.node}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
