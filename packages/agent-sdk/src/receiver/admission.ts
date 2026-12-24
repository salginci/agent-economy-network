// Receiver admission budgets (D-055 specification §10.3; D-065). Token buckets and in-flight caps that
// bound the Registry lookups a receiver makes. All state is in memory and bounded.

export interface Rate {
  /** Burst size. */
  readonly capacity: number;
  readonly perSecond: number;
}

export interface AdmissionLimits {
  readonly unverifiedPerSource: Rate;
  readonly unverifiedTotal: Rate;
  readonly establishedPerCaller: Rate;
  readonly establishedTotal: Rate;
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
  /** `established` callers have proved possession of a held key; `key` is then the caller's ID. */
  admit(request: { established: boolean; caller: string; source: string }): Admission;
  sizes(): { sources: number; callers: number };
}

export function createAdmissionController(
  limits: AdmissionLimits = DEFAULT_ADMISSION_LIMITS,
  monotonicMs: () => number = () => performance.now(),
): AdmissionController {
  const sources = new Map<string, Bucket>();
  const callers = new Map<string, Bucket>();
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
  const bucketFor = (map: Map<string, Bucket>, key: string, rate: Rate, max: number): Bucket => {
    const bucket = map.get(key) ?? full(rate);
    map.delete(key);
    map.set(key, bucket);
    while (map.size > max) map.delete(map.keys().next().value as string);
    return refill(bucket, rate);
  };

  const wait = (bucket: Bucket, rate: Rate): number =>
    bucket.tokens >= 1 ? 0 : Math.max(1, Math.ceil((1 - bucket.tokens) / rate.perSecond));

  return {
    admit({ established, caller, source }) {
      if (
        inFlight >= limits.maxInFlight ||
        (!established && unverifiedInFlight >= limits.maxUnverifiedInFlight)
      )
        return { ok: false, retryAfterSeconds: 1 };

      const ownRate = established ? limits.establishedPerCaller : limits.unverifiedPerSource;
      const own = established
        ? bucketFor(callers, caller, ownRate, limits.maxCallers)
        : bucketFor(sources, source, ownRate, limits.maxSources);
      const totalRate = established ? limits.establishedTotal : limits.unverifiedTotal;
      const total = refill(established ? establishedTotal : unverifiedTotal, totalRate);
      // Both or neither: a refusal spends nothing, and one source over its limit leaves the total alone.
      const retryAfterSeconds = Math.max(wait(own, ownRate), wait(total, totalRate));
      if (retryAfterSeconds > 0) return { ok: false, retryAfterSeconds };
      own.tokens -= 1;
      total.tokens -= 1;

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
