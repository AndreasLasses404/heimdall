import { describe, it, expect } from 'vitest';
import { pausedSentence, relativeTime } from '../../web/src/tasks.ts';

describe('relativeTime', () => {
  const now = Date.parse('2026-01-02T12:00:00Z');
  it.each([
    ['2026-01-02T11:59:50Z', 'just now'], ['2026-01-02T11:55:00Z', '5 min ago'],
    ['2026-01-02T09:00:00Z', '3 h ago'], ['2025-12-31T12:00:00Z', '2 d ago'], ['2026-01-02T12:05:00Z', 'just now'],
  ])('%s is %s', (iso, text) => { expect(relativeTime(iso, now)).toBe(text); });
});

describe('pausedSentence', () => {
  it('names the reset time when Heimdall knows it', () => {
    const at = '2026-12-07T15:00:00.000Z';
    expect(pausedSentence(at)).toContain(`resumes by itself when it resets, at ${new Date(at).toLocaleString()}.`);
  });

  it('leaves the time out when it is missing or unreadable', () => {
    for (const at of [undefined, 'soon']) expect(pausedSentence(at)).toBe('The usage window is used up. This task resumes by itself when it resets.');
  });
});
