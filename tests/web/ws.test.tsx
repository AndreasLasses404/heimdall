// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { useEventStream } from '../../web/src/ws.ts';

class FakeSocket {
  static all: FakeSocket[] = [];
  onmessage: ((m: { data: string }) => void) | undefined;
  onclose: (() => void) | undefined;
  closed = false;
  url: string;
  constructor(url: string) { this.url = url; FakeSocket.all.push(this); }
  close() { this.closed = true; }
}
const Sub = ({ into }: { into: unknown[] }) => { useEventStream((ev) => into.push(ev)); return null; };

describe('useEventStream', () => {
  beforeEach(() => { FakeSocket.all = []; vi.stubGlobal('WebSocket', FakeSocket); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('shares one socket across subscribers, fans events out, and closes after the last unmounts', () => {
    const a: unknown[] = []; const b: unknown[] = [];
    const one = render(<Sub into={a} />);
    const two = render(<Sub into={b} />);
    expect(FakeSocket.all).toHaveLength(1);
    FakeSocket.all[0]!.onmessage!({ data: JSON.stringify({ kind: 'state', taskId: 't' }) });
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    one.unmount();
    expect(FakeSocket.all[0]!.closed).toBe(false);
    FakeSocket.all[0]!.onmessage!({ data: '{"kind":"state"}' });
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(2);
    two.unmount();
    expect(FakeSocket.all[0]!.closed).toBe(true);
  });

  it('ignores a malformed frame', () => {
    const a: unknown[] = [];
    render(<Sub into={a} />);
    FakeSocket.all[0]!.onmessage!({ data: 'not json' });
    expect(a).toHaveLength(0);
  });
});
