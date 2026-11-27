import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeLoginPresent } from '../../src/agents/claudeLogin.ts';

describe('claudeLoginPresent', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'heimdall-login-')); });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('is false without a Claude Code credentials file', () => {
    expect(claudeLoginPresent(home)).toBe(false);
    mkdirSync(join(home, '.claude'));
    expect(claudeLoginPresent(home)).toBe(false);
  });

  it('is true once ~/.claude/.credentials.json exists', () => {
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', '.credentials.json'), '{}');
    expect(claudeLoginPresent(home)).toBe(true);
  });

  it('is false when the credentials path is not a regular file', () => {
    mkdirSync(join(home, '.claude', '.credentials.json'), { recursive: true });
    expect(claudeLoginPresent(home)).toBe(false);
  });
});
