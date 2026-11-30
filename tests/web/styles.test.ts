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

  it('sits the usage header in the top strip of main, below the Council toggle', () => {
    expect(rule('main')).toMatch(/position:\s*relative/);
    const h = rule('.usage-header');
    expect(h).toMatch(/position:\s*absolute/);
    expect(Number(/z-index:\s*(\d+)/.exec(h ?? '')?.[1])).toBeLessThan(Number(/z-index:\s*(\d+)/.exec(rule('.council-toggle') ?? '')?.[1]));
    expect(css).toContain('.usage-meter[data-status=rejected] .usage-fill { background: var(--danger); }');
  });

  it('outlines each sidebar link as a button, spaces them, and pushes Settings to the bottom', () => {
    expect(rule('.sidebar nav a')).toMatch(/border:\s*1px solid/);
    expect(rule('.sidebar nav')).toMatch(/gap:\s*1\dpx/);
    expect(rule('.sidebar nav .nav-bottom')).toMatch(/margin-top:\s*auto/);
    expect(rule('.sidebar nav')).toMatch(/flex:\s*1/);
  });

  it('draws the drop line as an accent bar, and the hovered drop column solid', () => {
    expect(rule('.drop-indicator')).toMatch(/height:\s*3px/);
    expect(rule('.drop-indicator')).toContain('var(--accent)');
    expect(rule('.board-column.drop-over')).toMatch(/outline-style:\s*solid/);
    expect(rule('.board-column.drop-ok')).toMatch(/dashed/);
  });

  it('has no backdrop rule: the drawer is non-modal', () => {
    expect(css).not.toContain('drawer-backdrop');
  });

  it('shares the fix-round cap with the state machine', () => {
    expect(MAX_FIX_ROUNDS).toBe(2);
  });
});
