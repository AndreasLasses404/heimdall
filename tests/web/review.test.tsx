// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

const api = vi.hoisted(() => ({ review: vi.fn(), reviewStream: vi.fn(), stopReview: vi.fn(), spend: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({ ...(await orig<typeof import('../../web/src/ws.ts')>()), useEventStream: () => {} }));
const { Review } = await import('../../web/src/views/Review.tsx');

const SHA = 'c'.repeat(40);
const base = {
  id: 'rv1', repo: 'o/r', prNumber: 12, title: 'Add widgets', state: 'done', reviewedSha: SHA,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', spend: 0.42,
};

describe('Review page', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('shows the PR link, SHA, state, verdict, summary, findings by severity and cost', async () => {
    api.spend.mockResolvedValue({ auth: 'apiKey' });
    api.reviewStream.mockResolvedValue([]);
    api.review.mockResolvedValue({
      ...base,
      verdict: {
        verdict: 'fix', summary: 'Two things to fix',
        findings: [
          { severity: 'minor', explanation: 'naming', file: 'b.ts' },
          { severity: 'blocker', explanation: 'crashes on empty input', file: 'a.ts', line: 7, suggestion: 'guard it' },
          { severity: 'minor', explanation: 'typo' },
        ],
      },
    });
    render(<Review id="rv1" />);
    expect(await screen.findByText('Add widgets')).toBeTruthy();
    expect(api.review).toHaveBeenCalledWith('rv1');
    expect(screen.getByRole('link', { name: 'o/r#12' }).getAttribute('href')).toBe('https://github.com/o/r/pull/12');
    expect(screen.getByText(SHA)).toBeTruthy();
    expect(screen.getByText('done')).toBeTruthy();
    expect(screen.getByText('fix').className).toContain('verdict-fix');
    expect(screen.getByText('Two things to fix')).toBeTruthy();
    expect(screen.getByText('$0.42', { exact: false })).toBeTruthy();
    // Grouped: blocker first, then minor with both entries.
    const headings = Array.from(document.querySelectorAll('.finding-group-head')).map((h) => h.textContent);
    expect(headings).toEqual(['blocker 1', 'minor 2']);
    expect(screen.getByText('crashes on empty input', { exact: false })).toBeTruthy();
    expect(screen.getByText('a.ts:7')).toBeTruthy();
    expect(screen.getByText('Suggestion: guard it')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Add widgets' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Forseti' }).getAttribute('href')).toBe('#/forseti');
    expect(screen.getByRole('heading', { level: 2, name: "Forseti's judgement" })).toBeTruthy();
    expect(document.querySelectorAll('.finding-group-minor .finding-card')).toHaveLength(2);
  });

  it('shows a failed review with its error and no verdict', async () => {
    api.spend.mockResolvedValue({ auth: 'apiKey' });
    api.reviewStream.mockResolvedValue([]);
    api.review.mockResolvedValue({ ...base, state: 'failed', error: 'interrupted', reviewedSha: undefined });
    render(<Review id="rv1" />);
    expect(await screen.findByText('interrupted')).toBeTruthy();
    expect(screen.getByText('failed')).toBeTruthy();
    expect(screen.queryByText('Verdict')).toBeNull();
  });

  it('offers Stop while running', async () => {
    api.spend.mockResolvedValue({ auth: 'apiKey' });
    api.reviewStream.mockResolvedValue([]);
    api.review.mockResolvedValue({ ...base, state: 'running' });
    render(<Review id="rv1" />);
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeTruthy();
  });
});
