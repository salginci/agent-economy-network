// SPDX-License-Identifier: Apache-2.0
// Errors and secret values shared by every AEN agent.
import { inspect } from 'node:util';

export class ConfigError extends Error {
  /** 1: refused (invalid configuration); 2: usage error (contracts/cli.md exit codes). */
  public readonly exitCode: 1 | 2;

  public constructor(message: string, exitCode: 1 | 2 = 1) {
    super(message);
    this.name = 'ConfigError';
    this.exitCode = exitCode;
  }
}

/** Holds a secret value; every conversion except reveal() yields a redaction marker. */
export class Secret {
  readonly #value: string;

  public constructor(value: string) {
    this.#value = value;
  }

  public reveal(): string {
    return this.#value;
  }

  public toString(): string {
    return '[REDACTED]';
  }

  public toJSON(): string {
    return '[REDACTED]';
  }

  public [inspect.custom](): string {
    return '[REDACTED]';
  }
}
