import fs from 'node:fs';
import path from 'node:path';

const isErrno = (e: unknown, code: string): boolean =>
  typeof e === 'object' && e !== null && (e as { code?: unknown }).code === code;

// Resolves `abs` the way the OS would: component by component, following
// symlinks as they are met (so `link/..` is the parent of the link's target,
// not of the link). Components past the deepest existing ancestor are appended
// as-is. Returns null when the answer cannot be trusted: a dangling symlink,
// `..` inside the non-existent tail, or any error other than ENOENT.
function resolveLikeOs(abs: string): string | null {
  const parts = abs.split(path.sep).filter((p) => p !== '' && p !== '.');
  let current = path.parse(abs).root;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === '..') {
      current = path.dirname(current);
      continue;
    }
    const next = path.join(current, part);
    try {
      current = fs.realpathSync(next);
    } catch (e) {
      if (!isErrno(e, 'ENOENT')) return null;
      try {
        fs.lstatSync(next);
        return null; // the entry exists but does not resolve: dangling symlink
      } catch (e2) {
        if (!isErrno(e2, 'ENOENT')) return null;
      }
      const tail = parts.slice(i);
      if (tail.includes('..')) return null;
      return path.join(current, ...tail);
    }
  }
  return current;
}

export function isInside(root: string, target: string): boolean {
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(path.resolve(root));
  } catch {
    return false;
  }
  // Deliberately not path.resolve/join for the target: those collapse `..`
  // lexically, before symlinks are followed.
  const abs = path.isAbsolute(target) ? target : `${realRoot}${path.sep}${target}`;
  const resolved = resolveLikeOs(abs);
  if (resolved === null) return false;
  const rel = path.relative(realRoot, resolved);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
