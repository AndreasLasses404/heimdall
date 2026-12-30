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
      '--agent-mimir', '--agent-eitri', '--agent-forseti', '--agent-heimdall', '--agent-owner']) expect(root).toContain(`${name}:`);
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

  it('colours verdicts success / warning / Mímir', () => {
    expect(rule('.badge.verdict-approve')).toContain('var(--success)');
    expect(rule('.badge.verdict-fix')).toContain('var(--warning)');
    expect(rule('.badge.verdict-re_refine')).toContain('var(--mimir)');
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

  it('gives Urd\'s Well the dashed gold drop columns, a glowing drop line, and a fixed dark modal backdrop', () => {
    expect(rule('.board-column.drop-ok')).toMatch(/dashed var\(--gold\)/);
    expect(rule('.drop-indicator')).toMatch(/box-shadow:[^;]*var\(--accent\)/);
    expect(rule('.modal-backdrop')).toMatch(/position:\s*fixed/);
    expect(rule('.verdandi-scroll')).toMatch(/overflow-x:\s*auto/);
    expect(rule('.verdandi-grid')).toMatch(/min-width:\s*1080px/);
  });

  it('has no backdrop rule: the drawer is non-modal', () => {
    expect(css).not.toContain('drawer-backdrop');
  });

  it('shares the fix-round cap with the state machine', () => {
    expect(MAX_FIX_ROUNDS).toBe(2);
  });
});

describe('task page styles', () => {
  it('widens only the task page, and wraps its aside under the main column below 1000px', () => {
    expect(rule('.page')).toContain('max-width: 960px');
    expect(css).toMatch(/\.page:has\(\.task-page\)\s*\{\s*max-width:\s*1280px/);
    expect(rule('.task-page')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+320px/);
    expect(css).toMatch(/@media \(max-width: 1000px\)\s*\{\s*\.task-page\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });

  it('keeps task-page and dialog buttons at least 44px tall and stops the new animations for reduced motion', () => {
    expect(rule('.task-page button, .merge-dialog button')).toMatch(/min-height:\s*44px/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.running-dot, \.needs-you/);
  });

  it('keeps the merge dialog above the page with a fixed backdrop', () => {
    expect(rule('.modal-backdrop')).toMatch(/position:\s*fixed/);
    expect(rule('.modal-backdrop')).toMatch(/inset:\s*0/);
  });
});

describe('Eitri, Forseti and Review page styles', () => {
  it('tints the run header per agent and lets the panels wrap in an auto-fit grid', () => {
    expect(rule('.forge-run-head')).toMatch(/background:\s*var\(--eitri-run-head\)/);
    expect(css).toMatch(/\.forge-run-forseti \.forge-run-head\s*\{[^}]*var\(--forseti-run-head\)/);
    expect(rule('.agent-grid')).toMatch(/repeat\(auto-fit,\s*minmax\(min\(360px,\s*100%\),\s*1fr\)\)/);
  });

  it('marks blocker and major findings with a coloured left edge', () => {
    expect(css).toMatch(/\.finding-group-blocker \.finding-card\s*\{\s*border-left-color:\s*var\(--danger\)/);
    expect(css).toMatch(/\.finding-group-major \.finding-card\s*\{\s*border-left-color:\s*var\(--warning\)/);
  });
});

describe('Settings page styles', () => {
  it('keeps Save in reach with a sticky bar', () => {
    expect(rule('.settings-save')).toMatch(/position:\s*sticky/);
    expect(rule('.settings-save')).toMatch(/bottom:\s*0/);
  });
});

describe('Mímir page styles', () => {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exact = (sel: string) => new RegExp(`(^|\\n)${esc(sel)}\\s*\\{([^}]*)\\}`).exec(css)?.[2];

  it('raises the selected source tab, and borders a missing repo in amber', () => {
    expect(exact('.source-tabs > button[aria-selected=true]')).toMatch(/background:\s*var\(--current-bg\)/);
    expect(exact('.mimir-field > select[data-missing]')).toMatch(/border-color:\s*var\(--amber-line\)/);
    expect(rule(':root')).toContain('--amber-line: #7a6230');
  });

  it('colours Start with Mímir in the Mímir teal, and lets the columns wrap', () => {
    expect(exact('button.primary.mimir-start')).toMatch(/background:\s*var\(--agent-mimir\)/);
    expect(rule('.mimir-columns')).toMatch(/flex-wrap:\s*wrap/);
  });
});

describe('Yggdrasil panel styles', () => {
  it('scrolls sideways instead of overflowing the page', () => {
    expect(rule('.ygg-panel')).toMatch(/overflow-x:\s*auto/);
    expect(rule('.ygg-folded')).toMatch(/min-width:\s*760px/);
  });

  it('stops the current node pulse for reduced motion, keeping the existing list first', () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.running-dot, \.needs-you[^{]*\.ygg-pulse\s*\{\s*animation:\s*none/);
  });

  it('keeps every colour of the panel in tokens: no hex outside :root', () => {
    const panel = css.slice(css.indexOf('/* Yggdrasil:'));
    expect(panel).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
