import { describe, it, expect } from 'vitest';
import { estimateUsd, priceFor } from '../../src/budget/pricing.ts';

const M = 1_000_000;

describe('pricing', () => {
  it('estimateUsd_KnownModels_UsesTheirPrices', () => {
    expect(estimateUsd([{ model: 'claude-opus-5-5', inputTokens: M, outputTokens: M }])).toBeCloseTo(24);
    expect(estimateUsd([{ model: 'claude-sonnet-5-5', inputTokens: M, outputTokens: M }])).toBeCloseTo(12);
    expect(estimateUsd([{ model: 'claude-haiku-5-5', inputTokens: M, outputTokens: M }])).toBeCloseTo(0.6);
  });

  it('estimateUsd_SumsAcrossMessages', () => {
    expect(estimateUsd([
      { model: 'claude-opus-5-5', inputTokens: 100_000, outputTokens: 10_000 },
      { model: 'claude-haiku-5-5', inputTokens: 1_000_000, outputTokens: 0 },
    ])).toBeCloseTo(0.4 + 0.2 + 0.1);
  });

  it('priceFor_UnknownModel_FallsBackToOpus', () => {
    expect(priceFor('some-new-model')).toEqual(priceFor('claude-opus-5-5'));
  });

  it('priceFor_DatedOrSuffixedId_MatchesBase', () => {
    expect(priceFor('claude-sonnet-5-5-20261101')).toEqual(priceFor('claude-sonnet-5-5'));
    expect(priceFor('claude-haiku-5-5[1m]')).toEqual(priceFor('claude-haiku-5-5'));
  });

  it('estimateUsd_NoUsage_IsZero', () => {
    expect(estimateUsd([])).toBe(0);
  });
});
