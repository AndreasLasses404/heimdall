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

const SEVERITY: Record<RateLimitSnapshot['status'], number> = { rejected: 2, allowed_warning: 1, allowed: 0 };

/** utilization is documented as a 0–1 fraction; a value above 1 is taken as already a percentage. Clamped to 0–100. */
export function utilizationPercent(utilization: number): number {
  const pct = utilization > 1 ? utilization : utilization * 100;
  return Math.min(100, Math.max(0, Math.round(pct)));
}

/** Rejected windows first, then warnings, then the rest; within a status the most used first. */
export function mostSevereFirst(limits: RateLimitSnapshot[]): RateLimitSnapshot[] {
  const rank = (l: RateLimitSnapshot) => SEVERITY[l.status] ?? 0;
  return [...limits].sort((a, b) => rank(b) - rank(a) || (b.utilization ?? 0) - (a.utilization ?? 0));
}

function describe(limit: RateLimitSnapshot): string {
  const parts = [STATUS[limit.status] ?? limit.status];
  if (limit.rateLimitType) parts.push(WINDOW[limit.rateLimitType] ?? limit.rateLimitType);
  if (typeof limit.utilization === 'number') parts.push(`${utilizationPercent(limit.utilization)}% used`);
  if (typeof limit.resetsAt === 'number') parts.push(`resets at ${new Date(limit.resetsAt * 1000).toLocaleString()}`);
  return parts.join(' · ');
}

/** The latest claude.ai plan usage per window the agents reported, the most severe first. resetsAt is epoch seconds. */
export function RateLimitPanel({ limits }: { limits: RateLimitSnapshot[] }) {
  const sorted = mostSevereFirst(limits);
  return (
    <section className={`panel${sorted.some((l) => l.status === 'rejected') ? ' needs-you' : ''}`}>
      <h3>Pro usage</h3>
      {sorted.map((l) => <p key={l.rateLimitType ?? 'unknown'} data-testid="rate-limit">{describe(l)}</p>)}
    </section>
  );
}
