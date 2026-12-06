import type { Verdict } from '../../../src/tasks/types.ts';
import { MAX_FIX_ROUNDS } from '../../../src/tasks/types.ts';
import type { Transition } from '../api.ts';
import { PanelHeading, SeverityBadge, StonePanel, VerdictBadge } from './ui.tsx';

/** The colour of a timeline dot: gold when the owner is needed, success/danger for the ends, an agent colour while one works. */
export function dotTone(state: string): string {
  switch (state) {
    case 'refinement_review': case 'awaiting_decision': case 'paused_budget': return 'gold';
    case 'approved': case 'merged': return 'success';
    case 'discarded': case 'closed': return 'danger';
    case 'refining': return 'saga';
    case 'building': return 'thor';
    case 'reviewing': return 'forseti';
    default: return 'muted';
  }
}

/** 'HH:MM' in the owner's time zone, or the raw string when it is not a date. */
function clock(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** The task's transitions, newest first, down a vertical line. */
export function Timeline({ transitions }: { transitions: Transition[] }) {
  return (
    <StonePanel className="timeline-panel">
      <PanelHeading rune="ᛚ" runeClassName="tone-well">Timeline</PanelHeading>
      <ol className="timeline">
        {[...transitions].reverse().map((t, i) => {
          const valid = !Number.isNaN(new Date(t.ts).getTime());
          return (
            <li key={i}>
              <span className={`timeline-dot dot-${dotTone(t.toState)}`} aria-hidden="true" />
              <div className="timeline-state">{t.toState}</div>
              <div className="timeline-note">
                <time dateTime={valid ? new Date(t.ts).toISOString() : undefined} title={valid ? new Date(t.ts).toLocaleString() : undefined}>{clock(t.ts)}</time>
                {' · '}{t.event}
              </div>
            </li>
          );
        })}
      </ol>
    </StonePanel>
  );
}

/** Forseti's latest verdict: the badge, the fix round and PR, the summary, then one card per finding. */
export function LatestVerdict({ verdict, fixRound, prNumber, prUrl }: { verdict: Verdict; fixRound: number; prNumber?: number; prUrl?: string }) {
  return (
    <StonePanel className="verdict-panel">
      <PanelHeading rune="ᛏ" runeClassName="tone-forseti">Latest verdict</PanelHeading>
      <div className="verdict-meta">
        <VerdictBadge verdict={verdict.verdict} />
        <span className="muted">
          fix round {fixRound}/{MAX_FIX_ROUNDS}
          {prNumber !== undefined && <>{' · '}{prUrl ? <a href={prUrl} target="_blank" rel="noreferrer">PR #{prNumber}</a> : `PR #${prNumber}`}</>}
        </span>
      </div>
      <p className="verdict-summary">{verdict.summary}</p>
      {verdict.findings.map((f, i) => (
        <div key={i} className={`finding finding-${f.severity}`}>
          <div className="finding-head">
            <SeverityBadge severity={f.severity} />
            {f.file && <code>{f.file}{f.line ? `:${f.line}` : ''}</code>}
          </div>
          <p className="finding-text">{f.explanation}</p>
          {f.suggestion && <p className="finding-suggestion">Suggestion: {f.suggestion}</p>}
        </div>
      ))}
    </StonePanel>
  );
}
