import type { SagaReply } from './types.ts';

/** What to show first for a Saga reply: her summary, else the first paragraph of her findings. Pure; used by server and web. */
export function sagaSummary(reply: Pick<SagaReply, 'findings' | 'summary'>): string {
  const summary = reply.summary?.trim();
  if (summary) return summary;
  return (reply.findings ?? '').trim().split(/\n\s*\n/)[0]!.trim();
}
