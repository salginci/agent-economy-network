// SPDX-License-Identifier: Apache-2.0
// Pino logger with redaction (T024; FR-012, R-14, D-018).
// Redacts authorization headers, tokens, challenge values, raw bodies, DNS TXT contents and resolved
// addresses wherever they appear at the top level or one level deep. Callers should still avoid
// logging such data; redaction is the safety net.
import pino, { type DestinationStream, type Logger } from 'pino';

export const REDACTED = '[REDACTED]';

const SENSITIVE_KEYS = [
  'authorization',
  'cookie',
  'set-cookie',
  'token',
  'accessToken',
  'idToken',
  'jwt',
  'password',
  'secret',
  'challengeValue',
  'recordValue',
  'txtValue',
  'txtRecords',
  'replaySecret',
  'ciphertext',
  'body',
  'rawBody',
  'responseBody',
  'requestBody',
  'resolvedAddress',
  'resolvedAddresses',
  'remoteAddress',
  'address',
] as const;

/** Redaction paths: each sensitive key at the top level, one level deep, and in request headers. */
export const REDACT_PATHS: readonly string[] = [
  ...SENSITIVE_KEYS.map((k) => (k.includes('-') ? `["${k}"]` : k)),
  ...SENSITIVE_KEYS.map((k) => (k.includes('-') ? `*["${k}"]` : `*.${k}`)),
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["proxy-authorization"]',
  'headers.authorization',
  'headers.cookie',
  // PostgreSQL error fields that can echo row values or SQL into server logs.
  'err.detail',
  'err.where',
  'err.internalQuery',
  'err.parameters',
  'err.query',
];

export interface LoggerOptions {
  readonly level?: string;
  readonly destination?: DestinationStream;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  return pino(
    {
      level: options.level ?? 'info',
      redact: { paths: [...REDACT_PATHS], censor: REDACTED },
      base: { service: 'aen-registry' },
      serializers: {
        err: pino.stdSerializers.err,
        req(req: { method?: string; url?: string; id?: unknown }) {
          // Never log headers, bodies or query strings of requests.
          return { id: req.id, method: req.method, path: req.url?.split('?')[0] };
        },
        res(res: { statusCode?: number }) {
          return { statusCode: res.statusCode };
        },
      },
    },
    options.destination,
  );
}
