import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseTodo } from '../../src/well/importTodo.ts';

const FIXTURE = readFileSync(new URL('../fixtures/todo-2026-11-28.md', import.meta.url), 'utf8');

describe('parseTodo', () => {
  it('parseTodo on the fixture yields 17 items', () => {
    const items = parseTodo(FIXTURE);
    expect(items).toHaveLength(17);
    expect(items[0]!.title).toBe("PRIORITY 1: Urd's Well (task board)");
    expect(items[0]!.notes.startsWith('From: Next up\n\nA Jira-style board in the Heimdall dashboard, not a new agent.')).toBe(true);
    expect(items[0]!.notes).toContain('\n- Naming: the tab is "Urd\'s Well"');
    expect(items[0]!.notes).toContain('\n  - **Skuld** ("what shall be"): Backlog.');

    const merge = items.find((i) => i.title === 'Merge on my say-so')!;
    expect(merge.notes.startsWith('From: Features\n\nA "Merge" button')).toBe(true);
    expect(merge.notes.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(5);

    const firstLimit = items.find((i) => i.notes.startsWith('From: Known limitations'))!;
    expect(firstLimit.title).toBe("The denylist's `dynamic-command` rule blocks a plain heredoc write such as `cat > src/x.js <<'EOF' … EOF` (seen in the smoke test)");
    expect(firstLimit.notes).toBe('From: Known limitations (accepted for v1, revisit)\n\nEitri falls back to the Write tool, so it costs a turn, not the task.');

    const dial = items.find((i) => i.title === 'Dial down automation (decide what first)')!;
    expect(dial.notes).toContain('\n\nEach could be a per-repo or global setting');
    expect(items.map((i) => i.title)).toContain('"Awaiting your merge" list');
  });

  it('parseTodo skips checked items and ignores prose outside lists', () => {
    const md = [
      '# T', '', 'Intro prose.', '', '## A', '',
      '- [x] **Done.** gone', '- [ ] **Open.** rest', '  - nested', '', 'Paragraph after.', '',
      '- [ ] Plain first sentence. And more', '- [ ] No period at all',
    ].join('\n');
    expect(parseTodo(md)).toEqual([
      { title: 'Open', notes: 'From: A\n\nrest\n- nested' },
      { title: 'Plain first sentence', notes: 'From: A\n\nAnd more' },
      { title: 'No period at all', notes: 'From: A' },
    ]);
  });

  it('cuts titles at 200 characters', () => {
    expect(parseTodo(`## S\n- [ ] ${'x'.repeat(300)}`)[0]!.title).toHaveLength(200);
  });
});
