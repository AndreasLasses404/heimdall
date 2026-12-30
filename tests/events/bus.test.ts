import { describe, it, expect } from 'vitest';
import { EventBus } from '../../src/events/bus.ts';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';

const ev: StreamEvent = { taskId: 't', runId: 'r', agent: 'eitri', seq: 1, ts: 'x', kind: 'text', payload: {} };

describe('EventBus', () => {
  it('fans out synchronously and unsubscribes', () => {
    const bus = new EventBus();
    const a: StreamEvent[] = []; const b: StreamEvent[] = [];
    const offA = bus.subscribe((e) => a.push(e));
    bus.subscribe((e) => b.push(e));
    bus.publish(ev);
    offA();
    bus.publish(ev);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(2);
  });

  it('a throwing subscriber does not stop the others', () => {
    const bus = new EventBus();
    const got: StreamEvent[] = [];
    bus.subscribe(() => { throw new Error('bad'); });
    bus.subscribe((e) => got.push(e));
    expect(() => bus.publish(ev)).not.toThrow();
    expect(got).toHaveLength(1);
  });
});
