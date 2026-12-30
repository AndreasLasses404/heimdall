import type { RateLimitSnapshot } from '../api.ts';
import { formatResetsIn, useNow } from './UsageHeader.tsx';
import { Meter, NeedsYouPanel, PanelHeading, StonePanel } from './ui.tsx';

const CHIP: Record<RateLimitSnapshot['status'], string> = { allowed: 'allowed', allowed_warning: 'warning', rejected: 'rejected' };

const WINDOW_LABEL: Record<NonNullable<RateLimitSnapshot['rateLimitType']>, string> = {
  five_hour: '5h',
  seven_day: 'Week',
  seven_day_opus: 'Week (Opus)',
  seven_day_sonnet: 'Week (Sonnet)',
  seven_day_overage_included: 'Week (overage incl.)',
  overage: 'Overage',
};

/** A short label for a rate-limit window; the raw type when it is not a known one. */
export function windowLabel(type: RateLimitSnapshot['rateLimitType']): string {
  if (!type) return 'Unknown';
  return Object.hasOwn(WINDOW_LABEL, type) ? WINDOW_LABEL[type] : type;
}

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

/** The latest claude.ai plan usage per window the agents reported, the most severe first. resetsAt is epoch seconds. */
export function RateLimitPanel({ limits }: { limits: RateLimitSnapshot[] }) {
  const now = useNow();
  const sorted = mostSevereFirst(limits);
  const rejected = sorted.some((l) => l.status === 'rejected');
  const Wrapper = rejected ? NeedsYouPanel : StonePanel;
  return (
    <Wrapper>
      <PanelHeading rune="ᛃ" runeClassName="tone-mimir">Pro usage</PanelHeading>
      <div className="limit-list">
        {sorted.map((l, i) => {
          const label = windowLabel(l.rateLimitType);
          const hasPercent = typeof l.utilization === 'number';
          const percent = hasPercent ? utilizationPercent(l.utilization as number) : 0;
          return (
            <div key={l.rateLimitType ?? i} className="limit-row" data-testid="rate-limit">
              <div className="limit-head">
                <span className="limit-label">{label}</span>
                <span className={`usage-chip usage-chip--${l.status}`}>{CHIP[l.status] ?? l.status}</span>
                {hasPercent && <span className="limit-pct">{percent}%</span>}
              </div>
              <Meter value={percent} className="limit-meter" data-status={l.status} aria-label={`${label} usage`} />
              {typeof l.resetsAt === 'number' && <div className="limit-note">{formatResetsIn(l.resetsAt, now)}</div>}
            </div>
          );
        })}
      </div>
    </Wrapper>
  );
}
