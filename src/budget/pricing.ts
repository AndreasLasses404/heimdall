// Fallback pricing for runs that end without a result (aborted, crashed), whose
// spend the SDK never reported. USD per million tokens. Deliberately conservative:
// cache reads and writes are priced as full input tokens, and an unknown model
// is priced as the most expensive one.
export type TokenUsage = { model: string; inputTokens: number; outputTokens: number };

type Price = { inputPerMTok: number; outputPerMTok: number };

const PRICES: Record<string, Price> = {
  'claude-opus-5-5': { inputPerMTok: 4, outputPerMTok: 20 },
  'claude-sonnet-5-5': { inputPerMTok: 2, outputPerMTok: 10 },
  'claude-haiku-5-5': { inputPerMTok: 0.1, outputPerMTok: 0.5 },
};
const FALLBACK = PRICES['claude-opus-5-5']!;

/** Price for a model id; dated or suffixed ids (`claude-sonnet-5-5-20261101`, `...[1m]`) match their base. */
export function priceFor(model: string): Price {
  const base = Object.keys(PRICES).find((k) => model === k || model.startsWith(`${k}-`) || model.startsWith(`${k}[`));
  return base ? PRICES[base]! : FALLBACK;
}

export function estimateUsd(usage: readonly TokenUsage[]): number {
  let usd = 0;
  for (const u of usage) {
    const p = priceFor(u.model);
    usd += (u.inputTokens * p.inputPerMTok + u.outputTokens * p.outputPerMTok) / 1_000_000;
  }
  return usd;
}
