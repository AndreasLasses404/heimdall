import type { StreamEvent } from '../tasks/taskStore.ts';

export class EventBus {
  private subs = new Set<(ev: StreamEvent) => void>();

  publish(ev: StreamEvent): void {
    for (const fn of [...this.subs]) {
      try { fn(ev); } catch { /* one bad subscriber must not affect the others */ }
    }
  }

  subscribe(fn: (ev: StreamEvent) => void): () => void {
    this.subs.add(fn);
    return () => { this.subs.delete(fn); };
  }
}
