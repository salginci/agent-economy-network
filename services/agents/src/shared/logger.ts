// SPDX-License-Identifier: Apache-2.0
// Structured logging with secret redaction (Feature 002 T018; FR-026). Owner credentials, agent
// tokens and keys are never logged; these paths are censored wherever they appear.
import pino, { type DestinationStream, type Logger } from 'pino';
import type { LogLevel } from './config.js';

const SECRET_FIELDS = [
  'authorization',
  'Authorization',
  'token',
  'credential',
  'ownerCredential',
  'AEN_OWNER_CREDENTIAL',
  'privateKey',
  'password',
  'secret',
];

export const REDACT_PATHS: readonly string[] = [
  ...SECRET_FIELDS,
  ...SECRET_FIELDS.map((f) => `*.${f}`),
  'req.headers.authorization',
  'headers.authorization',
  'request.headers.authorization',
];

export interface LoggerOptions {
  readonly level: LogLevel;
  readonly destination?: DestinationStream;
  readonly name?: string;
}

export function createLogger(options: LoggerOptions): Logger {
  const config = {
    level: options.level,
    ...(options.name !== undefined ? { name: options.name } : {}),
    redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' },
  };
  return options.destination === undefined ? pino(config) : pino(config, options.destination);
}
