// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { Verdict } from '../../src/tasks/types.ts';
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

  it('thor passes notes', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} />);
    fireEvent.change(screen.getByLabelText('Notes for the next run (optional)'), { target: { value: 'use the retry helper' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to Eitri' }));
    expect(onDecide).toHaveBeenCalledWith('thor', 'use the retry helper');
  });

  it('saga passes notes (M1)', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} />);
    fireEvent.change(screen.getByLabelText('Notes for the next run (optional)'), { target: { value: 'split the API part out' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Mímir' }));
    expect(onDecide).toHaveBeenCalledWith('saga', 'split the API part out');
  });

  it.each([
    ['fix_cap_reached', 'Forseti escalated: findings remain after 2 fix rounds'],
    ['re_refine', 'Forseti escalated: the task needs re-refinement'],
    ['stopped', 'You stopped this task'],
    ['error', 'The run failed'],
    ['interrupted', 'The run was interrupted (Heimdall restarted)'],
    ['tests_failed', "Eitri's tests still fail after 2 automatic retries"],
    ['thor_blocked', "Eitri can't build the task as specified, even after 2 revisions"],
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
      expect(onDecide).toHaveBeenCalledWith('thor', 'be brief', [0]);
    });

    it('sends every index when none is unticked, and none when all are', () => {
      const onDecide = vi.fn();
      render(<DecisionPanel onDecide={onDecide} verdict={verdict} />);
      fireEvent.click(screen.getByRole('button', { name: 'Send to Eitri' }));
      expect(onDecide).toHaveBeenLastCalledWith('thor', '', [0, 1]);
      for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
      fireEvent.click(screen.getByRole('button', { name: 'Send to Eitri' }));
      expect(onDecide).toHaveBeenLastCalledWith('thor', '', []);
    });

    it('Back to Mímir does not send findings', () => {
      const onDecide = vi.fn();
      render(<DecisionPanel onDecide={onDecide} verdict={verdict} />);
      fireEvent.click(screen.getByRole('button', { name: 'Back to Mímir' }));
      expect(onDecide).toHaveBeenCalledWith('saga', '');
    });
  });

  it('renders no checkboxes without a verdict', () => {
    render(<DecisionPanel onDecide={vi.fn()} />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('thor is disabled when canThor is false', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} canThor={false} />);
    const thor = screen.getByRole('button', { name: 'Send to Eitri' }) as HTMLButtonElement;
    expect(thor.disabled).toBe(true);
    fireEvent.click(thor);
    expect(onDecide).not.toHaveBeenCalled();
  });
});
