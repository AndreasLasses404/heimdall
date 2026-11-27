import { useEffect, useRef } from 'react';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';

type Handler = (ev: StreamEvent) => void;

// One socket for the whole page, shared by every subscriber: opened by the first, closed after the last leaves.
const subscribers = new Set<Handler>();
let ws: WebSocket | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

function connect(): void {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const socket = new WebSocket(`${proto}://${location.host}/ws`);
  ws = socket;
  socket.onmessage = (m) => {
    let ev: StreamEvent;
    try { ev = JSON.parse(String(m.data)) as StreamEvent; } catch { return; } // ignore malformed frame
    for (const h of [...subscribers]) {
      try { h(ev); } catch (e) { console.error('event handler failed', e); }
    }
  };
  socket.onclose = () => {
    if (ws === socket && subscribers.size > 0) timer = setTimeout(connect, 1500);
  };
}

function subscribe(h: Handler): () => void {
  subscribers.add(h);
  if (subscribers.size === 1) connect();
  return () => {
    subscribers.delete(h);
    if (subscribers.size > 0) return;
    clearTimeout(timer);
    const socket = ws;
    ws = undefined;
    socket?.close();
  };
}

/** Subscribe to the live event socket (shared; reconnects with a short delay). Handler is always the latest one. */
export function useEventStream(onEvent: Handler): void {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => subscribe((ev) => handler.current(ev)), []);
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
