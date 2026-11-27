import { spawnSync } from 'node:child_process';

/** Can this machine run bwrap with user namespaces? Heimdall's import of Thor's work needs it. */
export const jailAvailable: boolean = spawnSync('bwrap', ['--unshare-all', '--die-with-parent', '--ro-bind', '/', '/', 'true'], {
  stdio: 'ignore', timeout: 5000,
}).status === 0;

export const JAIL_SKIP_MESSAGE = 'SKIPPED: bwrap with user namespaces is unavailable here; tests that import Thor\'s work need it';
if (!jailAvailable) console.warn(JAIL_SKIP_MESSAGE);
