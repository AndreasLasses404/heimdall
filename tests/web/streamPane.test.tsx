// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { StreamPane } from '../../web/src/components/StreamPane.tsx';
import { API_EQUIVALENT_HINT } from '../../web/src/components/CostBadge.tsx';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';

let seq = 0;
function ev(kind: StreamEvent['kind'], payload: unknown, runId = 'r1'): StreamEvent {
  return { taskId: 't1', runId, agent: 'eitri', seq: ++seq, ts: '2026-01-01T00:00:00Z', kind, payload };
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

  describe('result line cost label', () => {
    const resultLine = (container: HTMLElement) => container.querySelector('.result') as HTMLElement;

    it('labels a normal result as API-equivalent in subscription mode', () => {
      const { container } = render(<StreamPane apiEquivalent events={[ev('result', { total_cost_usd: 0.42, num_turns: 3 })]} />);
      expect(resultLine(container).textContent).toBe('done - 3 turns, ≈$0.42 API-equivalent');
      expect(resultLine(container).getAttribute('title')).toContain(API_EQUIVALENT_HINT);
    });

    it('labels an estimated result as API-equivalent in subscription mode', () => {
      const { container } = render(<StreamPane apiEquivalent events={[ev('result', { subtype: 'estimated', total_cost_usd: 0.6, estimated: true })]} />);
      expect(resultLine(container).textContent).toBe('ended - ≈$0.60 API-equivalent (estimated)');
      const title = resultLine(container).getAttribute('title')!;
      expect(title).toContain(API_EQUIVALENT_HINT);
      expect(title).toContain('Run ended without a cost report; estimated from token usage');
    });

    it('does not mention API-equivalent when the prop is not set', () => {
      const { container } = render(<StreamPane events={[
        ev('result', { total_cost_usd: 0.42, num_turns: 3 }, 'r1'),
        ev('result', { total_cost_usd: 0.6, estimated: true }, 'r2'),
      ]} />);
      const lines = Array.from(container.querySelectorAll('.result')) as HTMLElement[];
      // newest run first
      expect(lines.map((l) => l.textContent)).toEqual(['ended - ≈$0.60 (estimated)', 'done - 3 turns, $0.42']);
      expect(lines[1]!.getAttribute('title')).toBeNull();
      expect(lines[0]!.getAttribute('title')).toBe('Run ended without a cost report; estimated from token usage');
      expect(container.textContent).not.toContain('API-equivalent');
    });
  });

  it('shows blocked event in red with reason', () => {
    render(<StreamPane events={[ev('blocked', { tool: 'Bash', reason: 'denied: rm -rf' })]} />);
    const row = screen.getByTestId('blocked-row');
    expect(row.textContent).toContain('denied: rm -rf');
    expect(row.className).toContain('blocked');
  });

  describe('runs', () => {
    it('folds a finished earlier run into a closed details with the agent, run id and result, and keeps the last run open', () => {
      const { container } = render(<StreamPane events={[
        ev('text', { text: 'first run work' }, 'r1'),
        ev('result', { total_cost_usd: 0.42, num_turns: 3 }, 'r1'),
        ev('text', { text: 'second run work' }, 'r2'),
        ev('result', { total_cost_usd: 0.6, num_turns: 5 }, 'r2'),
      ]} />);
      const runs = screen.getAllByTestId('run');
      expect(runs[0]!.tagName).not.toBe('DETAILS');
      expect(runs[1]!.tagName).toBe('DETAILS');
      expect((runs[1] as HTMLDetailsElement).open).toBe(false);
      const summary = runs[1]!.querySelector('summary')!;
      expect(summary.textContent).toContain('eitri');
      expect(summary.textContent).toContain('r1');
      expect(summary.textContent).toContain('done - 3 turns, $0.42');
      expect(container.querySelectorAll('details.run-folded')).toHaveLength(1);
      expect(screen.getByText('second run work')).toBeTruthy();
    });

    it('does not fold an earlier run that never reported a result, and shows a running dot only on the live last run', () => {
      const { container } = render(<StreamPane events={[
        ev('text', { text: 'crashed' }, 'r1'),
        ev('text', { text: 'working' }, 'r2'),
      ]} />);
      expect(container.querySelectorAll('details.run-folded')).toHaveLength(0);
      expect(container.querySelectorAll('.running-dot')).toHaveLength(1);
      expect(screen.getAllByTestId('run')[0]!.querySelector('.running-dot')).toBeTruthy();
    });

    it('lists runs newest first, with the live run on top and events in time order inside a run', () => {
      render(<StreamPane events={[
        ev('text', { text: 'a1' }, 'r1'), ev('result', { total_cost_usd: 0.1, num_turns: 1 }, 'r1'),
        ev('text', { text: 'b1' }, 'r2'), ev('result', { total_cost_usd: 0.1, num_turns: 1 }, 'r2'),
        ev('text', { text: 'c1' }, 'r3'), ev('text', { text: 'c2' }, 'r3'),
      ]} />);
      const runs = screen.getAllByTestId('run');
      expect(runs.map((r) => r.querySelector('.run-title .muted')!.textContent)).toEqual(['r3', 'r2', 'r1']);
      expect(runs[0]!.tagName).not.toBe('DETAILS');
      expect(runs[0]!.querySelector('.running-dot')).toBeTruthy();
      expect(runs[1]!.tagName).toBe('DETAILS');
      expect(runs[2]!.tagName).toBe('DETAILS');
      expect([...runs[0]!.querySelectorAll('[data-testid="text-block"]')].map((b) => b.textContent)).toEqual(['c1', 'c2']);
    });

    it('does not scroll the pane to the bottom', () => {
      // jsdom has no layout: give elements a scrollHeight so the old auto-scroll effect would have moved scrollTop.
      const spy = vi.spyOn(Element.prototype,'scrollHeight', 'get').mockReturnValue(1000);
      try {
        const { container, rerender } = render(<StreamPane events={[ev('text', { text: 'x' }, 'r1')]} />);
        rerender(<StreamPane events={[ev('text', { text: 'x' }, 'r1'), ev('text', { text: 'y' }, 'r2')]} />);
        expect((container.querySelector('.stream-pane') as HTMLElement).scrollTop).toBe(0);
      } finally {
        spy.mockRestore();
      }
    });

    it('shows no running dot once the last run has its result', () => {
      const { container } = render(<StreamPane events={[ev('text', { text: 'x' }, 'r1'), ev('result', { total_cost_usd: 0.1, num_turns: 1 }, 'r1')]} />);
      expect(container.querySelector('.running-dot')).toBeNull();
    });

    it('titles a run with the agent in its colour class and the run id', () => {
      render(<StreamPane events={[ev('text', { text: 'x' }, 'r-9')]} />);
      const title = screen.getByTestId('run').querySelector('.run-title')!;
      expect(title.querySelector('.agent-eitri')!.textContent).toBe('eitri');
      expect(title.textContent).toContain('r-9');
    });

    it('boxes tool calls in details and marks the helper chip', () => {
      const { container } = render(<StreamPane events={[ev('tool_use', { name: 'Edit', input: { a: 1 } }), ev('tool_result', { content: 'ok' }), ev('thinking', { text: 'hm' })]} />);
      expect(container.querySelector('details.tool')).toBeTruthy();
      expect(container.querySelector('details.tool-result')).toBeTruthy();
      expect(container.querySelector('details.thinking')).toBeTruthy();
    });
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
