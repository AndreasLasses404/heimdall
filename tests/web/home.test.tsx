// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import type { SpendSummary, TaskWithSpend } from '../../web/src/api.ts';
import type { StreamEvent } from '../../web/src/api.ts';
import { mkTask } from './helpers.ts';

const api = vi.hoisted(() => ({ taskPage: vi.fn(), spend: vi.fn(), reorder: vi.fn() }));
const stream = vi.hoisted(() => ({ handler: undefined as undefined | ((ev: unknown) => void) }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({
  ...(await orig<typeof import('../../web/src/ws.ts')>()),
  useEventStream: (h: (ev: unknown) => void) => { stream.handler = h; },
}));
const { Home } = await import('../../web/src/views/Home.tsx');
const { act } = await import('@testing-library/react');

const inSeconds = (s: number) => Math.floor(Date.now() / 1000) + s;
const spend = (over: Partial<SpendSummary> = {}): SpendSummary => ({
  todayUsd: 1.25, monthUsd: 3.5, caps: { taskUsd: 5, dailyUsd: 20 }, auth: 'subscription', rateLimits: [], ...over,
});
const tasksOf = (items: TaskWithSpend[]) => api.taskPage.mockResolvedValue({ items });
/** The h2 texts as assistive tech reads them: aria-hidden runes left out. */
const h2Names = () => screen.getAllByRole('heading', { level: 2 }).map((h) => {
  const copy = h.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden=true]').forEach((n) => n.remove());
  return copy.textContent;
});
const panel = (name: string) => screen.getByRole('heading', { level: 2, name }).closest('section')!;

describe('Home', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); stream.handler = undefined; });

  it('has an h1 next to a decorative rune tile and the tagline', async () => {
    tasksOf([]);
    api.spend.mockResolvedValue(spend());
    const { container } = render(<Home />);
    await screen.findByText('Usage');
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeTruthy();
    expect(screen.getByText('From Himinbjörg the watcher sees every realm. Nothing is merged until you say so.')).toBeTruthy();
    const tile = container.querySelector('.home-tile')!;
    expect(tile.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the panels in order, each with a plain h2', async () => {
    tasksOf([]);
    api.spend.mockResolvedValue(spend({ rateLimits: [{ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.1, observedAt: 'x' }] }));
    render(<Home />);
    await screen.findByText('Pro usage');
    expect(h2Names()).toEqual(['Needs you', 'Running', 'Usage', 'Pro usage', "Thor's queue", 'All tasks']);
  });

  it('omits Pro usage without rate limits and calls the usage panel Spend in API-key mode', async () => {
    tasksOf([]);
    api.spend.mockResolvedValue(spend({ auth: 'apiKey' }));
    render(<Home />);
    await screen.findByRole('heading', { level: 2, name: 'Spend' });
    expect(h2Names()).toEqual(['Needs you', 'Running', 'Spend', "Thor's queue", 'All tasks']);
  });

  it('labels usage as ≈ API-equivalent and not billed in subscription mode', async () => {
    tasksOf([]);
    api.spend.mockResolvedValue(spend({ todayUsd: 5, monthUsd: 86.1 }));
    render(<Home />);
    const usage = within((await screen.findByRole('heading', { level: 2, name: 'Usage' })).closest('section')!);
    expect(screen.queryByRole('heading', { name: 'Spend' })).toBeNull();
    expect(usage.getByText('≈ API-equivalent, not billed · a brake, not a bill')).toBeTruthy();
    expect(usage.getByText('Today')).toBeTruthy();
    expect(usage.getByText('≈$5.00')).toBeTruthy();
    expect(usage.getByText('/ ≈$20.00 cap')).toBeTruthy();
    expect(usage.getByText('Month to date')).toBeTruthy();
    expect(usage.getByText('≈$86.10')).toBeTruthy();
    const meter = usage.getByRole('meter', { name: 'Today vs daily cap' });
    expect(meter.getAttribute('aria-valuenow')).toBe('25');
  });

  it('shows plain spend in API-key mode', async () => {
    tasksOf([]);
    api.spend.mockResolvedValue(spend({ auth: 'apiKey' }));
    const { container } = render(<Home />);
    const spendPanel = within((await screen.findByRole('heading', { level: 2, name: 'Spend' })).closest('section')!);
    expect(spendPanel.getByText('$1.25')).toBeTruthy();
    expect(spendPanel.getByText('/ $20.00 cap')).toBeTruthy();
    expect(spendPanel.getByText('Month to date')).toBeTruthy();
    expect(spendPanel.getByText('$3.50')).toBeTruthy();
    expect(spendPanel.getByRole('meter', { name: 'Today vs daily cap' })).toBeTruthy();
    expect(screen.queryByText(/API-equivalent/)).toBeNull();
    expect(screen.queryByText(/Billed to/)).toBeNull();
    expect(container.textContent).not.toContain('≈');
  });

  it('clamps the daily meter to 0–100', async () => {
    tasksOf([]);
    api.spend.mockResolvedValue(spend({ todayUsd: 50 }));
    render(<Home />);
    expect((await screen.findByRole('meter', { name: 'Today vs daily cap' })).getAttribute('aria-valuenow')).toBe('100');
  });

  it('lists every Pro usage window, the most severe first, with chip, percentage, meter and resets in', async () => {
    tasksOf([]);
    api.spend.mockResolvedValue(spend({
      rateLimits: [
        { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.2, observedAt: 'y' },
        { status: 'allowed_warning', rateLimitType: 'seven_day_opus', utilization: 0.9, resetsAt: inSeconds(3 * 86400 + 4 * 3600 + 30), observedAt: 'z' },
        { status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: inSeconds(2 * 3600 + 14 * 60 + 30), observedAt: 'x' },
      ],
    }));
    render(<Home />);
    const rows = await screen.findAllByTestId('rate-limit');
    expect(rows.map((r) => within(r).getByText(/^(5h|Week.*)$/).textContent)).toEqual(['5h', 'Week (Opus)', 'Week']);
    expect(rows.map((r) => r.querySelector('.usage-chip')!.textContent)).toEqual(['rejected', 'warning', 'allowed']);
    expect(rows.map((r) => within(r).getByRole('meter').getAttribute('aria-valuenow'))).toEqual(['100', '90', '20']);
    expect(within(rows[0]!).getByText('100%')).toBeTruthy();
    expect(within(rows[0]!).getByText('resets in 2h 14m')).toBeTruthy();
    expect(within(rows[1]!).getByText('resets in 3d 4h')).toBeTruthy();
    expect(within(rows[2]!).queryByText(/resets in/)).toBeNull();
    expect(rows[0]!.querySelector('.usage-chip')!.className).toContain('usage-chip--rejected');
    expect(rows[1]!.querySelector('.usage-chip')!.className).toContain('usage-chip--allowed_warning');
  });

  it('uses the needs-you emphasis for Pro usage only when a window is rejected', async () => {
    tasksOf([]);
    api.spend.mockResolvedValue(spend({ rateLimits: [{ status: 'rejected', rateLimitType: 'seven_day', observedAt: 'x' }] }));
    render(<Home />);
    await screen.findByText('Pro usage');
    expect(panel('Pro usage').classList.contains('needs-you')).toBe(true);
    cleanup();
    api.spend.mockResolvedValue(spend({ rateLimits: [{ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.8, observedAt: 'x' }] }));
    render(<Home />);
    await screen.findByText('Pro usage');
    expect(panel('Pro usage').classList.contains('needs-you')).toBe(false);
  });

  it('reads utilization above 1 as already a percentage, clamps it to 0–100, and names each window', async () => {
    tasksOf([]);
    api.spend.mockResolvedValue(spend({
      rateLimits: [
        { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 82, observedAt: 'a' },
        { status: 'rejected', rateLimitType: 'seven_day', utilization: 140, observedAt: 'b' },
        { status: 'allowed', rateLimitType: 'overage', utilization: -0.5, observedAt: 'c' },
        { status: 'allowed', rateLimitType: 'seven_day_sonnet', utilization: 0.1, observedAt: 'd' },
        { status: 'allowed', rateLimitType: 'seven_day_overage_included', utilization: 0.05, observedAt: 'e' },
      ],
    }));
    render(<Home />);
    const rows = await screen.findAllByTestId('rate-limit');
    const byLabel = Object.fromEntries(rows.map((r) => [r.querySelector('.limit-label')!.textContent, r]));
    expect(within(byLabel.Week!).getByRole('meter').getAttribute('aria-valuenow')).toBe('100');
    expect(within(byLabel['5h']!).getByRole('meter').getAttribute('aria-valuenow')).toBe('82');
    expect(within(byLabel.Overage!).getByRole('meter').getAttribute('aria-valuenow')).toBe('0');
    expect(within(byLabel.Overage!).getByText('0%')).toBeTruthy();
    expect(byLabel['Week (Sonnet)']).toBeTruthy();
    expect(byLabel['Week (overage incl.)']).toBeTruthy();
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
    expect(within(panel('Running')).getByText('o/build#1')).toBeTruthy();
    expect(within(panel('Needs you')).getByText('o/decide#2')).toBeTruthy();
    expect(within(panel("Thor's queue")).getByText('o/queue#3')).toBeTruthy();
  });

  describe('Needs you', () => {
    it('says all clear, without the glow, when nothing needs the owner', async () => {
      tasksOf([mkTask('a', { state: 'building' })]);
      api.spend.mockResolvedValue(spend());
      render(<Home />);
      await screen.findByText('All clear.');
      expect(panel('Needs you').classList.contains('needs-you')).toBe(false);
      expect(screen.getByTestId('needs-count').textContent).toBe('0');
    });

    it('lists each task as a link with repo, state, a needs you badge and the reason, and glows', async () => {
      const reply = (questions: string[], refinedTask?: object) => ({ role: 'saga' as const, ts: 't', reply: { findings: '', questions, ...(refinedTask ? { refinedTask } : {}) } });
      tasksOf([
        mkTask('r', { state: 'refinement_review', repo: 'o/refine', issueNumber: 1, conversation: [reply(['one?', 'two?']) as never] }),
        mkTask('d', { state: 'awaiting_decision', repo: 'o/decide', issueNumber: 2, decisionReason: 'fix_cap_reached' }),
        mkTask('p', { state: 'paused_budget', repo: 'o/pause', issueNumber: 3, spend: 5 }),
        mkTask('x', { state: 'building', repo: 'o/other', issueNumber: 4 }),
      ]);
      api.spend.mockResolvedValue(spend());
      render(<Home />);
      await screen.findByText('Saga has 2 open questions');
      const needs = within(panel('Needs you'));
      expect(panel('Needs you').classList.contains('needs-you')).toBe(true);
      expect(screen.getByTestId('needs-count').textContent).toBe('3');
      expect(needs.getByText('Forseti escalated: findings remain after 2 fix rounds')).toBeTruthy();
      expect(needs.getByText('Hit the $5.00 task budget')).toBeTruthy();
      expect(needs.getAllByText('needs you')).toHaveLength(3);
      for (const [label, id, repo, state] of [['o/refine#1', 'r', 'o/refine', 'refinement_review'], ['o/decide#2', 'd', 'o/decide', 'awaiting_decision'], ['o/pause#3', 'p', 'o/pause', 'paused_budget']] as const) {
        const link = needs.getByText(label).closest('a')!;
        expect(link.getAttribute('href')).toBe(`#/task/${id}`);
        expect(within(link).getByText(repo)).toBeTruthy();
        expect(within(link).getByText(state)).toBeTruthy();
      }
      expect(needs.queryByText('o/other#4')).toBeNull();
    });

    it('words the paused_budget reason by the cap that was hit, and falls back before spend loads', async () => {
      tasksOf([mkTask('p', { state: 'paused_budget', repo: 'o/pause', issueNumber: 3, spend: 1 })]);
      api.spend.mockResolvedValue(spend({ caps: { taskUsd: 5, dailyUsd: 7.5 } }));
      render(<Home />);
      expect(await screen.findByText('Hit the $7.50 daily cap')).toBeTruthy();
      cleanup();
      let release!: (s: SpendSummary) => void;
      api.spend.mockReturnValue(new Promise<SpendSummary>((r) => { release = r; }));
      render(<Home />);
      expect(await screen.findByText('Paused: budget reached')).toBeTruthy();
      release(spend());
    });
  });

  describe('Running', () => {
    const running = [
      mkTask('s', { state: 'refining', repo: 'o/saga', issueNumber: 1, spend: 0.31 }),
      mkTask('t', { state: 'building', repo: 'o/thor', issueNumber: 2, spend: 1.84 }),
      mkTask('f', { state: 'reviewing', repo: 'o/forseti', issueNumber: 3, spend: 2.4 }),
    ];

    it('shows Nothing running. when idle', async () => {
      tasksOf([]);
      api.spend.mockResolvedValue(spend());
      render(<Home />);
      expect(await screen.findByText('Nothing running.')).toBeTruthy();
    });

    it('shows a link, state badge, cost, lifecycle track and the agent-prefixed last line for each running task', async () => {
      tasksOf(running);
      api.spend.mockResolvedValue(spend());
      render(<Home />);
      await screen.findAllByText('≈$1.84');
      const run = within(panel('Running'));
      const item = (label: string) => run.getByText(label).closest('a')!;
      expect(item('o/thor#2').getAttribute('href')).toBe('#/task/t');
      expect(within(item('o/thor#2')).getByText('building')).toBeTruthy();
      expect(within(item('o/saga#1')).getByText('≈$0.31')).toBeTruthy();
      for (const [label, state, done, current] of [['o/saga#1', 'refining', 0, 0], ['o/thor#2', 'building', 3, 3], ['o/forseti#3', 'reviewing', 4, 4]] as const) {
        const track = within(item(label)).getByRole('img', { name: `Lifecycle position: ${state}` });
        const steps = [...track.children];
        expect(steps).toHaveLength(7);
        expect(steps.filter((s) => s.classList.contains('done'))).toHaveLength(done);
        expect(steps[current]!.classList.contains('current')).toBe(true);
        expect(steps.slice(current + 1).every((s) => s.classList.contains('todo'))).toBe(true);
      }
      expect(item('o/saga#1').textContent).toContain('Saga ›');
      expect(item('o/thor#2').textContent).toContain('Thor ›');
      expect(item('o/forseti#3').textContent).toContain('Forseti ›');
      expect(item('o/thor#2').querySelector('.cursor')!.getAttribute('aria-hidden')).toBe('true');
    });

    it('shows the latest line of text from the event stream', async () => {
      tasksOf(running);
      api.spend.mockResolvedValue(spend());
      render(<Home />);
      await screen.findAllByText('o/thor#2');
      act(() => stream.handler!({ taskId: 't', kind: 'text_delta', payload: { text: 'first\nBash(npm test) 14 passed' } } as unknown as StreamEvent));
      const line = within(panel('Running').querySelector<HTMLElement>('a[href="#/task/t"]')!).getByText(/Bash\(npm test\) 14 passed/);
      expect(line.closest('.last-line')!.textContent).toContain('Thor ›');
    });

    it('omits ≈ in API-key mode', async () => {
      tasksOf(running);
      api.spend.mockResolvedValue(spend({ auth: 'apiKey' }));
      render(<Home />);
      expect((await screen.findAllByText('$1.84')).length).toBeGreaterThan(0);
      expect(screen.queryByText(/≈/)).toBeNull();
    });
  });

  describe('All tasks', () => {
    it('says so when there are no tasks', async () => {
      tasksOf([]);
      api.spend.mockResolvedValue(spend());
      render(<Home />);
      expect(await screen.findByText('No tasks yet.')).toBeTruthy();
      expect(screen.queryByRole('table')).toBeNull();
    });

    it('is a table with a link, repo, state badge and right-aligned cost per task; needs-you states get the gold fill', async () => {
      tasksOf([
        mkTask('a', { state: 'merged', repo: 'o/one', issueNumber: 1, spend: 1.18 }),
        mkTask('b', { state: 'refinement_review', repo: 'o/two', issueNumber: 2, spend: 0.5 }),
        mkTask('c', { state: 'awaiting_decision', repo: 'o/three', issueNumber: 3 }),
        mkTask('d', { state: 'paused_budget', repo: 'o/four', issueNumber: 4 }),
      ]);
      api.spend.mockResolvedValue(spend());
      render(<Home />);
      await screen.findAllByText('o/two#2');
      const table = within(screen.getByRole('table'));
      expect(table.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Task', 'Repo', 'State', 'Cost']);
      const row = (label: string) => table.getByText(label).closest('tr')!;
      expect(table.getByRole('link', { name: 'o/one#1' }).getAttribute('href')).toBe('#/task/a');
      const cells = [...row('o/one#1').querySelectorAll('td')];
      expect(cells.map((c) => c.textContent)).toEqual(['o/one#1', 'o/one', 'merged', '≈$1.18']);
      expect(cells[3]!.classList.contains('num')).toBe(true);
      expect(within(row('o/one#1')).getByText('merged').classList.contains('needs-fill')).toBe(false);
      expect(within(row('o/two#2')).getByText('refinement_review').classList.contains('needs-fill')).toBe(true);
      expect(within(row('o/three#3')).getByText('awaiting_decision').classList.contains('needs-fill')).toBe(true);
      expect(within(row('o/four#4')).getByText('paused_budget').classList.contains('needs-fill')).toBe(true);
    });
  });

  it('keeps the error paragraph at the top', async () => {
    api.taskPage.mockRejectedValue(new Error('boom'));
    api.spend.mockResolvedValue(spend());
    const { container } = render(<Home />);
    expect((await screen.findByText('boom')).tagName).toBe('P');
    expect(container.querySelector('.home')!.firstElementChild!.textContent).toBe('boom');
  });
});
