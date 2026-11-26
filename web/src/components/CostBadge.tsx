export function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function CostBadge({ spend, cap, estimated }: { spend: number; cap?: number; estimated?: boolean }) {
  const over = cap !== undefined && spend >= cap * 0.8;
  const title = estimated ? 'Spend for this task (includes an estimate for a run that ended without a cost report)' : 'Spend for this task';
  return (
    <span className={`badge cost${over ? ' warn' : ''}`} title={title}>
      {estimated ? '≈' : ''}{usd(spend)}{cap !== undefined ? ` / ${usd(cap)}` : ''}
    </span>
  );
}
