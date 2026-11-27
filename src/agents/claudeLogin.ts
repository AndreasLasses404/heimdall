import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Whether the owner's Claude Code login is on disk (Linux stores it in ~/.claude/.credentials.json),
 * which subscription-mode agents authenticate with. A local file check: no model call, no network.
 */
export function claudeLoginPresent(home: string = homedir()): boolean {
  try {
    return statSync(join(home, '.claude', '.credentials.json')).isFile();
  } catch {
    return false;
  }
}
