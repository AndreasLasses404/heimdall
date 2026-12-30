// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, within, fireEvent, waitFor } from '@testing-library/react';
import { mkTask } from './helpers.ts';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';

const api = vi.hoisted(() => ({
  taskPage: vi.fn(), stream: vi.fn(), repos: vi.fn(), pulls: vi.fn(), reviews: vi.fn(), review: vi.fn(), reviewStream: vi.fn(),
  startReview: vi.fn(), stopReview: vi.fn(), spend: vi.fn(),
}));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({ ...(await orig<typeof import('../../web/src/ws.ts')>()), useEventStream: () => {} }));
const { Forseti } = await import('../../web/src/views/Forseti.tsx');

const ev = (agent: StreamEvent['agent'], text: string): StreamEvent =>
  ({ taskId: 'r1', runId: `r-${agent}`, agent, seq: 1, ts: 'x', kind: 'text', payload: { text } });

describe('Forseti page', () => {
  beforeEach(() => {
    api.repos.mockResolvedValue(['o/r']);
    api.pulls.mockResolvedValue([]);
    api.reviews.mockResolvedValue([]);
    api.reviewStream.mockResolvedValue([]);
    api.spend.mockResolvedValue({ todayUsd: 0, monthUsd: 0, auth: 'apiKey', rateLimits: [] });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('shows plain empty states', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    render(<Forseti />);
    expect(await screen.findByText('Nothing is in review.')).toBeTruthy();
    expect(screen.getByText('Forseti has not given a verdict yet.')).toBeTruthy();
  });

  it('shows the reviewing task with only Forseti output', async () => {
    api.taskPage.mockResolvedValue({ items: [mkTask('r1', { state: 'reviewing', issueNumber: 4 })] });
    api.stream.mockResolvedValue([ev('eitri', 'building'), ev('forseti', 'reading the diff')]);
    render(<Forseti />);
    expect(await screen.findByText('reading the diff')).toBeTruthy();
    expect(screen.queryByText('building')).toBeNull();
  });

  it('labels run costs as API-equivalent in subscription mode, in LiveRun and in a running PR review', async () => {
    api.spend.mockResolvedValue({ todayUsd: 0, monthUsd: 0, auth: 'subscription', rateLimits: [] });
    const result = (taskId: string, agent: StreamEvent['agent']): StreamEvent =>
      ({ taskId, runId: `run-${taskId}`, agent, seq: 1, ts: 'x', kind: 'result', payload: { total_cost_usd: 0.42, num_turns: 3 } });
    api.taskPage.mockResolvedValue({ items: [mkTask('r1', { state: 'reviewing', issueNumber: 4 })] });
    api.stream.mockResolvedValue([result('r1', 'forseti')]);
    api.pulls.mockResolvedValue([{
      number: 7, title: 'T', author: 'u', url: 'https://github.com/o/r/pull/7', headRef: 'b', headSha: 'a'.repeat(40), base: 'main', draft: false, isFork: false,
      review: { id: 'rv7', state: 'running' },
    }]);
    api.review.mockResolvedValue({ id: 'rv7', state: 'running' });
    api.reviewStream.mockResolvedValue([result('rv7', 'forseti')]);
    render(<Forseti />);
    await waitFor(() => expect(screen.getAllByText('done - 3 turns, ≈$0.42 API-equivalent')).toHaveLength(2));
  });

  it('keeps plain costs when spend cannot be fetched', async () => {
    api.spend.mockRejectedValue(new Error('down'));
    api.taskPage.mockResolvedValue({ items: [mkTask('r1', { state: 'reviewing', issueNumber: 4 })] });
    api.stream.mockResolvedValue([{ taskId: 'r1', runId: 'x', agent: 'forseti', seq: 1, ts: 'x', kind: 'result', payload: { total_cost_usd: 0.42, num_turns: 3 } }]);
    render(<Forseti />);
    expect(await screen.findByText('done - 3 turns, $0.42')).toBeTruthy();
  });

  it('lists verdicts newest first with severity counts, fix round and PR link', async () => {
    api.taskPage.mockResolvedValue({ items: [
      mkTask('old', { issueNumber: 1, updatedAt: '2026-01-01T00:00:00Z', lastVerdict: { verdict: 'approve', summary: 'Looks good', findings: [] } }),
      mkTask('new', {
        issueNumber: 2, updatedAt: '2026-02-01T00:00:00Z', fixRound: 1, prNumber: 8,
        lastVerdict: {
          verdict: 'fix', summary: 'Needs work',
          findings: [{ severity: 'major', explanation: 'a' }, { severity: 'major', explanation: 'b' }, { severity: 'minor', explanation: 'c' }],
        },
      }),
    ] });
    render(<Forseti />);
    const sec = (await screen.findByRole('heading', { name: 'Recent verdicts' })).closest('section')!;
    await within(sec).findByText('Needs work');
    const items = sec.querySelectorAll('.verdict-card');
    expect(items[0]!.textContent).toContain('o/r#2');
    expect(items[1]!.textContent).toContain('o/r#1');
    expect(within(sec).getByText('2 major')).toBeTruthy();
    expect(within(sec).getByText('1 minor')).toBeTruthy();
    expect(within(sec).getByText('No findings')).toBeTruthy();
    expect(within(sec).getByText('fix round 1/2')).toBeTruthy();
    expect(within(sec).getByRole('link', { name: 'PR #8' }).getAttribute('href')).toBe('https://github.com/o/r/pull/8');
  });

  describe('CI status', () => {
    const approve = { verdict: 'approve' as const, summary: 'Looks good', findings: [] };
    const sha = 'a'.repeat(40);
    const ci = (state: 'none' | 'pending' | 'passing' | 'failing' | 'unavailable', extra: Record<string, unknown> = {}) =>
      ({ sha, state, checks: [], checkedAt: '2026-01-01T00:00:00Z', ...extra });
    const verdictCard = async (id: string) => {
      const sec = (await screen.findByRole('heading', { name: 'Recent verdicts' })).closest('section')!;
      await within(sec).findAllByText('Looks good');
      return [...sec.querySelectorAll('.verdict-card')].find((c) => c.textContent?.includes(id))! as HTMLElement;
    };

    it('shows a failing CI on the verdict card with the names of the failing checks', async () => {
      api.taskPage.mockResolvedValue({ items: [mkTask('f', {
        issueNumber: 1, lastVerdict: approve,
        ci: ci('failing', { checks: [
          { name: 'build', conclusion: 'failure' }, { name: 'lint', conclusion: 'success' }, { name: 'ci/legacy', conclusion: 'error' }, { name: 'deploy', conclusion: 'timed_out' },
        ] }),
      })] });
      render(<Forseti />);
      const card = await verdictCard('o/r#1');
      expect(within(card).getByText('CI failing')).toBeTruthy();
      expect(within(card).getByText('build, ci/legacy, deploy')).toBeTruthy();
      expect(within(card).queryByText(/lint/)).toBeNull();
    });

    it('shows no CI, passing and pending, and a hint when the wait timed out', async () => {
      api.taskPage.mockResolvedValue({ items: [
        mkTask('n', { issueNumber: 1, updatedAt: '2026-01-05T00:00:00Z', lastVerdict: approve, ci: ci('none') }),
        mkTask('p', { issueNumber: 2, updatedAt: '2026-01-04T00:00:00Z', lastVerdict: approve, ci: ci('passing', { checks: [{ name: 'build', conclusion: 'success' }] }) }),
        mkTask('w', { issueNumber: 3, updatedAt: '2026-01-03T00:00:00Z', lastVerdict: approve, ci: ci('pending', { timedOut: true, checks: [{ name: 'build', conclusion: null }] }) }),
        mkTask('old', { issueNumber: 4, updatedAt: '2026-01-02T00:00:00Z', lastVerdict: approve }),
      ] });
      render(<Forseti />);
      expect(within(await verdictCard('o/r#1')).getByText('No CI')).toBeTruthy();
      const passing = await verdictCard('o/r#2');
      expect(within(passing).getByText('CI passing')).toBeTruthy();
      expect(within(passing).queryByText(/failing/)).toBeNull();
      const waited = await verdictCard('o/r#3');
      expect(within(waited).getByText('CI pending')).toBeTruthy();
      expect(within(waited).getByText(/stopped waiting for the checks to finish/)).toBeTruthy();
      expect(within(await verdictCard('o/r#4')).getByText('CI not read yet')).toBeTruthy();
    });

    it('says when the CI could not be read, with the reason', async () => {
      api.taskPage.mockResolvedValue({ items: [mkTask('u', { issueNumber: 1, lastVerdict: approve, ci: ci('unavailable', { error: 'Resource not accessible [403]' }) })] });
      render(<Forseti />);
      const card = await verdictCard('o/r#1');
      expect(within(card).getByText('CI unavailable')).toBeTruthy();
      expect(within(card).getByText('CI could not be read: Resource not accessible [403]')).toBeTruthy();
    });

    it('shows the CI of every task in review', async () => {
      api.taskPage.mockResolvedValue({ items: [
        mkTask('r1', { state: 'reviewing', issueNumber: 4, ci: ci('failing', { checks: [{ name: 'tests', conclusion: 'failure' }] }) }),
        mkTask('r2', { state: 'reviewing', issueNumber: 5, ci: ci('pending', { checks: [{ name: 'tests', conclusion: null }] }) }),
        mkTask('r3', { state: 'reviewing', issueNumber: 6 }),
      ] });
      api.stream.mockResolvedValue([]);
      render(<Forseti />);
      const sec = (await screen.findByRole('heading', { name: 'In review' })).closest('section')!;
      await within(sec).findByText('CI failing');
      expect(within(sec).getByText('tests')).toBeTruthy();
      expect(within(sec).getByText('CI pending')).toBeTruthy();
      expect(within(sec).getByText('CI not read yet')).toBeTruthy();
    });
  });

  describe('Pull requests section', () => {
    const SHA = 'a'.repeat(40);
    const pr = (number: number, extra: Record<string, unknown> = {}) => ({
      number, title: `Title ${number}`, author: `user${number}`, url: `https://github.com/o/r/pull/${number}`,
      headRef: `b${number}`, headSha: SHA, base: 'main', draft: false, isFork: false, ...extra,
    });

    it('lists open PRs with badges; Review is shown, and hidden for Heimdall task PRs which link to the task', async () => {
      api.taskPage.mockResolvedValue({ items: [] });
      api.pulls.mockResolvedValue([
        pr(1, { draft: true, isFork: true }),
        pr(2, { taskId: 't-9' }),
        pr(3, { review: { id: 'rv1', state: 'done', verdict: { verdict: 'fix', summary: 's', findings: [] }, reviewedSha: SHA } }),
        pr(4, { review: { id: 'rv2', state: 'done', verdict: { verdict: 'approve', summary: 's', findings: [] }, reviewedSha: 'b'.repeat(40) } }),
      ]);
      render(<Forseti />);
      const sec = (await screen.findByRole('heading', { name: 'Pull requests' })).closest('section')!;
      await within(sec).findByText(/Title 1/);
      expect(api.pulls).toHaveBeenCalledWith('o/r');
      const items = Array.from(sec.querySelectorAll('.pr-row')) as HTMLElement[];
      expect(items).toHaveLength(4);
      expect(within(items[0]!).getByText('draft')).toBeTruthy();
      expect(within(items[0]!).getByText('fork')).toBeTruthy();
      expect(within(items[0]!).getByText('user1', { exact: false })).toBeTruthy();
      expect(within(items[0]!).getByRole('button', { name: 'Review' })).toBeTruthy();
      expect(within(items[1]!).queryByRole('button', { name: 'Review' })).toBeNull();
      expect(within(items[1]!).getByRole('link', { name: 'Heimdall task' }).getAttribute('href')).toBe('#/task/t-9');
      expect(within(items[2]!).getByText('fix').className).toContain('verdict-fix');
      expect(within(items[2]!).queryByText('head moved')).toBeNull();
      expect(within(items[3]!).getByText('approve')).toBeTruthy();
      expect(within(items[3]!).getByText('head moved')).toBeTruthy();
      expect(within(items[3]!).getByRole('button', { name: 'Review' })).toBeTruthy();
    });

    it('starts a review and shows its live output', async () => {
      api.taskPage.mockResolvedValue({ items: [] });
      api.pulls.mockResolvedValue([pr(5)]);
      api.startReview.mockResolvedValue({ id: 'rv9', repo: 'o/r', prNumber: 5, state: 'running' });
      api.review.mockResolvedValue({ id: 'rv9', state: 'running' });
      api.reviewStream.mockResolvedValue([{ taskId: 'rv9', runId: 'x', agent: 'forseti', seq: 1, ts: 'x', kind: 'text', payload: { text: 'reading the PR' } }]);
      render(<Forseti />);
      fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
      expect(await screen.findByText('reading the PR')).toBeTruthy();
      expect(api.startReview).toHaveBeenCalledWith('o/r', 5);
      await waitFor(() => expect((screen.getByRole('button', { name: 'Review' }) as HTMLButtonElement).disabled).toBe(true));
    });

    it('shows a refusal from the server', async () => {
      api.taskPage.mockResolvedValue({ items: [] });
      api.pulls.mockResolvedValue([pr(6)]);
      api.startReview.mockRejectedValue(new Error('Another PR review is already running'));
      render(<Forseti />);
      fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
      expect(await screen.findByText('Another PR review is already running')).toBeTruthy();
    });
  });

  it('links recent PR reviews to their detail page', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    api.reviews.mockResolvedValue([{
      id: 'rv1', repo: 'o/r', prNumber: 3, title: 'Fix it', state: 'done',
      verdict: { verdict: 'approve', summary: 'All good', findings: [] }, createdAt: 'x', updatedAt: 'x', spend: 0.1,
    }]);
    render(<Forseti />);
    const link = await screen.findByRole('link', { name: /o\/r#3 Fix it/ });
    expect(link.getAttribute('href')).toBe('#/review/rv1');
  });

  it('has an h1 beside a decorative Forseti rune tile, and a labelled repo picker', async () => {
    api.taskPage.mockResolvedValue({ items: [] });
    const { container } = render(<Forseti />);
    await screen.findByText('Nothing is in review.');
    expect(screen.getByRole('heading', { level: 1, name: 'Forseti' })).toBeTruthy();
    expect(container.querySelector('.page-tile')!.getAttribute('aria-hidden')).toBe('true');
    expect((await screen.findByLabelText('Repo') as HTMLSelectElement).value).toBe('o/r');
  });
});

