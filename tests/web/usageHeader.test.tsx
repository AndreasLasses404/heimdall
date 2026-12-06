// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import type { SpendSummary, RateLimitSnapshot, StreamEvent } from '../../web/src/api.ts';

const api = vi.hoisted(() => ({ spend: vi.fn() }));
const ws = vi.hoisted(() => ({ handler: undefined as undefined | ((ev: unknown) => void) }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', () => ({ useEventStream: (h: (ev: unknown) => void) => { ws.handler = h; } }));
const { UsageHeader, formatResetsIn, meterView, pickWindow } = await import('../../web/src/components/UsageHeader.tsx');

const NOW = Date.parse('2026-11-30T12:00:00Z');
const inSecs = (s: number) => Math.floor(NOW / 1000) + s;
const spend = (rateLimits: RateLimitSnapshot[], over: Partial<SpendSummary> = {}): SpendSummary => ({
  todayUsd: 0, monthUsd: 0, caps: { taskUsd: 5, dailyUsd: 20 }, auth: 'subscription', rateLimits, ...over,
});
const snap = (over: Partial<RateLimitSnapshot>): RateLimitSnapshot => ({ status: 'allowed', observedAt: '2026-11-30T11:59:00Z', ...over });
const fire = (ev: Partial<StreamEvent>) => act(async () => { ws.handler?.(ev); });
const settle = () => act(async () => { await Promise.resolve(); });

describe('UsageHeader', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }); vi.setSystemTime(NOW); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); ws.handler = undefined; });

  it('shows both meters with aria values, status class, percentage and countdown', async () => {
    api.spend.mockResolvedValue(spend([
      snap({ rateLimitType: 'five_hour', status: 'allowed_warning', utilization: 0.82, resetsAt: inSecs(3 * 3600 + 5 * 60 + 30) }),
      snap({ rateLimitType: 'seven_day', status: 'rejected', utilization: 100, resetsAt: inSecs(2 * 86400 + 5 * 3600) }),
    ]));
    render(<UsageHeader />);
    const five = await screen.findByRole('meter', { name: '5-hour usage' });
    const week = screen.getByRole('meter', { name: 'Weekly usage' });
    expect(five.getAttribute('aria-valuenow')).toBe('82');
    expect(five.getAttribute('aria-valuemin')).toBe('0');
    expect(five.getAttribute('aria-valuemax')).toBe('100');
    expect(five.getAttribute('data-status')).toBe('allowed_warning');
    expect(five.classList.contains('usage-meter--allowed_warning')).toBe(true);
    expect((five.firstElementChild as HTMLElement).style.width).toBe('82%');
    expect(week.getAttribute('aria-valuenow')).toBe('100');
    expect(week.getAttribute('data-status')).toBe('rejected');
    expect(screen.getAllByRole('meter')).toHaveLength(2);
    expect(screen.getByText('5h')).toBeTruthy();
    expect(screen.getByText('Week')).toBeTruthy();
    expect(screen.getByText('82%')).toBeTruthy();
    expect(screen.getByText('resets in 3h 5m')).toBeTruthy();
    expect(screen.getByText('resets in 2d 5h')).toBeTruthy();
    const title = screen.getByTestId('usage-five_hour').getAttribute('title') ?? '';
    expect(title).toContain(new Date(inSecs(3 * 3600 + 5 * 60 + 30) * 1000).toLocaleString());
    expect(title).toContain(`as of ${new Date('2026-11-30T11:59:00Z').toLocaleString()}`);
  });

  it('labels the bar and shows a status chip per window: allowed, warning, rejected, none', async () => {
    api.spend.mockResolvedValue(spend([
      snap({ rateLimitType: 'five_hour', status: 'allowed_warning', utilization: 0.82, resetsAt: inSecs(3600) }),
      snap({ rateLimitType: 'seven_day', status: 'rejected', utilization: 1, resetsAt: inSecs(86400 * 2) }),
    ]));
    const { unmount } = render(<UsageHeader />);
    await screen.findAllByRole('meter');
    expect(screen.getByText('Plan usage').querySelector('.usage-title-rune')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('group', { name: 'Plan usage' })).toBeTruthy();
    expect(screen.getByTestId('usage-five_hour').querySelector('.usage-chip')?.textContent).toBe('warning');
    expect(screen.getByTestId('usage-seven_day').querySelector('.usage-chip')?.textContent).toBe('rejected');
    unmount();
    api.spend.mockResolvedValue(spend([snap({ rateLimitType: 'five_hour', status: 'allowed', utilization: 0.1, resetsAt: inSecs(600) })]));
    render(<UsageHeader />);
    await screen.findAllByRole('meter');
    expect(screen.getByTestId('usage-five_hour').querySelector('.usage-chip')?.textContent).toBe('allowed');
    expect(screen.getByTestId('usage-seven_day').querySelector('.usage-chip')).toBeNull();
  });

  it('colours an allowed window as allowed', async () => {
    api.spend.mockResolvedValue(spend([snap({ rateLimitType: 'five_hour', utilization: 0.1, resetsAt: inSecs(600) })]));
    render(<UsageHeader />);
    expect((await screen.findByRole('meter', { name: '5-hour usage' })).getAttribute('data-status')).toBe('allowed');
  });

  it('ignores the other windows', async () => {
    api.spend.mockResolvedValue(spend([
      snap({ rateLimitType: 'seven_day_opus', utilization: 0.9 }),
      snap({ rateLimitType: 'seven_day_sonnet', utilization: 0.8 }),
      snap({ rateLimitType: 'overage', utilization: 0.7 }),
      snap({ rateLimitType: 'seven_day_overage_included', utilization: 0.6 }),
      snap({ rateLimitType: 'five_hour', utilization: 0.3 }),
    ]));
    render(<UsageHeader />);
    await screen.findAllByRole('meter');
    expect(screen.getAllByRole('meter')).toHaveLength(2);
    expect(screen.getByRole('meter', { name: '5-hour usage' }).getAttribute('aria-valuenow')).toBe('30');
    expect(screen.getByRole('meter', { name: 'Weekly usage' }).getAttribute('aria-valuenow')).toBe('0');
    expect(screen.queryByText('90%')).toBeNull();
  });

  it('shows an empty muted meter and "no data yet" for a window without a reading', async () => {
    api.spend.mockResolvedValue(spend([]));
    render(<UsageHeader />);
    const five = await screen.findByRole('meter', { name: '5-hour usage' });
    expect(five.getAttribute('aria-valuenow')).toBe('0');
    expect(five.getAttribute('data-status')).toBe('none');
    expect((five.firstElementChild as HTMLElement).style.width).toBe('0%');
    expect(screen.getAllByText('no data yet')).toHaveLength(2);
  });

  it('renders nothing in apiKey mode with no readings', async () => {
    api.spend.mockResolvedValue(spend([], { auth: 'apiKey' }));
    const { container } = render(<UsageHeader />);
    await settle();
    expect(api.spend).toHaveBeenCalled();
    expect(container.innerHTML).toBe('');
  });

  it('shows a window whose reset time has passed as 0%, allowed, "reset"', async () => {
    api.spend.mockResolvedValue(spend([
      snap({ rateLimitType: 'five_hour', status: 'rejected', utilization: 0.97, resetsAt: inSecs(-60) }),
    ]));
    render(<UsageHeader />);
    const five = await screen.findByRole('meter', { name: '5-hour usage' });
    expect(five.getAttribute('aria-valuenow')).toBe('0');
    expect(five.getAttribute('data-status')).toBe('allowed');
    expect(screen.getByText('reset')).toBeTruthy();
    expect(screen.queryByText('97%')).toBeNull();
  });

  it('refetches on rate_limit and state events but not on others', async () => {
    api.spend.mockResolvedValueOnce(spend([snap({ rateLimitType: 'five_hour', utilization: 0.2, resetsAt: inSecs(3600) })]));
    render(<UsageHeader />);
    await screen.findByText('20%');
    expect(api.spend).toHaveBeenCalledTimes(1);
    api.spend.mockResolvedValue(spend([snap({ rateLimitType: 'five_hour', utilization: 0.5, resetsAt: inSecs(3600) })]));
    await fire({ kind: 'text' });
    expect(api.spend).toHaveBeenCalledTimes(1);
    await fire({ kind: 'rate_limit' });
    expect(api.spend).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('50%')).toBeTruthy();
    await fire({ kind: 'state' });
    expect(api.spend).toHaveBeenCalledTimes(3);
  });

  it('keeps the last good data when a refetch fails, and does not throw', async () => {
    api.spend.mockResolvedValueOnce(spend([snap({ rateLimitType: 'five_hour', utilization: 0.4 })]));
    render(<UsageHeader />);
    await screen.findByText('40%');
    api.spend.mockRejectedValue(new Error('down'));
    await fire({ kind: 'rate_limit' });
    await settle();
    expect(screen.getByText('40%')).toBeTruthy();
  });

  it('renders nothing when the first fetch fails', async () => {
    api.spend.mockRejectedValue(new Error('down'));
    const { container } = render(<UsageHeader />);
    await settle();
    expect(container.innerHTML).toBe('');
  });

  it('re-renders every minute so the countdown stays current, and stops the timer on unmount', async () => {
    api.spend.mockResolvedValue(spend([snap({ rateLimitType: 'five_hour', utilization: 0.2, resetsAt: inSecs(2 * 3600) })]));
    const { unmount } = render(<UsageHeader />);
    await screen.findByText('resets in 2h 0m');
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText('resets in 1h 59m')).toBeTruthy();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('usage helpers', () => {
  it('formatResetsIn uses h/m under a day and d/h beyond', () => {
    expect(formatResetsIn(NOW / 1000 + 45 * 60, NOW)).toBe('resets in 0h 45m');
    expect(formatResetsIn(NOW / 1000 + 23 * 3600 + 59 * 60, NOW)).toBe('resets in 23h 59m');
    expect(formatResetsIn(NOW / 1000 + 24 * 3600, NOW)).toBe('resets in 1d 0h');
    expect(formatResetsIn(NOW / 1000 + 3 * 86400 + 7 * 3600 + 1800, NOW)).toBe('resets in 3d 7h');
  });

  it('pickWindow finds a window by type', () => {
    const l = [snap({ rateLimitType: 'seven_day' })];
    expect(pickWindow(l, 'seven_day')).toBe(l[0]);
    expect(pickWindow(l, 'five_hour')).toBeUndefined();
  });

  it('meterView normalises a percentage-style utilization and handles missing resetsAt', () => {
    expect(meterView(snap({ utilization: 0.5 }), NOW)).toMatchObject({ percent: 50, status: 'allowed', note: undefined });
    expect(meterView(snap({ utilization: 73 }), NOW).percent).toBe(73);
    expect(meterView(undefined, NOW)).toMatchObject({ status: 'none', percent: 0, note: 'no data yet' });
  });
});
