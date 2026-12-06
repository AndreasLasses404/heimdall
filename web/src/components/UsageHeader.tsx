import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import type { RateLimitSnapshot, SpendSummary } from '../api.ts';
import { useEventStream } from '../ws.ts';
import { utilizationPercent } from './RateLimit.tsx';
import { Meter } from './ui.tsx';

type HeaderWindow = 'five_hour' | 'seven_day';

const WINDOWS: Array<{ type: HeaderWindow; label: string; name: string }> = [
  { type: 'five_hour', label: '5h', name: '5-hour usage' },
  { type: 'seven_day', label: 'Week', name: 'Weekly usage' },
];

const MINUTE = 60_000;

/** The latest reading for one window, if an agent has reported one. */
export function pickWindow(limits: RateLimitSnapshot[], type: HeaderWindow): RateLimitSnapshot | undefined {
  return limits.find((l) => l.rateLimitType === type);
}

/** 'resets in Xh Ym' under 24 hours, 'resets in Nd Xh' beyond. resetsAt is epoch seconds. */
export function formatResetsIn(resetsAt: number, nowMs: number): string {
  const mins = Math.max(0, Math.floor((resetsAt * 1000 - nowMs) / MINUTE));
  if (mins < 24 * 60) return `resets in ${Math.floor(mins / 60)}h ${mins % 60}m`;
  const hours = Math.floor(mins / 60);
  return `resets in ${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export type MeterView = {
  status: RateLimitSnapshot['status'] | 'none';
  percent: number;
  /** The 'resets in …' / 'reset' / 'no data yet' text shown next to the percentage; undefined when there is nothing to say. */
  note?: string;
  title?: string;
};

/** What one meter shows for a reading (or the lack of one) at time nowMs. A window whose reset time has passed reads 0% and allowed. */
export function meterView(limit: RateLimitSnapshot | undefined, nowMs: number): MeterView {
  if (!limit) return { status: 'none', percent: 0, note: 'no data yet' };
  const resetsMs = typeof limit.resetsAt === 'number' ? limit.resetsAt * 1000 : undefined;
  const asOf = limit.observedAt ? `as of ${new Date(limit.observedAt).toLocaleString()}` : undefined;
  const titleParts: string[] = [];
  if (resetsMs !== undefined) titleParts.push(`Resets ${new Date(resetsMs).toLocaleString()}`);
  if (asOf) titleParts.push(asOf);
  const title = titleParts.length ? titleParts.join(' · ') : undefined;
  if (resetsMs !== undefined && resetsMs <= nowMs) return { status: 'allowed', percent: 0, note: 'reset', title };
  return {
    status: limit.status,
    percent: typeof limit.utilization === 'number' ? utilizationPercent(limit.utilization) : 0,
    note: typeof limit.resetsAt === 'number' ? formatResetsIn(limit.resetsAt, nowMs) : undefined,
    title,
  };
}

/** Fetches /api/spend now, and again on every rate_limit/state stream event. Keeps the last good data when a fetch fails. */
function useSpend(): SpendSummary | undefined {
  const [spend, setSpend] = useState<SpendSummary>();
  const alive = useRef(true);
  const inFlight = useRef(false);
  const dirty = useRef(false);

  const load = useCallback(async () => {
    if (inFlight.current) { dirty.current = true; return; } // coalesce a burst of events into one follow-up fetch
    inFlight.current = true;
    try {
      do {
        dirty.current = false;
        try {
          const s = await api.spend();
          if (alive.current && s) setSpend(s);
        } catch { /* keep what we have */ }
      } while (dirty.current && alive.current);
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, [load]);

  useEventStream((ev) => {
    if (ev.kind === 'rate_limit' || ev.kind === 'state') void load();
  });
  return spend;
}

/** Re-renders every minute so the 'resets in' text stays current. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), MINUTE);
    return () => clearInterval(t);
  }, []);
  return now;
}

const CHIP: Record<RateLimitSnapshot['status'], string> = { allowed: 'allowed', allowed_warning: 'warning', rejected: 'rejected' };

/** The 5-hour and weekly claude.ai plan usage as two inset meters with status chips, shown at the left of the top bar. */
export function UsageHeader() {
  const spend = useSpend();
  const now = useNow();
  if (!spend) return null;
  const limits = spend.rateLimits ?? [];
  if (spend.auth === 'apiKey' && !WINDOWS.some((w) => pickWindow(limits, w.type))) return null;
  return (
    <div className="usage-header" role="group" aria-label="Plan usage">
      <span className="usage-title"><span className="usage-title-rune" aria-hidden="true">ᚷ</span>Plan usage</span>
      {WINDOWS.map((w) => {
        const v = meterView(pickWindow(limits, w.type), now);
        return (
          <div key={w.type} className="usage-item" title={v.title} data-testid={`usage-${w.type}`}>
            <span className="usage-label">{w.label}</span>
            <Meter
              value={v.percent} className={`usage-meter usage-meter--${v.status}`} fillClassName="usage-fill"
              data-status={v.status} aria-label={w.name}
            />
            {v.status !== 'none' && <span className="usage-pct">{v.percent}%</span>}
            {v.note && <span className="usage-note">{v.note}</span>}
            {v.status !== 'none' && <span className={`usage-chip usage-chip--${v.status}`}>{CHIP[v.status]}</span>}
          </div>
        );
      })}
    </div>
  );
}
