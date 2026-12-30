import { describe, it, expect } from 'vitest';
import { mimirSummary } from '../../src/tasks/mimirSummary.ts';

describe('mimirSummary', () => {
  it('returns the explicit summary, trimmed', () => {
    expect(mimirSummary({ findings: 'Long.\n\nLonger.', summary: '  Short one.  ' })).toBe('Short one.');
  });

  it('ignores a whitespace-only summary and falls back to the findings', () => {
    expect(mimirSummary({ findings: 'Only paragraph.', summary: '  \n ' })).toBe('Only paragraph.');
  });

  it('uses the first paragraph of multi-paragraph findings', () => {
    expect(mimirSummary({ findings: '  First para\nstill first.\n \nSecond para.\n\nThird.' })).toBe('First para\nstill first.');
  });

  it('returns single-paragraph findings whole, trimmed', () => {
    expect(mimirSummary({ findings: '\n One paragraph only. \n' })).toBe('One paragraph only.');
  });
});
