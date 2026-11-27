// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { mkTask } from './helpers.ts';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';

const api = vi.hoisted(() => ({ tasks: vi.fn(), stream: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({ ...(await orig<typeof import('../../web/src/ws.ts')>()), useEventStream: () => {} }));
const { Forseti } = await import('../../web/src/views/Forseti.tsx');

const ev = (agent: StreamEvent['agent'], text: string): StreamEvent =>
  ({ taskId: 'r1', runId: `r-${agent}`, agent, seq: 1, ts: 'x', kind: 'text', payload: { text } });

describe('Forseti page', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('shows plain empty states', async () => {
    api.tasks.mockResolvedValue([]);
    render(<Forseti />);
    expect(await screen.findByText('Nothing is in review.')).toBeTruthy();
    expect(screen.getByText('Forseti has not given a verdict yet.')).toBeTruthy();
  });

  it('shows the reviewing task with only Forseti output', async () => {
    api.tasks.mockResolvedValue([mkTask('r1', { state: 'reviewing', issueNumber: 4 })]);
    api.stream.mockResolvedValue([ev('thor', 'building'), ev('forseti', 'reading the diff')]);
    render(<Forseti />);
    expect(await screen.findByText('reading the diff')).toBeTruthy();
    expect(screen.queryByText('building')).toBeNull();
  });

  it('lists verdicts newest first with severity counts, fix round and PR link', async () => {
    api.tasks.mockResolvedValue([
      mkTask('old', { issueNumber: 1, updatedAt: '2026-01-01T00:00:00Z', lastVerdict: { verdict: 'approve', summary: 'Looks good', findings: [] } }),
      mkTask('new', {
        issueNumber: 2, updatedAt: '2026-02-01T00:00:00Z', fixRound: 1, prNumber: 8,
        lastVerdict: {
          verdict: 'fix', summary: 'Needs work',
          findings: [{ severity: 'major', explanation: 'a' }, { severity: 'major', explanation: 'b' }, { severity: 'minor', explanation: 'c' }],
        },
      }),
    ]);
    render(<Forseti />);
    const sec = (await screen.findByRole('heading', { name: 'Recent verdicts' })).closest('section')!;
    await within(sec).findByText('Needs work');
    const items = sec.querySelectorAll('.item');
    expect(items[0]!.textContent).toContain('o/r#2');
    expect(items[1]!.textContent).toContain('o/r#1');
    expect(within(sec).getByText('2 major')).toBeTruthy();
    expect(within(sec).getByText('1 minor')).toBeTruthy();
    expect(within(sec).getByText('No findings')).toBeTruthy();
    expect(within(sec).getByText('fix round 1/2')).toBeTruthy();
    expect(within(sec).getByRole('link', { name: 'PR #8' }).getAttribute('href')).toBe('https://github.com/o/r/pull/8');
  });
});
