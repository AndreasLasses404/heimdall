import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import type { AgentDefinition, Options } from '@anthropic-ai/claude-agent-sdk';
import type { AgentName, HeimdallConfig } from '../config/config.ts';
import type { Task } from '../tasks/types.ts';
import { buildGuardrailHooks, type GuardrailOptions } from '../guardrails/hooks.ts';
import { agentEnv, buildSandbox } from '../guardrails/sandbox.ts';
import type { RunSpec } from './runner.ts';
import { sagaReplySchema, thorReportSchema, verdictSchema } from './schemas.ts';

export { sagaReplySchema, thorReportSchema, verdictSchema };

export type BuildCtx = {
  task: Task;
  cfg: HeimdallConfig;
  cwd: string;            // the agent's workspace; also the guardrail path-jail root
  tmpDir: string;
  maxBudgetUsd: number;
  prompt: string;
  readPaths?: string[];   // extra paths the agent's Bash may read (e.g. a worktree's git dir)
  onBlocked: GuardrailOptions['onBlocked'];
};

const loadPrompt = (name: string): string => readFileSync(new URL(`./prompts/${name}.md`, import.meta.url), 'utf8');

const SAGA_PROMPT = loadPrompt('saga');
const THOR_PROMPT = loadPrompt('thor');
const THOR_HELPER_PROMPT = loadPrompt('thor-helper');
const FORSETI_PROMPT = loadPrompt('forseti');

const MAX_DIFF_CHARS = 200 * 1024;

type AgentShape = {
  agent: AgentName;
  systemPrompt: string;
  schema: Record<string, unknown>;
  allowedTools: string[];
  readOnly: boolean;          // Write/Edit/MultiEdit/NotebookEdit blocked by the hooks
  bashWritable: boolean;      // the workspace is writable for sandboxed Bash
  maxSubagents: number;
  agents?: Record<string, AgentDefinition>;
};

function buildRun(ctx: BuildCtx, shape: AgentShape, prompt: string): RunSpec {
  const { task, cfg, cwd } = ctx;
  const settings = cfg.agents[shape.agent];
  const allowedDomains = [...new Set([
    ...cfg.network.defaultAllowedDomains,
    ...(cfg.network.perRepo[task.repo] ?? []),
  ])];
  const resume = task.sessions[shape.agent];
  const options: Options = {
    model: settings.model,
    effort: settings.effort,
    maxTurns: settings.maxTurns,
    thinking: { type: 'adaptive' },
    maxBudgetUsd: ctx.maxBudgetUsd,
    cwd,
    // Bash may only write the workspace and tmp, so temp files and caches go to the task's tmp dir.
    env: { ...agentEnv(process.env, cfg), TMPDIR: ctx.tmpDir },
    settingSources: [],
    // No MCP servers at all: strict mode ignores .mcp.json, user settings and plugins.
    strictMcpConfig: true,
    mcpServers: {},
    permissionMode: 'dontAsk',
    systemPrompt: shape.systemPrompt,
    // `tools` limits which built-in tools exist at all; `allowedTools` auto-approves them.
    tools: shape.allowedTools,
    allowedTools: shape.allowedTools,
    outputFormat: { type: 'json_schema', schema: shape.schema },
    hooks: buildGuardrailHooks({
      workspaceRoot: cwd, readOnly: shape.readOnly, maxSubagents: shape.maxSubagents, onBlocked: ctx.onBlocked,
    }),
    sandbox: buildSandbox({
      workspaceRoot: cwd, tmpDir: ctx.tmpDir, home: homedir(), heimdallHome: cfg.home,
      allowedDomains, writable: shape.bashWritable, allowRead: ctx.readPaths,
    }),
    ...(resume ? { resume } : {}),
    ...(shape.agents ? { agents: shape.agents } : {}),
  };
  return { taskId: task.id, agent: shape.agent, prompt, options };
}

// cwd = the read-only mirror of the repo.
export function buildSagaRun(ctx: BuildCtx & { issueContext?: string; openIssueTitles: string[] }): RunSpec {
  let prompt = ctx.prompt;
  if (!ctx.task.sessions.saga) {
    const parts: string[] = [];
    if (ctx.issueContext) parts.push(`## Issue\n\n${ctx.issueContext}`);
    if (ctx.openIssueTitles.length > 0) {
      parts.push(`## Open issues in ${ctx.task.repo}\n\n${ctx.openIssueTitles.map((t) => `- ${t}`).join('\n')}`);
    }
    parts.push(`## Owner's request\n\n${ctx.prompt}`);
    prompt = parts.join('\n\n');
  }
  return buildRun(ctx, {
    agent: 'saga', systemPrompt: SAGA_PROMPT, schema: sagaReplySchema,
    allowedTools: ['Read', 'Glob', 'Grep'], readOnly: true, bashWritable: false, maxSubagents: 0,
  }, prompt);
}

// cwd = Thor's task workspace.
export function buildThorRun(ctx: BuildCtx): RunSpec {
  return buildRun(ctx, {
    agent: 'thor', systemPrompt: THOR_PROMPT, schema: thorReportSchema,
    allowedTools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'Agent'], readOnly: false, bashWritable: true, maxSubagents: 3,
    agents: {
      'thor-helper': {
        description: "Thor's helper. Takes one self-contained slice of the implementation inside Thor's workspace and reports back.",
        prompt: THOR_HELPER_PROMPT,
        tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'],
      },
    },
  }, ctx.prompt);
}

function truncateDiff(diff: string): string {
  return diff.length > MAX_DIFF_CHARS ? diff.slice(0, MAX_DIFF_CHARS) + '\n\n[diff truncated at 200 KB]' : diff;
}

// cwd = the disposable review worktree of the PR branch. Its Bash may write there
// (installs, builds, test output); Write/Edit stay blocked by the readOnly hooks.
// ctx.readPaths must carry the worktree's git dir (the trusted clone's .git), which Forseti may read but never write.
export function buildForsetiRun(ctx: BuildCtx & { diff: string }): RunSpec {
  const { task } = ctx;
  const prompt = [
    ctx.prompt,
    `## Refined task\n\n${task.refined ? JSON.stringify(task.refined, null, 2) : '(none recorded)'}`,
    `## Thor's report\n\n${task.lastReport ? JSON.stringify(task.lastReport, null, 2) : '(none recorded)'}`,
    `## Diff\n\n${truncateDiff(ctx.diff)}`,
  ].join('\n\n');
  return buildRun(ctx, {
    agent: 'forseti', systemPrompt: FORSETI_PROMPT, schema: verdictSchema,
    allowedTools: ['Read', 'Glob', 'Grep', 'Bash'], readOnly: true, bashWritable: true, maxSubagents: 0,
  }, prompt);
}
