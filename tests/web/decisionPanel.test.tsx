// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { AgentReport, Verdict } from '../../src/tasks/types.ts';
import { DecisionPanel } from '../../web/src/components/DecisionPanel.tsx';

describe('DecisionPanel', () => {
  afterEach(cleanup);

  it('discard asks for confirmation before calling onDecide(discard)', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} />);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard' }));
    expect(onDecide).toHaveBeenCalledWith('discard');
  });

  it('is a needs-you panel with the tag, heading and labelled notes', () => {
    const { container } = render(<DecisionPanel onDecide={vi.fn()} />);
    expect(container.querySelector('.needs-you')).toBeTruthy();
    expect(screen.getByText('needs you')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Your decision' })).toBeTruthy();
    expect(screen.getByLabelText('Notes for the next run (optional)').tagName).toBe('TEXTAREA');
  });

  it('hides the button runes from assistive tech', () => {
    render(<DecisionPanel onDecide={vi.fn()} />);
    for (const name of ['Back to Mímir', 'Send to Eitri']) {
      const btn = screen.getByRole('button', { name });
      expect(btn.querySelector('[aria-hidden=true]')).toBeTruthy();
    }
  });

  it('eitri passes notes', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} />);
    fireEvent.change(screen.getByLabelText('Notes for the next run (optional)'), { target: { value: 'use the retry helper' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to Eitri' }));
    expect(onDecide).toHaveBeenCalledWith('eitri', 'use the retry helper');
  });

  it('mimir passes notes (M1)', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} />);
    fireEvent.change(screen.getByLabelText('Notes for the next run (optional)'), { target: { value: 'split the API part out' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Mímir' }));
    expect(onDecide).toHaveBeenCalledWith('mimir', 'split the API part out');
  });

  it.each([
    ['fix_cap_reached', 'Forseti escalated: findings remain after 2 fix rounds'],
    ['re_refine', 'Forseti escalated: the task needs re-refinement'],
    ['stopped', 'You stopped this task'],
    ['error', 'The run failed'],
    ['interrupted', 'The run was interrupted (Heimdall restarted)'],
    ['tests_failed', "Eitri's tests still fail after 2 automatic retries"],
    ['eitri_blocked', "Eitri can't build the task as specified, even after 2 revisions"],
  ] as const)('heading for %s is reason-specific (M2)', (reason, heading) => {
    render(<DecisionPanel onDecide={vi.fn()} reason={reason} detail="boom" />);
    const p = screen.getByTestId('decision-reason');
    expect(p.textContent).toBe(`${heading} - boom`);
  });

  it('only escalations name Forseti (M2)', () => {
    render(<DecisionPanel onDecide={vi.fn()} reason="stopped" />);
    expect(screen.getByTestId('decision-reason').textContent).not.toContain('Forseti');
  });

  describe("with Forseti's verdict", () => {
    const verdict: Verdict = {
      verdict: 'fix', summary: 'Two things remain',
      findings: [
        { severity: 'major', file: 'a.ts', line: 3, explanation: 'null is not handled' },
        { severity: 'minor', explanation: 'naming is off' },
      ],
    };

    it('shows the summary and a ticked checkbox per finding', () => {
      render(<DecisionPanel onDecide={vi.fn()} verdict={verdict} />);
      expect(screen.getByText('Two things remain')).toBeTruthy();
      const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
      expect(boxes).toHaveLength(2);
      expect(boxes.every((b) => b.checked)).toBe(true);
      expect(screen.getByRole('checkbox', { name: /major.*a\.ts:3.*null is not handled/ })).toBeTruthy();
    });

    it('sends the notes and the remaining indexes after unticking one', () => {
      const onDecide = vi.fn();
      render(<DecisionPanel onDecide={onDecide} verdict={verdict} />);
      fireEvent.click(screen.getByRole('checkbox', { name: /naming is off/ }));
      fireEvent.change(screen.getByLabelText('Notes for the next run (optional)'), { target: { value: 'be brief' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send to Eitri' }));
      expect(onDecide).toHaveBeenCalledWith('eitri', 'be brief', [0]);
    });

    it('sends every index when none is unticked, and none when all are', () => {
      const onDecide = vi.fn();
      render(<DecisionPanel onDecide={onDecide} verdict={verdict} />);
      fireEvent.click(screen.getByRole('button', { name: 'Send to Eitri' }));
      expect(onDecide).toHaveBeenLastCalledWith('eitri', '', [0, 1]);
      for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
      fireEvent.click(screen.getByRole('button', { name: 'Send to Eitri' }));
      expect(onDecide).toHaveBeenLastCalledWith('eitri', '', []);
    });

    it('Back to Mímir does not send findings', () => {
      const onDecide = vi.fn();
      render(<DecisionPanel onDecide={onDecide} verdict={verdict} />);
      fireEvent.click(screen.getByRole('button', { name: 'Back to Mímir' }));
      expect(onDecide).toHaveBeenCalledWith('mimir', '');
    });
  });

  it('renders no checkboxes without a verdict', () => {
    render(<DecisionPanel onDecide={vi.fn()} />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('eitri is disabled when canEitri is false', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} canEitri={false} />);
    const eitri = screen.getByRole('button', { name: 'Send to Eitri' }) as HTMLButtonElement;
    expect(eitri.disabled).toBe(true);
    fireEvent.click(eitri);
    expect(onDecide).not.toHaveBeenCalled();
  });

  describe("with an agent's report", () => {
    const report: AgentReport = {
      from: 'eitri', reason: 'tests_failed', happened: 'Eitri finished building without passing tests.',
      tried: ['2 automatic retries were made'], blocking: 'Tests run: npm test (2 failed)',
      recommendation: 'eitri', recommendationReason: 'The work stays on the branch, so Eitri can try again',
    };

    it('shows the agent, what happened, what blocks it, the recommendation and its reason', () => {
      render(<DecisionPanel onDecide={vi.fn()} reason="tests_failed" detail="raw detail" report={report} />);
      const box = screen.getByTestId('decision-report');
      expect(box.textContent).toContain('Eitri reports:');
      expect(box.textContent).toContain('Eitri finished building without passing tests.');
      expect(box.textContent).toContain('Tests run: npm test (2 failed)');
      expect(box.textContent).toContain('Recommends: Send to Eitri');
      expect(box.textContent).toContain('The work stays on the branch, so Eitri can try again');
      expect(screen.getByTestId('decision-reason').textContent).not.toContain('raw detail');
    });

    it('puts the report above the buttons', () => {
      render(<DecisionPanel onDecide={vi.fn()} reason="tests_failed" report={report} />);
      const send = screen.getByRole('button', { name: 'Send to Eitri' });
      expect(screen.getByTestId('decision-report').compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it.each([
      ['eitri', 'Send to Eitri'], ['mimir', 'Back to Mímir'], ['discard', 'Discard'],
    ] as const)('marks only the %s button "Recommended"', (recommendation, name) => {
      const { container } = render(<DecisionPanel onDecide={vi.fn()} report={{ ...report, recommendation }} />);
      const tags = container.querySelectorAll('.recommended-tag');
      expect(tags).toHaveLength(1);
      expect(tags[0]!.textContent).toBe('Recommended');
      expect(screen.getByRole('button', { name }).contains(tags[0]!)).toBe(true);
      expect(screen.getByText('Recommended')).toBeTruthy();
    });

    it('preselects and triggers nothing', () => {
      const onDecide = vi.fn();
      render(<DecisionPanel onDecide={onDecide} report={report} />);
      expect(onDecide).not.toHaveBeenCalled();
      expect((screen.getByLabelText('Notes for the next run (optional)') as HTMLTextAreaElement).value).toBe('');
      fireEvent.click(screen.getByRole('button', { name: 'Back to Mímir' }));
      expect(onDecide).toHaveBeenCalledWith('mimir', '');
    });

    it('a recommended discard still asks for confirmation', () => {
      const onDecide = vi.fn();
      render(<DecisionPanel onDecide={onDecide} report={{ ...report, recommendation: 'discard' }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(onDecide).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm discard' }));
      expect(onDecide).toHaveBeenCalledWith('discard');
    });
  });

  it('without a report it shows no report box or Recommended label, and today\'s heading and detail', () => {
    const { container } = render(<DecisionPanel onDecide={vi.fn()} reason="error" detail="boom" />);
    expect(screen.queryByTestId('decision-report')).toBeNull();
    expect(container.querySelector('.recommended-tag')).toBeNull();
    expect(screen.queryByText('Recommended')).toBeNull();
    expect(screen.getByTestId('decision-reason').textContent).toBe('The run failed - boom');
  });
});
