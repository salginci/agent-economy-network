// SPDX-License-Identifier: Apache-2.0
// Process entry helpers (Feature 002): consistent exit codes and messages for the long-running
// processes and the CLIs (contracts/cli.md: 0 success, 1 refused or failed, 2 usage error).
// Messages never contain configuration values or secrets.
import { ConfigError } from './config.js';

export class UsageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export class CommandFailure extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'CommandFailure';
  }
}

export function exitCodeFor(error: unknown): 1 | 2 {
  if (error instanceof ConfigError) return error.exitCode;
  if (error instanceof UsageError) return 2;
  return 1;
}

/** Runs a command; prints a bounded error and sets the exit code on failure. */
export async function runCommand(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    const known =
      error instanceof ConfigError ||
      error instanceof UsageError ||
      error instanceof CommandFailure;
    const message =
      known || error instanceof Error ? (error as Error).message : 'unexpected failure';
    process.stderr.write(
      `${name}: ${known ? message : `failed (${(error as Error).name ?? 'Error'}): ${message}`}\n`,
    );
    process.exitCode = exitCodeFor(error);
  }
}

/** Closes resources once on SIGINT or SIGTERM. */
export function onShutdown(close: () => Promise<void>): void {
  let closing = false;
  const handler = (): void => {
    if (closing) return;
    closing = true;
    void close().finally(() => process.exit(0));
  };
  process.once('SIGINT', handler);
  process.once('SIGTERM', handler);
}
