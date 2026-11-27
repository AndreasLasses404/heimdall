// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { StreamPane } from '../../web/src/components/StreamPane.tsx';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';

let seq = 0;
function ev(kind: StreamEvent['kind'], payload: unknown, runId = 'r1'): StreamEvent {
  return { taskId: 't1', runId, agent: 'thor', seq: ++seq, ts: '2026-01-01T00:00:00Z', kind, payload };
}

describe('StreamPane', () => {
  afterEach(cleanup);

  it('merges text deltas', () => {
    render(<StreamPane events={[ev('text_delta', { text: 'Hel' }), ev('text_delta', { text: 'lo ' }), ev('text_delta', { text: 'world' })]} />);
    const blocks = screen.getAllByTestId('text-block');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.textContent).toBe('Hello world');
  });

  it('an unrendered event (rate_limit) between text deltas does not split the text block (S-m6)', () => {
    render(<StreamPane events={[
      ev('text_delta', { text: 'Hel' }), ev('rate_limit', { status: 'allowed', rateLimitType: 'five_hour' }), ev('text_delta', { text: 'lo' }),
      ev('text', { text: 'Hello' }),
    ]} />);
    const blocks = screen.getAllByTestId('text-block');
    expect(blocks.map((b) => b.textContent)).toEqual(['Hello']);
    expect(screen.getAllByTestId('event')).toHaveLength(1);
  });

  it('marks an estimated run cost with ≈', () => {
    render(<StreamPane events={[ev('result', { subtype: 'estimated', total_cost_usd: 0.6, estimated: true })]} />);
    expect(screen.getByText(/≈\$0\.60/)).toBeTruthy();
  });

  it('shows blocked event in red with reason', () => {
    render(<StreamPane events={[ev('blocked', { tool: 'Bash', reason: 'denied: rm -rf' })]} />);
    const row = screen.getByTestId('blocked-row');
    expect(row.textContent).toContain('denied: rm -rf');
    expect(row.className).toContain('blocked');
  });

  it('indents subagent events', () => {
    render(<StreamPane events={[ev('text', { text: 'main work' }), ev('text', { text: 'helper work', subagent: true })]} />);
    const sub = screen.getByText('helper work').closest('[data-testid="event"]')!;
    expect(sub.className).toContain('subagent');
    expect(sub.textContent).toContain('helper');
    const main = screen.getByText('main work').closest('[data-testid="event"]')!;
    expect(main.className).not.toContain('subagent');
  });
});
