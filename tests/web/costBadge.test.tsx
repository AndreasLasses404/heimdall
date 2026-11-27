// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { CostBadge } from '../../web/src/components/CostBadge.tsx';

describe('CostBadge', () => {
  afterEach(cleanup);

  it('shows ≈ when the spend includes an estimate', () => {
    const { container } = render(<CostBadge spend={1.5} estimated />);
    expect(container.textContent).toBe('≈$1.50');
  });

  it('shows the plain amount otherwise', () => {
    const { container } = render(<CostBadge spend={1.5} />);
    expect(container.textContent).toBe('$1.50');
  });
  it('labels money as API-equivalent in subscription mode', () => {
    const { container } = render(<CostBadge spend={1.5} cap={5} apiEquivalent />);
    expect(container.textContent).toBe('≈$1.50 / $5.00 API-equivalent');
    expect(container.querySelector('span')?.getAttribute('title')).toMatch(/list-price estimate/);
  });
});
