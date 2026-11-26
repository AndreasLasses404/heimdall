import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookCallback, HookJSONOutput, PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk';
import { buildGuardrailHooks, type GuardrailOptions } from '../../src/guardrails/hooks.ts';

const preToolUse = (tool_name: string, tool_input: unknown): PreToolUseHookInput => ({
  hook_event_name: 'PreToolUse',
  session_id: 's',
  transcript_path: '/dev/null',
  cwd: '/',
  tool_name,
  tool_input,
  tool_use_id: 'tu1',
});

const isDeny = (out: HookJSONOutput): boolean =>
  'hookSpecificOutput' in out &&
  out.hookSpecificOutput?.hookEventName === 'PreToolUse' &&
  out.hookSpecificOutput.permissionDecision === 'deny';

describe('buildGuardrailHooks', () => {
  let root: string;
  let onBlocked: ReturnType<typeof vi.fn<GuardrailOptions['onBlocked']>>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'heimdall-hooks-'));
    fs.mkdirSync(path.join(root, 'src'));
    onBlocked = vi.fn<GuardrailOptions['onBlocked']>();
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const build = (over: Partial<GuardrailOptions> = {}): ((tool: string, input: unknown) => Promise<HookJSONOutput>) => {
    const hooks = buildGuardrailHooks({ workspaceRoot: root, readOnly: false, maxSubagents: 3, onBlocked, ...over });
    const matchers = hooks?.PreToolUse;
    expect(matchers).toHaveLength(1);
    expect(matchers![0].hooks).toHaveLength(1);
    const cb: HookCallback = matchers![0].hooks[0];
    return (tool, input) => cb(preToolUse(tool, input), 'tu1', { signal: new AbortController().signal });
  };

  it('Write outside workspace denied', async () => {
    const call = build();
    const out = await call('Write', { file_path: '/etc/evil', content: 'x' });
    expect(isDeny(out)).toBe(true);
    expect(onBlocked).toHaveBeenCalledWith(expect.objectContaining({ tool: 'Write', input: { file_path: '/etc/evil', content: 'x' } }));
  });

  it('Write inside allowed', async () => {
    const call = build();
    expect(await call('Write', { file_path: path.join(root, 'src', 'a.ts'), content: 'x' })).toEqual({});
    expect(await call('Write', { file_path: 'src/b.ts', content: 'x' })).toEqual({});
    expect(onBlocked).not.toHaveBeenCalled();
  });

  it('WriteTools_IntoDotGit_Denied', async () => {
    fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
    fs.symlinkSync(path.join(root, '.git'), path.join(root, 'innocent'));
    const call = build();
    for (const [tool, input] of [
      ['Write', { file_path: path.join(root, '.git', 'hooks', 'pre-push'), content: 'x' }],
      ['Edit', { file_path: '.git/config', old_string: 'a', new_string: 'b' }],
      ['MultiEdit', { file_path: 'src/../.git/config', edits: [] }],
      ['NotebookEdit', { notebook_path: '.git/x.ipynb', new_source: '' }],
      ['Write', { file_path: 'innocent/hooks/post-checkout', content: 'x' }],
      ['Write', { file_path: '.git', content: 'gitdir: /elsewhere' }],
    ] as const) {
      expect(isDeny(await call(tool, input)), `${tool} ${JSON.stringify(input)}`).toBe(true);
    }
    expect(await call('Write', { file_path: '.gitignore', content: 'x' })).toEqual({});
    expect(await call('Write', { file_path: 'src/.git-notes', content: 'x' })).toEqual({});
  });

  it('Write denied when readOnly', async () => {
    const call = build({ readOnly: true });
    const out = await call('Write', { file_path: path.join(root, 'src', 'a.ts'), content: 'x' });
    expect(isDeny(out)).toBe(true);
    expect(isDeny(await call('Edit', { file_path: path.join(root, 'a.ts'), old_string: 'a', new_string: 'b' }))).toBe(true);
    expect(isDeny(await call('NotebookEdit', { notebook_path: path.join(root, 'n.ipynb'), new_source: '' }))).toBe(true);
    expect(onBlocked).toHaveBeenCalledTimes(3);
  });

  it('Edit and NotebookEdit jailed', async () => {
    const call = build();
    expect(isDeny(await call('Edit', { file_path: '../x.ts', old_string: 'a', new_string: 'b' }))).toBe(true);
    expect(isDeny(await call('NotebookEdit', { notebook_path: '/tmp/n.ipynb', new_source: '' }))).toBe(true);
    expect(await call('NotebookEdit', { notebook_path: path.join(root, 'n.ipynb'), new_source: '' })).toEqual({});
  });

  it('Bash git push denied and onBlocked called', async () => {
    const call = build();
    const out = await call('Bash', { command: 'git push origin main' });
    expect(isDeny(out)).toBe(true);
    if ('hookSpecificOutput' in out && out.hookSpecificOutput?.hookEventName === 'PreToolUse') {
      expect(out.hookSpecificOutput.permissionDecisionReason).toContain('git-push');
    }
    expect(onBlocked).toHaveBeenCalledTimes(1);
    expect(onBlocked).toHaveBeenCalledWith({
      tool: 'Bash',
      reason: expect.stringContaining('git-push'),
      input: { command: 'git push origin main' },
    });
    expect(await call('Bash', { command: 'npm test' })).toEqual({});
  });

  it('4th Agent call denied, first 3 allowed', async () => {
    const call = build();
    expect(await call('Agent', { prompt: 'a' })).toEqual({});
    expect(await call('Task', { prompt: 'b' })).toEqual({});
    expect(await call('Agent', { prompt: 'c' })).toEqual({});
    const out = await call('Agent', { prompt: 'd' });
    expect(out).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Sub-agent limit (3) reached for this run',
      },
    });
    expect(isDeny(await call('Task', { prompt: 'e' }))).toBe(true);
    expect(onBlocked).toHaveBeenCalledTimes(2);
  });

  it('sub-agent counter is per hook instance', async () => {
    const first = build({ maxSubagents: 1 });
    const second = build({ maxSubagents: 1 });
    expect(await first('Agent', {})).toEqual({});
    expect(isDeny(await first('Agent', {}))).toBe(true);
    expect(await second('Agent', {})).toEqual({});
  });

  it('Read of /etc/passwd denied', async () => {
    const call = build();
    expect(isDeny(await call('Read', { file_path: '/etc/passwd' }))).toBe(true);
    expect(await call('Read', { file_path: 'src/a.ts' })).toEqual({});
  });

  it('Glob/Grep jailed only when path is set', async () => {
    const call = build({ readOnly: true });
    expect(await call('Glob', { pattern: '**/*.ts' })).toEqual({});
    expect(await call('Grep', { pattern: 'x' })).toEqual({});
    expect(await call('Grep', { pattern: 'x', path: 'src' })).toEqual({});
    expect(isDeny(await call('Glob', { pattern: '*', path: '/home' }))).toBe(true);
    expect(isDeny(await call('Grep', { pattern: 'x', path: '..' }))).toBe(true);
  });

  it('fails closed on unparseable input for guarded tools', async () => {
    const call = build();
    expect(isDeny(await call('Bash', {}))).toBe(true);
    expect(isDeny(await call('Bash', 'git push'))).toBe(true);
    expect(isDeny(await call('Write', { content: 'x' }))).toBe(true);
    expect(isDeny(await call('Edit', null))).toBe(true);
    expect(isDeny(await call('Read', { file_path: 42 }))).toBe(true);
    expect(isDeny(await call('Grep', { pattern: 'x', path: ['/etc'] }))).toBe(true);
    expect(onBlocked).toHaveBeenCalledTimes(6);
  });

  it('unlisted tools pass through', async () => {
    const call = build({ readOnly: true });
    expect(await call('WebSearch', { query: 'x' })).toEqual({});
    expect(await call('TodoWrite', { todos: [] })).toEqual({});
    expect(onBlocked).not.toHaveBeenCalled();
  });
});
