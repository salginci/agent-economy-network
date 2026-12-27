// SPDX-License-Identifier: Apache-2.0
// Receiver admission budgets (D-055 specification §10.3; D-065, D-068). Token buckets and in-flight caps
// that bound the Registry lookups a receiver makes. All state is in memory and bounded.
//
// Fairness (D-068): each shared budget keeps a reserve that only light users may draw from. Every key (an
// owner group of verified callers, or a source address of unverified ones) has a small priority
// allowance. While it lasts, a request may use the whole shared budget; after that, only the part above
// the reserve. So busy keys cannot empty the budget for quiet ones.

export interface Rate {
  /** Burst size. */
  readonly capacity: number;
  readonly perSecond: number;
}

export interface AdmissionLimits {
  readonly unverifiedPerSource: Rate;
  readonly unverifiedTotal: Rate;
  /** Per owner group: all agents of one owner share it. */
  readonly establishedPerCaller: Rate;
  readonly establishedTotal: Rate;
  /** Allowance per key during which the reserve may be used. */
  readonly unverifiedPriority: Rate;
  readonly establishedPriority: Rate;
  /** Share of each total burst kept for requests with priority allowance left, from 0 to 1. */
  readonly reserve: number;
  readonly maxUnverifiedInFlight: number;
  readonly maxInFlight: number;
  readonly maxSources: number;
  readonly maxCallers: number;
}

export const DEFAULT_ADMISSION_LIMITS: AdmissionLimits = {
  unverifiedPerSource: { capacity: 10, perSecond: 2 },
  unverifiedTotal: { capacity: 20, perSecond: 4 },
  establishedPerCaller: { capacity: 10, perSecond: 2 },
  establishedTotal: { capacity: 40, perSecond: 14 },
  unverifiedPriority: { capacity: 2, perSecond: 1 / 30 },
  establishedPriority: { capacity: 6, perSecond: 0.2 },
  reserve: 0.5,
  maxUnverifiedInFlight: 8,
  maxInFlight: 16,
  maxSources: 10_000,
  maxCallers: 1000,
};

interface Bucket {
  tokens: number;
  at: number;
}

export type Admission =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly retryAfterSeconds: number };

export interface AdmissionController {
  /**
   * `established` callers have proved possession of a held key; `caller` is then their owner group.
   * Otherwise `source` is the key.
   */
  admit(request: { established: boolean; caller: string; source: string }): Admission;
  sizes(): { sources: number; callers: number };
}

export function createAdmissionController(
  limits: AdmissionLimits = DEFAULT_ADMISSION_LIMITS,
  monotonicMs: () => number = () => performance.now(),
): AdmissionController {
  interface Entry {
    readonly own: Bucket;
    readonly priority: Bucket;
  }
  const sources = new Map<string, Entry>();
  const callers = new Map<string, Entry>();
  const full = (rate: Rate): Bucket => ({ tokens: rate.capacity, at: monotonicMs() });
  const unverifiedTotal = full(limits.unverifiedTotal);
  const establishedTotal = full(limits.establishedTotal);
  let unverifiedInFlight = 0;
  let inFlight = 0;

  const refill = (bucket: Bucket, rate: Rate): Bucket => {
    const now = monotonicMs();
    const gained = (Math.max(0, now - bucket.at) / 1000) * rate.perSecond;
    bucket.tokens = Math.min(rate.capacity, bucket.tokens + gained);
    bucket.at = now;
    return bucket;
  };

  /** Least recently used entries are dropped, so the map never exceeds `max`. */
  const entryFor = (
    map: Map<string, Entry>,
    key: string,
    own: Rate,
    priority: Rate,
    max: number,
  ): Entry => {
    const entry = map.get(key) ?? { own: full(own), priority: full(priority) };
    map.delete(key);
    map.set(key, entry);
    while (map.size > max) map.delete(map.keys().next().value as string);
    refill(entry.own, own);
    refill(entry.priority, priority);
    return entry;
  };

  /** Seconds until `bucket` can give a token and still hold `floor`. */
  const wait = (bucket: Bucket, rate: Rate, floor = 0): number => {
    const needed = floor + 1 - bucket.tokens;
    return needed <= 1e-9 ? 0 : Math.max(1, Math.ceil(needed / rate.perSecond));
  };

  return {
    admit({ established, caller, source }) {
      if (
        inFlight >= limits.maxInFlight ||
        (!established && unverifiedInFlight >= limits.maxUnverifiedInFlight)
      )
        return { ok: false, retryAfterSeconds: 1 };

      const ownRate = established ? limits.establishedPerCaller : limits.unverifiedPerSource;
      const priorityRate = established ? limits.establishedPriority : limits.unverifiedPriority;
      const { own, priority } = established
        ? entryFor(callers, caller, ownRate, priorityRate, limits.maxCallers)
        : entryFor(sources, source, ownRate, priorityRate, limits.maxSources);
      const totalRate = established ? limits.establishedTotal : limits.unverifiedTotal;
      const total = refill(established ? establishedTotal : unverifiedTotal, totalRate);
      const floor = priority.tokens >= 1 ? 0 : Math.floor(totalRate.capacity * limits.reserve);
      // All or nothing: a refusal spends nothing, and one key over its limit leaves the total alone.
      const retryAfterSeconds = Math.max(wait(own, ownRate), wait(total, totalRate, floor));
      if (retryAfterSeconds > 0) return { ok: false, retryAfterSeconds };
      own.tokens -= 1;
      total.tokens -= 1;
      if (priority.tokens >= 1) priority.tokens -= 1;

      inFlight++;
      if (!established) unverifiedInFlight++;
      let released = false;
      return {
        ok: true,
        release: () => {
          if (released) return;
          released = true;
          inFlight--;
          if (!established) unverifiedInFlight--;
        },
      };
    },
    sizes: () => ({ sources: sources.size, callers: callers.size }),
  };
}
