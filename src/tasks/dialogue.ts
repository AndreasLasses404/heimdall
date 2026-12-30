import { currentTransition } from './legacyNames.ts';
import { mimirSummary } from './mimirSummary.ts';
import type { Finding, RefinedTask, MimirReply, Task, EitriReport, TransitionWithPayload, Verdict } from './types.ts';

export type Party = 'owner' | 'mimir' | 'eitri' | 'forseti';
export type DialogueEntry = {
  ts: string;
  from: Party | 'heimdall';
  to?: Party;
  kind: string;
  title: string;
  body?: string;
  items?: string[];
  tone?: 'ok' | 'warn' | 'bad';
};

type Payload = Record<string, unknown>;
const asPayload = (p: unknown): Payload | undefined => (typeof p === 'object' && p !== null ? (p as Payload) : undefined);
const nonEmpty = (s: string | undefined): string | undefined => (s && s.trim() ? s : undefined);

const findingLine = (f: Finding): string =>
  `${f.severity} ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''} — ` : ''}${f.explanation}`;

function briefFor(refined: RefinedTask): Pick<DialogueEntry, 'body' | 'items'> {
  const notes = nonEmpty(refined.notesForEitri);
  return {
    body: [refined.title, refined.goal, notes && `Notes: ${notes}`].filter(Boolean).join('\n\n'),
    items: refined.acceptanceCriteria,
  };
}

function reportEntry(ts: string, report: EitriReport | undefined): DialogueEntry {
  const base = { ts, from: 'eitri', to: 'forseti', kind: 'eitri_finished' } as const;
  if (!report) return { ...base, title: 'Work report' };
  if (report.outcome === 'blocked') {
    // Eitri could not build the task as specified: his report goes back to Mímir, not to Forseti.
    const reason = (report.blocked?.reason ?? '').trim() || report.summary;
    return {
      ...base, to: 'mimir',
      title: "Eitri → Mímir: can't build as specified",
      body: reason,
      items: report.blocked?.suggestedChanges ?? [],
      tone: 'warn',
    };
  }
  return {
    ...base,
    title: `Work report (tests ${report.testsPassed ? 'passed' : 'failed'})`,
    body: report.summary,
    items: report.filesChanged,
    tone: report.testsPassed ? 'ok' : 'bad',
  };
}

const VERDICT_TONE = { approve: 'ok', fix: 'warn', re_refine: 'bad' } as const;

function verdictEntry(ts: string, verdict: Verdict | undefined): DialogueEntry {
  if (!verdict) return { ts, from: 'forseti', kind: 'forseti_verdict', title: 'Verdict' };
  return {
    ts, from: 'forseti', to: verdict.verdict === 'fix' ? 'eitri' : 'owner', kind: 'forseti_verdict',
    title: `Verdict: ${verdict.verdict}`,
    body: verdict.summary,
    items: verdict.findings.map(findingLine),
    tone: VERDICT_TONE[verdict.verdict],
  };
}

function mimirEntry(ts: string, reply: MimirReply | undefined): DialogueEntry {
  const base = { ts, from: 'mimir', to: 'owner', kind: 'mimir_replied', title: 'Mímir replied' } as const;
  return reply ? { ...base, body: nonEmpty(mimirSummary(reply)), items: reply.questions } : base;
}

/**
 * The findings an owner_decision handed to Eitri. `verdict` is the latest Forseti verdict before it; `escalated` says
 * it is the one Forseti escalated (the decision came straight after it), which is when an omitted selection means all.
 */
function sentFindings(p: Payload | undefined, verdict: Verdict | undefined, escalated: boolean): Finding[] {
  if (!verdict) return [];
  if (Array.isArray(p?.findings)) return verdict.findings.filter((_, i) => (p.findings as unknown[]).includes(i));
  return escalated ? verdict.findings : [];
}

function decisionEntry(ts: string, p: Payload | undefined, findings: Finding[] = []): DialogueEntry {
  const choice = p?.choice;
  const notes = typeof p?.notes === 'string' ? nonEmpty(p.notes) : undefined;
  if (choice === 'mimir') return { ts, from: 'owner', to: 'mimir', kind: 'owner_decision', title: 'Sent back to Mímir', body: notes };
  if (choice === 'eitri') {
    return {
      ts, from: 'owner', to: 'eitri', kind: 'owner_decision', body: notes,
      title: findings.length ? "Sent to Eitri with Forseti's findings" : 'Sent to Eitri',
      ...(findings.length ? { items: findings.map(findingLine) } : {}),
    };
  }
  if (choice === 'discard') return { ts, from: 'owner', kind: 'owner_decision', title: 'Discarded', tone: 'bad' };
  return { ts, from: 'owner', kind: 'owner_decision', title: 'Decided' };
}

/**
 * The agents' exchange for one task, one entry per transition, oldest first. Agents never talk directly: this is
 * the structured handoffs Heimdall carried between them. Rows stored before payloads existed fall back to the
 * task's last report / verdict (for the newest such row only), otherwise show a title only.
 */
export function buildDialogue(task: Task, stored: TransitionWithPayload[]): DialogueEntry[] {
  // Rows recorded under the old agent names read as the current ones.
  const transitions = stored.map(currentTransition);
  const lastBare = (event: string): number =>
    transitions.findLastIndex((t) => t.event === event && asPayload(t.payload) === undefined);
  const fallbackReport = lastBare('eitri_finished');
  const fallbackVerdict = lastBare('forseti_verdict');

  let lastRefined: RefinedTask | undefined; // what Mímir last proposed: the brief a handoff carries
  let lastVerdict: Verdict | undefined; // Forseti's latest verdict so far: what an owner_decision picks findings from
  const entries: DialogueEntry[] = [];
  transitions.forEach((t, i) => {
    const p = asPayload(t.payload);
    const { ts } = t;
    switch (t.event) {
      case 'created': {
        const first = task.conversation.find((c) => c.role === 'owner');
        const body = first?.role === 'owner' ? first.text
          : task.source.kind === 'issue' ? `Issue #${task.source.issueNumber}` : undefined;
        entries.push({ ts, from: 'owner', to: 'mimir', kind: 'created', title: 'Asked Mímir', body });
        break;
      }
      case 'owner_message':
        entries.push({ ts, from: 'owner', to: 'mimir', kind: 'owner_message', title: 'Message to Mímir', body: typeof p?.text === 'string' ? p.text : undefined });
        break;
      case 'mimir_replied': {
        const reply = p?.reply as MimirReply | undefined;
        if (reply?.refinedTask) lastRefined = reply.refinedTask;
        entries.push(mimirEntry(ts, reply));
        break;
      }
      case 'handoff': {
        // The handoff event has no payload, so the brief is Mímir's latest refinedTask; only old rows lack one.
        const brief = lastRefined ?? task.refined;
        entries.push({
          ts, from: 'mimir', to: 'eitri', kind: 'handoff',
          title: !lastRefined && task.refined ? 'Brief for Eitri (current)' : 'Brief for Eitri',
          ...(brief ? briefFor(brief) : {}),
        });
        break;
      }
      case 'eitri_finished':
        entries.push(reportEntry(ts, (p?.report as EitriReport | undefined) ?? (i === fallbackReport ? task.lastReport : undefined)));
        break;
      case 'pr_ready':
        entries.push({ ts, from: 'heimdall', kind: 'pr_ready', title: typeof p?.prNumber === 'number' ? `Opened PR #${p.prNumber}` : 'Opened a PR' });
        break;
      case 'forseti_verdict': {
        const verdict = (p?.verdict as Verdict | undefined) ?? (i === fallbackVerdict ? task.lastVerdict : undefined);
        if (verdict) lastVerdict = verdict;
        entries.push(verdictEntry(ts, verdict));
        break;
      }
      case 'owner_decision': {
        const escalated = lastVerdict?.verdict !== 'approve' && transitions[i - 1]?.event === 'forseti_verdict';
        entries.push(decisionEntry(ts, p, p?.choice === 'eitri' ? sentFindings(p, lastVerdict, escalated) : []));
        break;
      }
      case 'owner_fix_merge': {
        const fix = asPayload(p?.fix);
        const items: string[] = [];
        if (fix?.branchState === 'dirty' || fix?.branchState === 'behind') {
          items.push(fix.branchState === 'dirty' ? 'The branch conflicts with its base' : 'The branch is behind its base');
        }
        if (Array.isArray(fix?.failingChecks)) {
          for (const c of fix.failingChecks as Array<{ name?: unknown; conclusion?: unknown }>) {
            if (typeof c?.name === 'string') items.push(`Failing check: ${c.name}${typeof c.conclusion === 'string' ? ` (${c.conclusion})` : ''}`);
          }
        }
        entries.push({
          ts, from: 'owner', to: 'eitri', kind: t.event, title: 'Sent back to Eitri to fix the PR',
          ...(items.length ? { items } : {}),
        });
        break;
      }
      case 'run_failed':
        entries.push({ ts, from: 'heimdall', kind: t.event, title: 'Run failed', body: typeof p?.error === 'string' ? p.error : undefined, tone: 'bad' });
        break;
      case 'interrupted':
        entries.push({ ts, from: 'heimdall', kind: t.event, title: 'Run interrupted', tone: 'warn' });
        break;
      case 'budget_exceeded': {
        const at = typeof p?.resumeAt === 'string' ? new Date(p.resumeAt).toLocaleString() : undefined;
        entries.push({
          ts, from: 'heimdall', kind: t.event, title: 'Usage limit reached, paused', tone: 'warn',
          body: at ? `Resumes automatically when the usage window resets, at ${at}.` : 'Resumes automatically.',
        });
        break;
      }
      case 'budget_raised':
        entries.push({ ts, from: 'heimdall', kind: t.event, title: 'Usage window reset, resumed' });
        break;
      case 'owner_stop':
        entries.push({ ts, from: 'heimdall', kind: t.event, title: 'Stopped by the owner', tone: 'warn' });
        break;
      case 'merge_done': {
        const prNumber = task.prNumber !== undefined ? ` #${task.prNumber}` : '';
        const base = nonEmpty(typeof p?.base === 'string' ? p.base : undefined);
        const method = typeof p?.method === 'string' ? p.method : undefined;
        const sha = typeof p?.sha === 'string' ? p.sha : undefined;
        entries.push({
          ts, from: 'eitri', kind: t.event, tone: 'ok',
          title: `Merged PR${prNumber}${base ? ` into ${base}` : ''}${method ? ` (${method})` : ''}`,
          ...(sha ? { body: `Merge commit ${sha.slice(0, 7)}` } : {}),
        });
        break;
      }
      case 'pr_closed':
        entries.push(p?.merged === true
          ? { ts, from: 'heimdall', kind: t.event, title: 'PR merged', tone: 'ok' }
          : { ts, from: 'heimdall', kind: t.event, title: 'PR closed without merging', tone: 'warn' });
        break;
      default: // eitri_dispatched, ...: nothing to say
        break;
    }
  });
  return entries;
}
