import { describe, it, expect } from 'vitest';
import { relativeTime } from '../../web/src/tasks.ts';

describe('relativeTime', () => {
  const now = Date.parse('2026-01-02T12:00:00Z');
  it.each([
    ['2026-01-02T11:59:50Z', 'just now'], ['2026-01-02T11:55:00Z', '5 min ago'],
    ['2026-01-02T09:00:00Z', '3 h ago'], ['2025-12-31T12:00:00Z', '2 d ago'], ['2026-01-02T12:05:00Z', 'just now'],
  ])('%s is %s', (iso, text) => { expect(relativeTime(iso, now)).toBe(text); });
});
