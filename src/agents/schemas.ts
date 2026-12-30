// JSON Schemas for the agents' structured output. They mirror MimirReply,
// EitriReport and Verdict in src/tasks/types.ts; keep them in sync.

const str = { type: 'string' } as const;
const strList = { type: 'array', items: str } as const;

const refinedTaskSchema = {
  type: 'object',
  properties: {
    title: str,
    goal: str,
    context: str,
    acceptanceCriteria: strList,
    outOfScope: strList,
    notesForEitri: str,
  },
  required: ['title', 'goal', 'context', 'acceptanceCriteria', 'outOfScope', 'notesForEitri'],
  additionalProperties: false,
} as const;

export const mimirReplySchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    findings: str,
    summary: str,
    questions: strList,
    refinedTask: refinedTaskSchema,
  },
  // Mímir may reply with questions only, or advise against the task, without inventing a draft (F2).
  required: ['findings'],
  additionalProperties: false,
} as const;

export const eitriReportSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    summary: str,
    filesChanged: strList,
    testsRun: str,
    testsPassed: { type: 'boolean' },
    concerns: strList,
    outcome: { type: 'string', enum: ['done', 'blocked'] },
    blocked: {
      type: 'object',
      properties: { reason: str, suggestedChanges: strList },
      required: ['reason', 'suggestedChanges'],
      additionalProperties: false,
    },
  },
  required: ['summary', 'filesChanged', 'testsRun', 'testsPassed', 'concerns', 'outcome'],
  additionalProperties: false,
} as const;

const findingSchema = {
  type: 'object',
  properties: {
    severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
    file: str,
    line: { type: 'integer' },
    explanation: str,
    suggestion: str,
  },
  required: ['severity', 'explanation'],
  additionalProperties: false,
} as const;

export const verdictSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['approve', 'fix', 're_refine'] },
    summary: str,
    findings: { type: 'array', items: findingSchema },
    // Optional: only asked for on the last fix round, when a `fix` verdict hands the task to the owner.
    escalation: {
      type: 'object',
      properties: {
        fixable: { type: 'boolean' },
        recommendation: { type: 'string', enum: ['eitri', 'mimir', 'discard'] },
        explanation: str,
      },
      required: ['fixable', 'recommendation', 'explanation'],
      additionalProperties: false,
    },
  },
  required: ['verdict', 'summary', 'findings'],
  additionalProperties: false,
} as const;
