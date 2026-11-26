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
});
