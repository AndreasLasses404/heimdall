import type { RateLimitSnapshot } from '../api.ts';

const STATUS: Record<RateLimitSnapshot['status'], string> = {
  allowed: 'Within the limit',
  allowed_warning: 'Nearing the limit',
  rejected: 'Usage limit reached',
};

const WINDOW: Record<NonNullable<RateLimitSnapshot['rateLimitType']>, string> = {
  five_hour: '5-hour window',
  seven_day: '7-day window',
  seven_day_opus: '7-day Opus window',
  seven_day_sonnet: '7-day Sonnet window',
  seven_day_overage_included: '7-day window (overage included)',
  overage: 'overage',
};

/** The latest claude.ai plan usage the agents reported. utilization is a 0–1 fraction; resetsAt is epoch seconds. */
export function RateLimitPanel({ limit }: { limit: RateLimitSnapshot }) {
  const parts = [STATUS[limit.status] ?? limit.status];
  if (limit.rateLimitType) parts.push(WINDOW[limit.rateLimitType] ?? limit.rateLimitType);
  if (typeof limit.utilization === 'number') parts.push(`${Math.round(limit.utilization * 100)}% used`);
  if (typeof limit.resetsAt === 'number') parts.push(`resets at ${new Date(limit.resetsAt * 1000).toLocaleString()}`);
  return (
    <section className={`panel${limit.status === 'rejected' ? ' needs-you' : ''}`}>
      <h3>Pro usage</h3>
      <p data-testid="rate-limit">{parts.join(' · ')}</p>
    </section>
  );
}
