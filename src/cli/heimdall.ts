#!/usr/bin/env node
// The heimdall command line: Urd's Well cards, with or without the server running.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ConfigError } from '../config/config.ts';
import { CardInvalid } from '../well/cardStore.ts';
import { UsageError, WELL_USAGE, well } from './well.ts';
import type { CliIo } from './well.ts';

export { repoFromRemote } from './well.ts';

const USAGE = ['Usage:', ...WELL_USAGE.map((l) => `  ${l}`)].join('\n');

/** Runs one command and returns its exit code: 0 ok, 2 invalid input, 1 anything else. Prints messages only, never stacks. */
export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const [group, ...rest] = argv;
  try {
    if (group !== 'well') throw new UsageError(`unknown command: ${group ?? '(none)'}`);
    return await well(rest, io);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // parseArgs rejects unknown or malformed options with these codes.
    const code = (e as { code?: string }).code;
    if (e instanceof UsageError || code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE'
      || code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
      io.err(`${msg}\n${USAGE}`);
      return 2;
    }
    if (e instanceof ConfigError || e instanceof CardInvalid) {
      io.err(msg);
      return 2;
    }
    io.err(`error: ${msg}`);
    return 1;
  }
}

// Compare real paths: `npm link` runs this file through a symlink, and Node resolves the symlink for import.meta.url only.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const code = await runCli(process.argv.slice(2), {
    env: process.env, cwd: process.cwd(),
    out: (s) => process.stdout.write(`${s}\n`), err: (s) => process.stderr.write(`${s}\n`),
  });
  process.exitCode = code;
}
