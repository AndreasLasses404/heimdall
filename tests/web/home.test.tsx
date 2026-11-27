// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { SpendSummary } from '../../web/src/api.ts';

const api = vi.hoisted(() => ({ tasks: vi.fn(), spend: vi.fn(), reorder: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({
  ...(await orig<typeof import('../../web/src/ws.ts')>()),
  useEventStream: () => {},
}));
const { Home } = await import('../../web/src/views/Home.tsx');

const RESETS = 1795000000;
const spend = (over: Partial<SpendSummary> = {}): SpendSummary => ({
  todayUsd: 1.25, monthUsd: 3.5, caps: { taskUsd: 5, dailyUsd: 20 }, auth: 'subscription', rateLimit: null, ...over,
});

describe('Home', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('labels spend as ≈ API-equivalent in subscription mode', async () => {
    api.tasks.mockResolvedValue([]);
    api.spend.mockResolvedValue(spend());
    render(<Home />);
    expect(await screen.findByText('Spend (≈ API-equivalent)')).toBeTruthy();
    expect(screen.getByText(/Today ≈\$1\.25 \/ ≈\$20\.00/)).toBeTruthy();
  });

  it('shows plain spend in API-key mode', async () => {
    api.tasks.mockResolvedValue([]);
    api.spend.mockResolvedValue(spend({ auth: 'apiKey' }));
    render(<Home />);
    expect(await screen.findByText('Spend')).toBeTruthy();
    expect(screen.getByText(/Today \$1\.25 \/ \$20\.00/)).toBeTruthy();
    expect(screen.queryByText(/API-equivalent/)).toBeNull();
  });

  it('shows the latest Pro usage snapshot', async () => {
    api.tasks.mockResolvedValue([]);
    api.spend.mockResolvedValue(spend({
      rateLimit: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.82, resetsAt: RESETS, observedAt: '2026-11-27T10:00:00Z' },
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
    api.tasks.mockResolvedValue([]);
    api.spend.mockResolvedValue(spend({ rateLimit: { status: 'rejected', observedAt: 'x' } }));
    render(<Home />);
    expect((await screen.findByTestId('rate-limit')).textContent).toContain('Usage limit reached');
    cleanup();
    api.spend.mockResolvedValue(spend());
    render(<Home />);
    await screen.findByText('Spend (≈ API-equivalent)');
    expect(screen.queryByText('Pro usage')).toBeNull();
  });
});
