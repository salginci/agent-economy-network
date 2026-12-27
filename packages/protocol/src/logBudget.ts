// SPDX-License-Identifier: Apache-2.0
// One log line per request would let anonymous traffic fill the log storage (D-065, D-068).

/** Request log records per minute; the rest are counted and reported once. */
export const REQUEST_LOG_RECORDS_PER_MINUTE = 120;

/** Returns true for a request log record over this minute's budget; reports how many were dropped. */
export function requestLogBudget(
  logger: { info(fields: object, message: string): void },
  perMinute: number = REQUEST_LOG_RECORDS_PER_MINUTE,
): () => boolean {
  let minute = -1;
  let written = 0;
  let suppressed = 0;
  return () => {
    const current = Math.floor(Date.now() / 60_000);
    if (current !== minute) {
      if (suppressed > 0) logger.info({ suppressed }, 'request log records suppressed');
      minute = current;
      written = 0;
      suppressed = 0;
    }
    if (written < perMinute) {
      written++;
      return false;
    }
    suppressed++;
    return true;
  };
}
