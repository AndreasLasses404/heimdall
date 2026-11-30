// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import type { SpendSummary } from '../../web/src/api.ts';
import { mkTask } from './helpers.ts';

const api = vi.hoisted(() => ({ taskPage: vi.fn(), spend: vi.fn(), reorder: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({
  ...(await orig<typeof import('../../web/src/ws.ts')>()),
  useEventStream: () => {},
}));
const { Home } = await import('../../web/src/views/Home.tsx');

const RESETS = 1795000000;
const spend = (over: Partial<SpendSummary> = {}): SpendSummary => ({
  todayUsd: 1.25, monthUsd: 3.5, caps: { taskUsd: 5, dailyUsd: 20 }, auth: 'subscription', rateLimits: [], ...over,
});

describe('Home', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('labels usage as ≈ API-equivalent and not billed in subscription mode', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    api.spend.mockResolvedValue(spend());
    render(<Home />);
    expect(await screen.findByText('Usage (≈ API-equivalent, not billed)')).toBeTruthy();
    expect(screen.getByText('Billed to: your Pro subscription, no extra charges')).toBeTruthy();
    expect(screen.queryByText('Spend')).toBeNull();
    expect(screen.getByText(/Today ≈\$1\.25 \/ ≈\$20\.00/)).toBeTruthy();
  });

  it('shows plain spend in API-key mode', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    api.spend.mockResolvedValue(spend({ auth: 'apiKey' }));
    render(<Home />);
    expect(await screen.findByText('Spend')).toBeTruthy();
    expect(screen.getByText(/Today \$1\.25 \/ \$20\.00/)).toBeTruthy();
    expect(screen.queryByText(/API-equivalent/)).toBeNull();
    expect(screen.queryByText(/Billed to/)).toBeNull();
  });

  it('lays the panels out in three rows: usage, then work in flight, then all tasks', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    api.spend.mockResolvedValue(spend({
      rateLimits: [{ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.1, resetsAt: RESETS, observedAt: '2026-11-27T10:00:00Z' }],
    }));
    render(<Home />);
    await screen.findByText('Pro usage');
    const headings = (row: string) => within(screen.getByTestId(row)).getAllByRole('heading').map((h) => h.textContent);
    expect(headings('home-usage')).toEqual(['Usage (≈ API-equivalent, not billed)', 'Pro usage']);
    expect(headings('home-work')).toEqual(['Running', 'Needs you', 'Queue']);
    expect(headings('home-all')).toEqual(['All tasks']);
    for (const row of ['home-usage', 'home-work', 'home-all']) expect(screen.getByTestId(row).classList.contains('panel-row')).toBe(true);
  });

  it('shows the latest Pro usage snapshot', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    api.spend.mockResolvedValue(spend({
      rateLimits: [{ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.82, resetsAt: RESETS, observedAt: '2026-11-27T10:00:00Z' }],
    }));
    render(<Home />);
    expect(await screen.findByText('Pro usage')).toBeTruthy();
    const text = screen.getByTestId('rate-limit').textContent!;
    expect(text).toContain('Nearing the limit');
    expect(text).toContain('5-hour window');
    expect(text).toContain('82%');
    expect(text).toContain(`resets at ${new Date(RESETS * 1000).toLocaleString()}`);
  });

  it('says the limit is reached when rejected, and hides the panel without a snapshot', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    api.spend.mockResolvedValue(spend({ rateLimits: [{ status: 'rejected', observedAt: 'x' }] }));
    render(<Home />);
    expect((await screen.findByTestId('rate-limit')).textContent).toContain('Usage limit reached');
    cleanup();
    api.spend.mockResolvedValue(spend());
    render(<Home />);
    await screen.findByText('Usage (≈ API-equivalent, not billed)');
    expect(screen.queryByText('Pro usage')).toBeNull();
  });

  it('shows every window, the most severe first: a rejected five_hour stays visible beside an allowed seven_day (S-m5)', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    api.spend.mockResolvedValue(spend({
      rateLimits: [
        { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.2, observedAt: 'y' },
        { status: 'allowed_warning', rateLimitType: 'seven_day_opus', utilization: 0.9, observedAt: 'z' },
        { status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESETS, observedAt: 'x' },
      ],
    }));
    render(<Home />);
    const rows = (await screen.findAllByTestId('rate-limit')).map((r) => r.textContent!);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/^Usage limit reached · 5-hour window/);
    expect(rows[1]).toMatch(/^Nearing the limit · 7-day Opus window/);
    expect(rows[2]).toMatch(/^Within the limit · 7-day window/);
  });

  it('reads utilization above 1 as already a percentage and clamps it to 0–100 (S-m7)', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    api.spend.mockResolvedValue(spend({
      rateLimits: [
        { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 82, observedAt: 'a' },
        { status: 'rejected', rateLimitType: 'seven_day', utilization: 140, observedAt: 'b' },
        { status: 'allowed', rateLimitType: 'overage', utilization: -0.5, observedAt: 'c' },
      ],
    }));
    render(<Home />);
    const rows = (await screen.findAllByTestId('rate-limit')).map((r) => r.textContent!);
    expect(rows[0]).toContain('100% used');
    expect(rows[1]).toContain('82% used');
    expect(rows[2]).toContain('0% used');
  });

  it('lists older active tasks under Running, Needs you and Queue when the newest 200 are all merged', async () => {
    const merged = Array.from({ length: 3 }, (_, i) => mkTask(`m${i}`, { state: 'merged', repo: 'o/merged', issueNumber: i + 1 }));
    api.taskPage.mockImplementation(async (q: { active?: boolean }) => q.active
      ? { items: [
        mkTask('b', { state: 'building', repo: 'o/build', issueNumber: 1 }),
        mkTask('a', { state: 'awaiting_decision', repo: 'o/decide', issueNumber: 2 }),
        mkTask('q', { state: 'queued', repo: 'o/queue', issueNumber: 3, queuePosition: 0 }),
      ] }
      : { items: merged });
    api.spend.mockResolvedValue(spend());
    render(<Home />);
    await screen.findAllByText('o/build#1');
    const section =(heading: string) => within(screen.getByTestId('home-work')).getByRole('heading', { name: heading }).parentElement!;
    expect(within(section('Running')).getByText('o/build#1')).toBeTruthy();
    expect(within(section('Needs you')).getByText('o/decide#2')).toBeTruthy();
    expect(within(section('Queue')).getByText('o/queue#3')).toBeTruthy();
  });
});
