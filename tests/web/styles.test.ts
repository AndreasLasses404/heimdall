import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

  it('sets the Council toggle at the right end of a sticky top bar, above the drawer', () => {
    const bar = rule('.topbar');
    expect(bar).toMatch(/position:\s*sticky/);
    expect(bar).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.council-toggle')).toMatch(/margin-left:\s*auto/);
    expect(rule('.council-toggle')).not.toMatch(/position:\s*fixed/);
    expect(Number(/z-index:\s*(\d+)/.exec(bar ?? '')?.[1])).toBeGreaterThan(Number(/z-index:\s*(\d+)/.exec(rule('.drawer') ?? '')?.[1]));
    expect(rule('.drawer')).toContain('top: var(--council-h)');
  });

  it('lays the usage header out in normal flow inside the top bar, and wraps it', () => {
    expect(rule('main')).not.toMatch(/padding:[^;]*council-h/);
    const h = rule('.usage-header');
    expect(h).not.toMatch(/position:\s*absolute/);
    expect(h).toMatch(/flex-wrap:\s*wrap/);
    expect(css).toContain('.usage-meter[data-status=rejected] .usage-fill { background: var(--danger); }');
  });

  it('is dark only, with one token block at the top', () => {
    expect(css).not.toContain('prefers-color-scheme');
    expect(css.match(/(^|\n):root\s*\{/g)).toHaveLength(1);
    expect(css.indexOf(':root')).toBeLessThan(css.indexOf('body {'));
    expect(rule(':root')).toContain('color-scheme: dark');
  });

  it('defines the stone palette tokens, with the old variable names pointing at them', () => {
    const root = rule(':root') ?? '';
    for (const hex of ['#0f1112', '#1c1f21', '#111314', '#ece6d8', '#a8a293', '#9a9486', '#33383b', '#3a3f42', '#e9bd5c', '#f0c05a',
      '#7cc0c8', '#e88b4b', '#b5a7e0', '#7fa8d6', '#92bf7a', '#e3a24b', '#a8463f', '#e0675f']) expect(root).toContain(hex);
    for (const name of ['--bg', '--panel', '--fg', '--muted', '--border', '--accent', '--accent-fg', '--danger', '--warn', '--ok', '--code-bg', '--rune',
      '--agent-saga', '--agent-thor', '--agent-forseti', '--agent-heimdall', '--agent-owner']) expect(root).toContain(`${name}:`);
  });

  it('uses the self-hosted font stacks for headings, body, code and runes', () => {
    const root = rule(':root') ?? '';
    expect(root).toMatch(/--font-heading:\s*"Cinzel"/);
    expect(root).toMatch(/--font-body:\s*"IBM Plex Sans"/);
    expect(root).toMatch(/--font-mono:\s*"IBM Plex Mono"/);
    expect(root).toMatch(/--font-runic:\s*"Noto Sans Runic",\s*"Segoe UI Historic"/);
    expect(rule('body')).toContain('var(--font-body)');
  });

  it('gives panels the stone texture and turns the animations off for reduced motion', () => {
    expect(rule('.stone')).toContain('#1c1f21');
    expect(rule('.stone')?.match(/radial-gradient/g)).toHaveLength(2);
    expect(rule('.panel')).toMatch(/border-radius:\s*8px/);
    expect(rule('.panel')).toContain('var(--stone-texture)');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.running-dot[^}]*animation:\s*none/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.needs-you[^}]*animation:\s*none/);
  });

  it('turns the Home pulses off for reduced motion and lets the page use an auto-fit grid', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.lifecycle-step\.current[^}]*animation:\s*none/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.cursor[^}]*animation:\s*none/);
    expect(rule('.home-grid')).toMatch(/repeat\(auto-fit,\s*minmax\(min\(340px,\s*100%\),\s*1fr\)\)/);
    expect(rule('.table-scroll')).toContain('overflow-x: auto');
  });

  it('colours verdicts success / warning / Saga', () => {
    expect(rule('.badge.verdict-approve')).toContain('var(--success)');
    expect(rule('.badge.verdict-fix')).toContain('var(--warning)');
    expect(rule('.badge.verdict-re_refine')).toContain('var(--saga)');
  });

  it('does not load fonts from Google, anywhere under web/', () => {
    const walk = (dir: URL): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === 'dist' ? [] : walk(new URL(`${e.name}/`, dir))) : [fileURLToPath(new URL(e.name, dir))]);
    const files = walk(new URL('../../web/', import.meta.url));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toContain('fonts.googleapis.com');
      expect(text, f).not.toContain('fonts.gstatic.com');
    }
  });

  it('outlines the current sidebar link as a raised button, spaces them, and pushes Settings to the bottom', () => {
    expect(rule('.sidebar nav a')).toMatch(/border:\s*1px solid transparent/);
    expect(rule('.sidebar nav')).toMatch(/gap:\s*4px/);
    expect(css).toMatch(/\.sidebar nav a\[aria-current=page\]\s*\{[^}]*box-shadow/);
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

  it('centres the merge dialog over a full-viewport dark backdrop, on a gold-bordered stone slab', () => {
    const backdrop = rule('.merge-backdrop') ?? '';
    expect(backdrop).toMatch(/position:\s*fixed/);
    expect(backdrop).toMatch(/inset:\s*0/);
    expect(backdrop).toContain('align-items: center');
    expect(backdrop).toContain('justify-content: center');
    expect(backdrop).toContain('var(--backdrop)');
    const dialog = rule('.merge-dialog') ?? '';
    expect(dialog).toContain('var(--stone-texture)');
    expect(dialog).toContain('var(--needs-border)');
    expect(rule('.merge-dialog-head h2')).toContain('var(--font-heading)');
    expect(rule('.merge-dialog-branches')).toContain('var(--font-mono)');
    expect(rule('.merge-dialog-warn')).toContain('var(--warn-box-border)');
    expect(rule('.merge-dialog-error')).toContain('#7a3530');
    expect(rule('.merge-dialog-actions')).toContain('justify-content: flex-end');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.merge-backdrop \{ animation: none; \} \}/);
    expect(rule('.confirm-move')).toBe(' border: 2px solid var(--accent); ');
  });

  it('styles the Council drawer as a recessed panel with tone-coloured entry cards and round rune avatars', () => {
    const drawer = rule('.drawer') ?? '';
    expect(drawer).toContain('var(--recess-bg)');
    expect(drawer).toContain('inset 4px 0 10px');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.drawer, \.drawer\.open \{ transition: none; \} \}/);
    expect(rule('.drawer-head h2')).toContain('var(--font-heading)');
    expect(rule('.drawer-close')).toMatch(/width:\s*36px/);
    expect(rule('.exchange')).toMatch(/border-left:\s*3px solid var\(--border\)/);
    expect(rule('.exchange.tone-ok')).toContain('border-left-color: var(--ok)');
    expect(rule('.exchange.tone-warn')).toContain('border-left-color: var(--warn)');
    expect(rule('.exchange.tone-bad')).toContain('border-left-color: var(--danger-text)');
    expect(rule('.exchange-avatar')).toMatch(/border-radius:\s*50%/);
    expect(rule('.exchange-head > time')).toContain('margin-left: auto');
  });

  it('shares the fix-round cap with the state machine', () => {
    expect(MAX_FIX_ROUNDS).toBe(2);
  });
});
