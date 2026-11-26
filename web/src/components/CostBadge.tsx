export function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function CostBadge({ spend, cap }: { spend: number; cap?: number }) {
  const over = cap !== undefined && spend >= cap * 0.8;
  return (
    <span className={`badge cost${over ? ' warn' : ''}`} title="Spend for this task">
      {usd(spend)}{cap !== undefined ? ` / ${usd(cap)}` : ''}
    </span>
  );
}
