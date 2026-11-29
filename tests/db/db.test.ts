import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../src/db/db.ts';

const DB_MODULE = fileURLToPath(new URL('../../src/db/db.ts', import.meta.url));
const insertCard = (id: string, taskId: string | null = null) =>
  `INSERT INTO cards (id, repo, title, notes, position, origin, task_id, created_at, updated_at)
   VALUES ('${id}', 'o/r', 't', '', 1, 'ui', ${taskId === null ? 'NULL' : `'${taskId}'`}, 'now', 'now')`;

describe('openDb', () => {
  let dir: string | undefined;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it('migration creates cards with a unique task_id', () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-db-'));
    const db = openDb(join(dir, 'h.db'));
    db.exec(insertCard('a', 't1'));
    db.exec(insertCard('b'));
    db.exec(insertCard('c'));
    expect(() => db.exec(insertCard('d', 't1'))).toThrow(/UNIQUE/);
  });

  it('a second process waits for the write lock instead of SQLITE_BUSY', async () => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-db-'));
    const file = join(dir, 'h.db');
    openDb(file).close();
    const script = `
      import { openDb } from ${JSON.stringify(DB_MODULE)};
      const db = openDb(${JSON.stringify(file)});
      db.exec('BEGIN IMMEDIATE');
      db.exec(${JSON.stringify(insertCard('child'))});
      console.log('locked');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
      db.exec('COMMIT');
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise<number | null>((r) => child.on('exit', r));
    await new Promise<void>((r) => child.stdout.on('data', (d: Buffer) => { if (d.toString().includes('locked')) r(); }));
    const db = openDb(file);
    // Monotonic clock: WSL's wall clock can jump backwards during a run.
    const t0 = performance.now();
    db.exec(insertCard('parent'));
    expect(performance.now() - t0).toBeGreaterThanOrEqual(100);
    expect(await exited).toBe(0);
    const ids = (db.prepare('SELECT id FROM cards ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toEqual(['child', 'parent']);
  });
});
