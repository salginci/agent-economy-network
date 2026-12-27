// SPDX-License-Identifier: Apache-2.0
// Shared CLI plumbing (Feature 002; contracts/cli.md). Commands are functions of (argv, io) that
// return an exit code, so tests run them in-process and the entry files run them as processes.
// Exit codes: 0 success, 1 refused or failed, 2 usage error. Secrets are never printed.
import { ConfigError, type Env } from '../shared/config.js';
import { CommandFailure, UsageError } from '../shared/process.js';

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly shellEnv?: Env;
}

export const processIo: CliIo = {
  stdout: (t) => process.stdout.write(t.endsWith('\n') ? t : `${t}\n`),
  stderr: (t) => process.stderr.write(t.endsWith('\n') ? t : `${t}\n`),
};

export interface ParsedArgs {
  readonly positional: string[];
  readonly flags: Map<string, string | true>;
}

/** Parses `--flag value` and boolean `--flag` options; unknown flags are usage errors. */
export function parseArgs(
  args: readonly string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[] = [],
): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const name = a.slice(2);
    if (booleanFlags.includes(name)) flags.set(name, true);
    else if (valueFlags.includes(name)) {
      const v = args[i + 1];
      if (v === undefined) throw new UsageError(`--${name} requires a value`);
      flags.set(name, v);
      i++;
    } else throw new UsageError(`unknown option --${name}`);
  }
  return { positional, flags };
}

export function requireFlag(parsed: ParsedArgs, name: string): string {
  const v = parsed.flags.get(name);
  if (typeof v !== 'string' || v === '') throw new UsageError(`--${name} is required`);
  return v;
}

/** Runs a command body and maps errors to exit codes with a bounded message. */
export async function runCli(name: string, io: CliIo, body: () => Promise<void>): Promise<number> {
  try {
    await body();
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      io.stderr(`${name}: ${error.message}`);
      return error.exitCode;
    }
    if (error instanceof UsageError) {
      io.stderr(`${name}: ${error.message}`);
      return 2;
    }
    if (error instanceof CommandFailure) {
      io.stderr(`${name}: ${error.message}`);
      return 1;
    }
    // Only the error's class and code: messages can carry configuration values.
    const code = (error as { code?: unknown } | null)?.code;
    const unreachable = code === 'CONNECT_FAILED' || code === 'TIMEOUT';
    io.stderr(
      `${name}: failed (${error instanceof Error ? error.name : 'Error'}` +
        `${typeof code === 'string' ? ` ${code}` : ''})` +
        `${unreachable ? '. Check that the Registry and agents are running and that the configured URLs are right' : ''}`,
    );
    return 1;
  }
}
