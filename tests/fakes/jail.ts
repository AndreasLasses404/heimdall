import { spawnSync } from 'node:child_process';
import { git } from '../../src/workspace/git.ts';
import type { BundleExporter } from '../../src/workspace/jail.ts';

// HEIMDALL_TEST_NO_JAIL=1 forces the jail off, to show the tests that need no jail still run without it.
const forcedOff = process.env.HEIMDALL_TEST_NO_JAIL === '1';

/** Can this machine run bwrap with user namespaces? Heimdall's real import of Eitri's work needs it. */
export const jailAvailable: boolean = !forcedOff && spawnSync('bwrap', ['--unshare-all', '--die-with-parent', '--ro-bind', '/', '/', 'true'], {
  stdio: 'ignore', timeout: 5000,
}).status === 0;

export const JAIL_SKIP_MESSAGE = 'SKIPPED: bwrap with user namespaces is unavailable here (or HEIMDALL_TEST_NO_JAIL=1); the jail-dependent tests do not run';
if (!jailAvailable) process.stderr.write(`\n${JAIL_SKIP_MESSAGE}\n`);

/**
 * Test-only stand-in for the jailed exporter: plain, UNJAILED `git bundle create`. For tests about the import
 * flow, not its security; those use the real exportBundle and skip without the jail.
 */
export const unjailedExportBundle: BundleExporter = async (repo, outFile) => {
  await git(repo, ['bundle', 'create', '-q', outFile, 'HEAD']);
};
