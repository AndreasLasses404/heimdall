// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { mkTask } from './helpers.ts';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';

const api = vi.hoisted(() => ({ taskPage: vi.fn(), stream: vi.fn(), reorder: vi.fn(), spend: vi.fn() }));
const spendOf = (auth: 'subscription' | 'apiKey') => ({ todayUsd: 0, monthUsd: 0, caps: { dailyUsd: 20 }, auth, rateLimits: [] });
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({ ...(await orig<typeof import('../../web/src/ws.ts')>()), useEventStream: () => {} }));
const { Eitri } = await import('../../web/src/views/Eitri.tsx');

const ev = (agent: StreamEvent['agent'], text: string, seq: number): StreamEvent =>
  ({ taskId: 'b1', runId: `r-${agent}`, agent, seq, ts: 'x', kind: 'text', payload: { text } });
const report = (over = {}) => ({ summary: 'Did the thing', filesChanged: ['a.ts', 'b.ts'], testsRun: 't', testsPassed: true, concerns: [], ...over });

describe('Eitri page', () => {
  beforeEach(() => { api.spend.mockResolvedValue(spendOf('apiKey')); });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('shows plain empty states', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    render(<Eitri />);
    expect(await screen.findByText('Eitri is idle.')).toBeTruthy();
    expect(screen.getByText('Queue is empty.')).toBeTruthy();
    expect(screen.getByText('Eitri has not finished any work yet.')).toBeTruthy();
  });

  it('shows the building task with only Eitri output', async () => {
    api.taskPage.mockResolvedValue({ items: [mkTask('b1', { state: 'building', issueNumber: 5 })] });
    api.stream.mockResolvedValue([ev('eitri', 'forging', 1), ev('forseti', 'reviewing', 1)]);
    render(<Eitri />);
    const forge = (await screen.findByRole('heading', { name: 'At the forge' })).closest('section')!;
    expect(within(forge).getByRole('link', { name: 'o/r#5' }).getAttribute('href')).toBe('#/task/b1');
    expect(await within(forge).findByText('forging')).toBeTruthy();
    expect(within(forge).queryByText('reviewing')).toBeNull();
  });

  const resultEv = (): StreamEvent =>
    ({ taskId: 'b1', runId: 'r-eitri', agent: 'eitri', seq: 2, ts: 'x', kind: 'result', payload: { total_cost_usd: 0.42, num_turns: 3 } });

  it('labels the run cost as API-equivalent in subscription mode', async () => {
    api.spend.mockResolvedValue(spendOf('subscription'));
    api.taskPage.mockResolvedValue({ items: [mkTask('b1', { state: 'building', issueNumber: 5 })] });
    api.stream.mockResolvedValue([resultEv()]);
    render(<Eitri />);
    expect(await screen.findByText('done - 3 turns, ≈$0.42 API-equivalent')).toBeTruthy();
  });

  it('keeps the plain run cost in API-key mode', async () => {
    api.taskPage.mockResolvedValue({ items: [mkTask('b1', { state: 'building', issueNumber: 5 })] });
    api.stream.mockResolvedValue([resultEv()]);
    render(<Eitri />);
    expect(await screen.findByText('done - 3 turns, $0.42')).toBeTruthy();
  });

  it('renders as before when spend cannot be fetched', async () => {
    api.spend.mockRejectedValue(new Error('down'));
    api.taskPage.mockResolvedValue({ items: [mkTask('b1', { state: 'building', issueNumber: 5 })] });
    api.stream.mockResolvedValue([resultEv()]);
    render(<Eitri />);
    expect(await screen.findByText('done - 3 turns, $0.42')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says output is unavailable when the stream cannot be fetched', async () => {
    api.taskPage.mockResolvedValue({ items: [mkTask('b1', { state: 'building' })] });
    api.stream.mockRejectedValue(new Error('down'));
    render(<Eitri />);
    expect(await screen.findByText('Output unavailable')).toBeTruthy();
  });

  it('lists the queue in order', async () => {
    api.taskPage.mockResolvedValue({ items: [mkTask('q2', { issueNumber: 2, queuePosition: 2 }), mkTask('q1', { issueNumber: 1, queuePosition: 1 })] });
    render(<Eitri />);
    const q = (await screen.findByRole('heading', { name: 'Queue' })).closest('section')!;
    await within(q).findAllByRole('link');
    expect(within(q).getAllByRole('link').map((l) => l.textContent)).toEqual(['o/r#1', 'o/r#2']);
  });

  it('lists recent work newest first with tests, files and state', async () => {
    api.taskPage.mockResolvedValue({ items: [
      mkTask('old', { state: 'merged', issueNumber: 1, updatedAt: '2026-01-01T00:00:00Z', lastReport: report() }),
      mkTask('new', { state: 'reviewing', issueNumber: 2, updatedAt: '2026-02-01T00:00:00Z', lastReport: report({ testsPassed: false, filesChanged: ['x.ts'], summary: 'Half done' }) }),
      mkTask('none', { issueNumber: 3 }),
    ] });
    render(<Eitri />);
    const sec = (await screen.findByRole('heading', { name: 'Recent work' })).closest('section')!;
    await within(sec).findByText('Half done');
    expect(within(sec).getAllByRole('link').map((l) => l.textContent)).toEqual(['o/r#2', 'o/r#1']);
    expect(within(sec).getByText('tests failed')).toBeTruthy();
    expect(within(sec).getByText('1 file changed')).toBeTruthy();
    expect(within(sec).getByText('2 files changed')).toBeTruthy();
    expect(within(sec).getByText('merged')).toBeTruthy();
  });

  it('has an h1 beside a decorative Eitri rune tile', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    const { container } = render(<Eitri />);
    await screen.findByText('Eitri is idle.');
    expect(screen.getByRole('heading', { level: 1, name: 'Eitri' })).toBeTruthy();
    const tile = container.querySelector('.page-tile')!;
    expect(tile.getAttribute('aria-hidden')).toBe('true');
    expect(tile.classList.contains('tone-tile-eitri')).toBe(true);
  });

  it('heads a live run with its repo, state, fix round and cost', async () => {
    api.taskPage.mockResolvedValue({ items: [mkTask('b1', { state: 'building', issueNumber: 5, fixRound: 1, spend: 0.71 })] });
    api.stream.mockResolvedValue([]);
    const { container } = render(<Eitri />);
    await screen.findByRole('link', { name: 'o/r#5' });
    const head = container.querySelector('.forge-run-head') as HTMLElement;
    expect(within(head).getByText('o/r')).toBeTruthy();
    expect(within(head).getByText('building · fix 1/2')).toBeTruthy();
    expect(within(head).getByText('$0.71')).toBeTruthy();
  });
});

