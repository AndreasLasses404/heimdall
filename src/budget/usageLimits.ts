import type { SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk';

export type RateLimitSnapshot = SDKRateLimitInfo & { observedAt: string };

/** How long to wait before trying again when a rejection names no reset time. */
export const UNKNOWN_RESET_RETRY_MS = 15 * 60_000;

/**
 * The subscription's usage windows (five-hour, weekly) as the runs last reported them. They are the only
 * limit Heimdall enforces: no run starts while a window is rejecting requests, and paused tasks resume when
 * it resets. In memory only: after a restart, runs start until one reports a window again.
 */
export class UsageLimits {
  // Latest snapshot per window, so an allowed seven_day never hides a rejected five_hour.
  private byWindow = new Map<string, RateLimitSnapshot>();

  /** Record a `rate_limit` stream event's payload. */
  note(payload: unknown, observedAt: string): void {
    if (typeof payload !== 'object' || payload === null) return;
    const { subagent: _subagent, unifiedWindows, ...info } = payload as SDKRateLimitInfo & {
      subagent?: boolean;
      // Sent by the SDK but not in its types: the top level names one window and has no utilization.
      unifiedWindows?: Record<string, Partial<Pick<SDKRateLimitInfo, 'status' | 'utilization' | 'resetsAt'>>>;
    };
    if (!unifiedWindows || typeof unifiedWindows !== 'object') {
      this.byWindow.set(info.rateLimitType ?? 'unknown', { ...info, observedAt });
      return;
    }
    for (const [window, w] of Object.entries(unifiedWindows)) {
      this.byWindow.set(window, {
        status: w.status ?? info.status,
        rateLimitType: window as SDKRateLimitInfo['rateLimitType'],
        ...(typeof w.utilization === 'number' ? { utilization: w.utilization } : {}),
        ...(typeof w.resetsAt === 'number' ? { resetsAt: w.resetsAt } : {}),
        observedAt,
      });
    }
  }

  snapshots(): RateLimitSnapshot[] {
    return [...this.byWindow.values()];
  }

  /**
   * When runs may start again, or undefined if they may start now: the latest reset of the windows that are
   * rejecting. A rejection without a reset time blocks for UNKNOWN_RESET_RETRY_MS after it was seen.
   */
  blockedUntil(now: Date): Date | undefined {
    let until: number | undefined;
    for (const s of this.byWindow.values()) {
      if (s.status !== 'rejected') continue;
      const end = resetTime(s.resetsAt) ?? Date.parse(s.observedAt) + UNKNOWN_RESET_RETRY_MS;
      if (end > now.getTime() && (until === undefined || end > until)) until = end;
    }
    return until === undefined ? undefined : new Date(until);
  }
}

/** The SDK's resetsAt (epoch seconds) as epoch milliseconds, or undefined. */
export function resetTime(resetsAt: unknown): number | undefined {
  return typeof resetsAt === 'number' && Number.isFinite(resetsAt) ? resetsAt * 1000 : undefined;
}
