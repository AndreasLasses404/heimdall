import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInside } from '../../src/guardrails/pathJail.ts';

describe('isInside', () => {
  let base: string;
  let root: string;
  let outside: string;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'heimdall-jail-'));
    root = path.join(base, 'ws');
    outside = path.join(base, 'outside');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(outside);
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('inside', () => {
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), '');
    expect(isInside(root, path.join(root, 'src', 'a.ts'))).toBe(true);
    expect(isInside(root, 'src/a.ts')).toBe(true);
    expect(isInside(root, root)).toBe(true);
  });

  it('parent escape via ..', () => {
    expect(isInside(root, path.join(root, '..', 'outside', 'x'))).toBe(false);
    expect(isInside(root, '../outside/x')).toBe(false);
    expect(isInside(root, 'src/../../outside')).toBe(false);
  });

  it('absolute outside', () => {
    expect(isInside(root, '/etc/passwd')).toBe(false);
    expect(isInside(root, outside)).toBe(false);
  });

  it('sibling with common prefix is outside', () => {
    fs.mkdirSync(`${root}-evil`);
    expect(isInside(root, `${root}-evil/x`)).toBe(false);
  });

  it('symlink in workspace pointing outside → false', () => {
    fs.symlinkSync(outside, path.join(root, 'link'));
    expect(isInside(root, path.join(root, 'link'))).toBe(false);
    expect(isInside(root, path.join(root, 'link', 'new.txt'))).toBe(false);
  });

  it('dangling symlink in workspace pointing outside → false', () => {
    fs.symlinkSync(path.join(outside, 'nope.txt'), path.join(root, 'dangling'));
    expect(isInside(root, path.join(root, 'dangling'))).toBe(false);
  });

  it('.. after a symlink follows the link target, not the lexical parent', () => {
    fs.mkdirSync(path.join(outside, 'deep'));
    fs.symlinkSync(path.join(outside, 'deep'), path.join(root, 'link'));
    // lexically this is <root>/x, but the OS resolves it to <outside>/x
    expect(isInside(root, path.join(root, 'link') + '/../x')).toBe(false);
    expect(isInside(root, 'link/../x')).toBe(false);
  });

  it('symlink inside workspace pointing inside → true', () => {
    fs.symlinkSync(path.join(root, 'src'), path.join(root, 'srclink'));
    expect(isInside(root, path.join(root, 'srclink', 'b.ts'))).toBe(true);
  });

  it('workspace root reached through a symlink is still inside', () => {
    const rootLink = path.join(base, 'wslink');
    fs.symlinkSync(root, rootLink);
    expect(isInside(rootLink, path.join(root, 'src', 'x.ts'))).toBe(true);
    expect(isInside(root, path.join(rootLink, 'src', 'x.ts'))).toBe(true);
  });

  it('new file in existing subdir → true', () => {
    expect(isInside(root, path.join(root, 'src', 'new.ts'))).toBe(true);
    expect(isInside(root, path.join(root, 'src', 'deep', 'er', 'new.ts'))).toBe(true);
  });

  it('name starting with .. is inside', () => {
    expect(isInside(root, path.join(root, '..foo'))).toBe(true);
  });

  it('nonexistent root → false (fail closed)', () => {
    expect(isInside(path.join(base, 'missing'), path.join(base, 'missing', 'x'))).toBe(false);
  });
});
