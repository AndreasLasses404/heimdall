export function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

/** Money in subscription mode is the SDK's API list-price estimate, not a bill: mark it approximate. */
export function money(n: number, apiEquivalent?: boolean): string {
  return `${apiEquivalent ? '≈' : ''}${usd(n)}`;
}

export const API_EQUIVALENT_HINT =
  'API list-price estimate of this usage; on your Claude subscription it is not billed, and the caps act as a usage brake.';

export function CostBadge({ spend, cap, estimated, apiEquivalent }: {
  spend: number; cap?: number; estimated?: boolean; apiEquivalent?: boolean;
}) {
  const over = cap !== undefined && spend >= cap * 0.8;
  const base = estimated ? 'Spend for this task (includes an estimate for a run that ended without a cost report)' : 'Spend for this task';
  const title = apiEquivalent ? `${base}. ${API_EQUIVALENT_HINT}` : base;
  return (
    <span className={`badge cost${over ? ' warn' : ''}`} title={title}>
      {estimated || apiEquivalent ? '≈' : ''}{usd(spend)}{cap !== undefined ? ` / ${usd(cap)}` : ''}{apiEquivalent ? ' API-equivalent' : ''}
    </span>
  );
}
