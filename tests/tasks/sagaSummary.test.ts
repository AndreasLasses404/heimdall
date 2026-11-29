import { describe, it, expect } from 'vitest';
import { sagaSummary } from '../../src/tasks/sagaSummary.ts';

describe('sagaSummary', () => {
  it('returns the explicit summary, trimmed', () => {
    expect(sagaSummary({ findings: 'Long.\n\nLonger.', summary: '  Short one.  ' })).toBe('Short one.');
  });

  it('ignores a whitespace-only summary and falls back to the findings', () => {
    expect(sagaSummary({ findings: 'Only paragraph.', summary: '  \n ' })).toBe('Only paragraph.');
  });

  it('uses the first paragraph of multi-paragraph findings', () => {
    expect(sagaSummary({ findings: '  First para\nstill first.\n \nSecond para.\n\nThird.' })).toBe('First para\nstill first.');
  });

  it('returns single-paragraph findings whole, trimmed', () => {
    expect(sagaSummary({ findings: '\n One paragraph only. \n' })).toBe('One paragraph only.');
  });
});
