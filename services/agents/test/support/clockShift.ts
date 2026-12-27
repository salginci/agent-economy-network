// SPDX-License-Identifier: Apache-2.0
// Test-only clock shift for child processes (T060). Loaded ONLY by tests through
// `node --import <this file>`, never by production entry points. Shifts Date by the number of
// milliseconds written in the file named by TEST_CLOCK_OFFSET_FILE (re-read at most every 50 ms).
import { readFileSync } from 'node:fs';

const file = process.env['TEST_CLOCK_OFFSET_FILE'];
if (file !== undefined) {
  const RealDate = Date;
  let cached = 0;
  let readAt = 0;
  const offset = (): number => {
    const now = RealDate.now();
    if (now - readAt > 50) {
      readAt = now;
      try {
        cached = Number(readFileSync(file, 'utf8').trim()) || 0;
      } catch {
        cached = 0;
      }
    }
    return cached;
  };
  class ShiftedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + offset());
      else super(...(args as [string]));
    }
    static override now(): number {
      return RealDate.now() + offset();
    }
  }
  globalThis.Date = ShiftedDate as DateConstructor;
}
