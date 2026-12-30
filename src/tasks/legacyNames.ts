// Tasks and transitions stored while the agents were still called Saga and Thor keep the old names in their JSON.
// These functions map the enum-valued fields and object keys to the current names when a row is read. They never
// touch free text (findings, owner messages, summaries), and they are idempotent: current data passes through as is.
import type { ConversationEntry, Task, TransitionWithPayload } from './types.ts';

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);

const AGENTS: Readonly<Record<string, string>> = { saga: 'mimir', thor: 'eitri' };
const EVENTS: Readonly<Record<string, string>> = { saga_replied: 'mimir_replied', thor_dispatched: 'eitri_dispatched', thor_finished: 'eitri_finished' };

/** 'saga' / 'thor' as an agent name or owner choice; anything else (including 'discard', 'forseti') is returned as is. */
export function currentAgentName<T>(value: T): T {
  return (typeof value === 'string' && Object.hasOwn(AGENTS, value) ? AGENTS[value] : value) as T;
}

/** An old transition event name, or the name itself when it is current. */
export function currentEventName(event: string): string {
  return Object.hasOwn(EVENTS, event) ? EVENTS[event] : event;
}

function currentRefined(refined: unknown): unknown {
  if (!isObject(refined) || !('notesForThor' in refined)) return refined;
  const { notesForThor, ...rest } = refined;
  return { ...rest, notesForEitri: rest.notesForEitri ?? notesForThor };
}

function currentReply(reply: unknown): unknown {
  if (!isObject(reply) || reply.refinedTask === undefined) return reply;
  return { ...reply, refinedTask: currentRefined(reply.refinedTask) };
}

function currentVerdict(verdict: unknown): unknown {
  if (!isObject(verdict) || !isObject(verdict.escalation)) return verdict;
  return { ...verdict, escalation: { ...verdict.escalation, recommendation: currentAgentName(verdict.escalation.recommendation) } };
}

function currentReport(report: unknown): unknown {
  if (!isObject(report)) return report;
  const out: Loose = { ...report };
  if ('from' in out) out.from = currentAgentName(out.from);
  if ('recommendation' in out) out.recommendation = currentAgentName(out.recommendation);
  if (out.reason === 'thor_blocked') out.reason = 'eitri_blocked';
  return out;
}

function currentEntry(entry: unknown): unknown {
  if (!isObject(entry)) return entry;
  if (entry.role === 'saga') return { ...entry, role: 'mimir', reply: currentReply(entry.reply) };
  if (entry.role === 'mimir') return { ...entry, reply: currentReply(entry.reply) };
  if (entry.role === 'report') return { ...entry, report: currentReport(entry.report) };
  return entry;
}

/** A task as stored by any earlier version: old agent names mapped to the current ones. */
export function currentTask(stored: unknown): Task {
  if (!isObject(stored)) return stored as Task;
  const t: Loose = { ...stored };
  if (Array.isArray(t.conversation)) t.conversation = (t.conversation as unknown[]).map(currentEntry) as ConversationEntry[];
  if (isObject(t.sessions)) {
    const sessions: Loose = {};
    for (const [agent, id] of Object.entries(t.sessions)) {
      // A current key wins over an old one, should both exist.
      if (Object.hasOwn(AGENTS, agent) && Object.hasOwn(t.sessions, AGENTS[agent])) continue;
      sessions[currentAgentName(agent)] = id;
    }
    t.sessions = sessions;
  }
  if (t.refined !== undefined) t.refined = currentRefined(t.refined);
  if (t.lastVerdict !== undefined) t.lastVerdict = currentVerdict(t.lastVerdict);
  if (t.ownerFindings !== undefined) t.ownerFindings = currentVerdict(t.ownerFindings);
  if (t.decisionReason === 'thor_blocked') t.decisionReason = 'eitri_blocked';
  return t as Task;
}

/** A recorded transition with old event names, owner choices and payload values mapped to the current ones. */
export function currentTransition(t: TransitionWithPayload): TransitionWithPayload {
  const event = currentEventName(t.event);
  let payload = t.payload;
  if (isObject(payload)) {
    switch (event) {
      case 'mimir_replied': if ('reply' in payload) payload = { ...payload, reply: currentReply(payload.reply) }; break;
      case 'forseti_verdict': if ('verdict' in payload) payload = { ...payload, verdict: currentVerdict(payload.verdict) }; break;
      case 'owner_decision': if ('choice' in payload) payload = { ...payload, choice: currentAgentName(payload.choice) }; break;
      default: break;
    }
  }
  return event === t.event && payload === t.payload ? t : { ...t, event, ...(payload === undefined ? {} : { payload }) };
}
