// SPDX-License-Identifier: Apache-2.0
// Bounded recording of refusals (D-065). At most `perMinute` refusals are stored individually; the rest
// are counted by reason and stored as one summary per minute. Reasons come from a fixed set, so the
// counters cannot grow with attacker input.

export const DEFAULT_REFUSAL_EVENTS_PER_MINUTE = 60;

export interface RefusalSummary {
  readonly count: number;
  readonly byReason: Readonly<Record<string, number>>;
}

export interface RefusalRecorder {
  /** Stores the refusal with `write`, or only counts it once this minute's limit is reached. */
  record(reason: string, write: () => void): void;
  /** Writes any pending summary and stops the timer. */
  close(): void;
}

export function createRefusalRecorder(options: {
  readonly writeSummary: (summary: RefusalSummary) => void;
  readonly perMinute?: number;
  readonly now?: () => number;
}): RefusalRecorder {
  const { writeSummary, perMinute = DEFAULT_REFUSAL_EVENTS_PER_MINUTE, now = Date.now } = options;
  let minute = -1;
  let stored = 0;
  let suppressed: Record<string, number> = {};
  let timer: NodeJS.Timeout | undefined;

  const flush = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const byReason = suppressed;
    const count = Object.values(byReason).reduce((a, b) => a + b, 0);
    if (count === 0) return;
    suppressed = {};
    try {
      writeSummary({ count, byReason });
    } catch {
      // The store is unavailable or closed: the counts are lost, which is better than failing a timer.
    }
  };

  return {
    record(reason, write) {
      const current = Math.floor(now() / 60_000);
      if (current !== minute) {
        flush();
        minute = current;
        stored = 0;
      }
      if (stored < perMinute) {
        stored++;
        write();
        return;
      }
      suppressed[reason] = (suppressed[reason] ?? 0) + 1;
      timer ??= setTimeout(flush, 60_000 - (now() % 60_000)).unref();
    },
    close: flush,
  };
}
