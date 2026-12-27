// SPDX-License-Identifier: Apache-2.0
// Captures a component's structured logs in memory (for secret sweeps and assertions).
import { Writable } from 'node:stream';
import type { Logger } from 'pino';
import { createLogger } from '../../src/shared/logger.js';

export interface CapturedLogger {
  readonly logger: Logger;
  text(): string;
}

export function captureLogger(level: 'info' | 'debug' = 'info'): CapturedLogger {
  const chunks: string[] = [];
  const logger = createLogger({
    level,
    destination: new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    }),
  });
  return { logger, text: () => chunks.join('') };
}
