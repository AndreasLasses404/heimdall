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

  it('keeps the Council toggle fixed in the top right, above the drawer', () => {
    const t = rule('.council-toggle');
    expect(t).toMatch(/position:\s*fixed/);
    expect(t).toMatch(/top:/);
    expect(t).toMatch(/right:/);
    expect(Number(/z-index:\s*(\d+)/.exec(t ?? '')?.[1])).toBeGreaterThan(Number(/z-index:\s*(\d+)/.exec(rule('.drawer') ?? '')?.[1]));
  });

  it('has no backdrop rule: the drawer is non-modal', () => {
    expect(css).not.toContain('drawer-backdrop');
  });

  it('shares the fix-round cap with the state machine', () => {
    expect(MAX_FIX_ROUNDS).toBe(2);
  });
});
