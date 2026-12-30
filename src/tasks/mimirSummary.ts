import type { MimirReply } from './types.ts';

/** What to show first for a Mímir reply: his summary, else the first paragraph of his findings. Pure; used by server and web. */
export function mimirSummary(reply: Pick<MimirReply, 'findings' | 'summary'>): string {
  const summary = reply.summary?.trim();
  if (summary) return summary;
  return (reply.findings ?? '').trim().split(/\n\s*\n/)[0]!.trim();
}
