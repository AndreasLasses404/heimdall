import type { HookCallback, HookJSONOutput, Options } from '@anthropic-ai/claude-agent-sdk';
import path from 'node:path';
import { checkCommand } from './denylist.ts';
import { isInside } from './pathJail.ts';

export type GuardrailOptions = {
  workspaceRoot: string;
  readOnly: boolean;
  maxSubagents: number;
  onBlocked: (info: { tool: string; reason: string; input: unknown }) => void;
};

const WRITE_TOOLS: Record<string, string> = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' };
const READ_TOOLS: Record<string, { field: string; required: boolean }> = {
  Read: { field: 'file_path', required: true },
  Glob: { field: 'path', required: false },
  Grep: { field: 'path', required: false },
};
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

const PASS: HookJSONOutput = {};

const field = (input: unknown, key: string): unknown =>
  typeof input === 'object' && input !== null ? (input as Record<string, unknown>)[key] : undefined;

// One instance per agent run: the sub-agent counter lives in this closure.
export function buildGuardrailHooks(opts: GuardrailOptions): Options['hooks'] {
  let subagents = 0;

  // Returns a deny reason, or null to let the call through.
  const judge = (tool: string, input: unknown): string | null => {
    if (tool === 'Bash') {
      const command = field(input, 'command');
      if (typeof command !== 'string') return 'Bash input has no command string';
      const r = checkCommand(command);
      return r.denied ? `Blocked by guardrail rule ${r.rule}: ${r.reason}` : null;
    }
    if (Object.hasOwn(WRITE_TOOLS, tool)) {
      if (opts.readOnly) return `${tool} is not allowed: this agent is read-only`;
      const p = field(input, WRITE_TOOLS[tool]);
      if (typeof p !== 'string') return `${tool} input has no ${WRITE_TOOLS[tool]} string`;
      if (!isInside(opts.workspaceRoot, p)) return `${tool} outside the workspace is not allowed: ${p}`;
      // Heimdall runs git in this workspace with the GitHub token: its hooks and config are off limits.
      const abs = path.isAbsolute(p) ? p : `${opts.workspaceRoot}${path.sep}${p}`;
      return isInside(path.join(opts.workspaceRoot, '.git'), abs) ? `${tool} inside .git is not allowed: ${p}` : null;
    }
    if (Object.hasOwn(READ_TOOLS, tool)) {
      const spec = READ_TOOLS[tool];
      const p = field(input, spec.field);
      if (p === undefined && !spec.required) return null;
      if (typeof p !== 'string') return `${tool} input has no valid ${spec.field} string`;
      return isInside(opts.workspaceRoot, p) ? null : `${tool} outside the workspace is not allowed: ${p}`;
    }
    if (SUBAGENT_TOOLS.has(tool)) {
      if (subagents >= opts.maxSubagents) return `Sub-agent limit (${opts.maxSubagents}) reached for this run`;
      subagents++;
      return null;
    }
    return null;
  };

  const callback: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return PASS;
    const reason = judge(input.tool_name, input.tool_input);
    if (reason === null) return PASS;
    opts.onBlocked({ tool: input.tool_name, reason, input: input.tool_input });
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
  };

  return { PreToolUse: [{ hooks: [callback] }] };
}
