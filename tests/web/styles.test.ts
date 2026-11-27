import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { MAX_FIX_ROUNDS } from '../../src/tasks/types.ts';

const css = readFileSync(new URL('../../web/src/styles.css', import.meta.url), 'utf8');
const rule = (sel: string) => new RegExp(`(^|\\n)${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[2];

describe('styles', () => {
  it('defines a distinct look for each finding severity, and for screen-reader-only text', () => {
    const [b, m, n] = [rule('.sev-blocker'), rule('.sev-major'), rule('.sev-minor')];
    expect(b).toContain('var(--danger)');
    expect(m).toContain('var(--warn)');
    expect(n).toContain('var(--muted)');
    expect(rule('.sr-only')).toContain('clip');
  });

  it('has no backdrop rule: the drawer is non-modal', () => {
    expect(css).not.toContain('drawer-backdrop');
  });

  it('shares the fix-round cap with the state machine', () => {
    expect(MAX_FIX_ROUNDS).toBe(2);
  });
});
