// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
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

  it('thor passes notes', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} />);
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'use the retry helper' } });
    fireEvent.click(screen.getByRole('button', { name: 'Thor' }));
    expect(onDecide).toHaveBeenCalledWith('thor', 'use the retry helper');
  });

  it('saga passes notes (M1)', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} />);
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'split the API part out' } });
    fireEvent.click(screen.getByRole('button', { name: 'Saga' }));
    expect(onDecide).toHaveBeenCalledWith('saga', 'split the API part out');
  });

  it.each([
    ['fix_cap_reached', 'Forseti escalated: findings remain after 2 fix rounds'],
    ['re_refine', 'Forseti escalated: the task needs re-refinement'],
    ['stopped', 'You stopped this task'],
    ['error', 'The run failed'],
    ['interrupted', 'The run was interrupted (Heimdall restarted)'],
  ] as const)('heading for %s is reason-specific (M2)', (reason, heading) => {
    render(<DecisionPanel onDecide={vi.fn()} reason={reason} detail="boom" />);
    const p = screen.getByTestId('decision-reason');
    expect(p.textContent).toBe(`${heading} - boom`);
  });

  it('only escalations name Forseti (M2)', () => {
    render(<DecisionPanel onDecide={vi.fn()} reason="stopped" />);
    expect(screen.getByTestId('decision-reason').textContent).not.toContain('Forseti');
  });

  it('thor is disabled when canThor is false', () => {
    const onDecide = vi.fn();
    render(<DecisionPanel onDecide={onDecide} canThor={false} />);
    const thor = screen.getByRole('button', { name: 'Thor' }) as HTMLButtonElement;
    expect(thor.disabled).toBe(true);
    fireEvent.click(thor);
    expect(onDecide).not.toHaveBeenCalled();
  });
});
