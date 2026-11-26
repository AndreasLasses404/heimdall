import { useEffect, useRef } from 'react';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';

/** Subscribe to the live event socket; reconnects with a short delay. Handler is always the latest one. */
export function useEventStream(onEvent: (ev: StreamEvent) => void): void {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => {
    let ws: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onmessage = (m) => {
        try { handler.current(JSON.parse(String(m.data)) as StreamEvent); } catch { /* ignore malformed frame */ }
      };
      ws.onclose = () => { if (!closed) timer = setTimeout(connect, 1500); };
    };
    connect();
    return () => { closed = true; clearTimeout(timer); ws?.close(); };
  }, []);
}

/** Merge events into a list, dropping duplicates (seq is per run). */
export function mergeEvents(list: StreamEvent[], incoming: StreamEvent[]): StreamEvent[] {
  const seen = new Set(list.map((e) => `${e.runId}:${e.seq}`));
  const out = [...list];
  for (const e of incoming) {
    const k = `${e.runId}:${e.seq}`;
    if (!seen.has(k)) { seen.add(k); out.push(e); }
  }
  return out;
}
