// SPDX-License-Identifier: Apache-2.0
// The operator-settable resource limits (D-066). Each has a default and a fixed accepted range, so no
// setting can make receiver state or log volume unbounded. All apply to one receiver instance.
import { ConfigError } from '../errors.js';

export const LIMITS = {
  maxCachedCallers: {
    env: 'AEN_RECEIVER_MAX_CACHED_CALLERS',
    default: 1000,
    min: 1,
    max: 10_000,
  },
  cacheIdleSeconds: {
    env: 'AEN_RECEIVER_CACHE_IDLE_SECONDS',
    default: 900,
    min: 60,
    max: 3600,
  },
  maxSourceAddresses: {
    env: 'AEN_RECEIVER_MAX_SOURCES',
    default: 10_000,
    min: 1,
    max: 100_000,
  },
  callsPerOwnerPerSecond: {
    env: 'AEN_RECEIVER_OWNER_CALLS_PER_SECOND',
    default: 2,
    min: 1,
    max: 14,
  },
  reservePercent: {
    env: 'AEN_RECEIVER_RESERVE_PERCENT',
    default: 50,
    min: 0,
    max: 80,
  },
  logRecordsPerMinute: {
    env: 'AEN_HTTP_LOG_RECORDS_PER_MINUTE',
    default: 120,
    min: 1,
    max: 6000,
  },
} as const;

export type LimitName = keyof typeof LIMITS;
export type ReceiverLimits = Readonly<Record<Exclude<LimitName, 'logRecordsPerMinute'>, number>>;

function check(name: LimitName, value: number): number {
  const { env, min, max } = LIMITS[name];
  if (!Number.isInteger(value) || value < min || value > max)
    throw new ConfigError(`${env} must be a whole number from ${min} to ${max}`);
  return value;
}

/** A setting as text: unset or empty means the default. */
export function parseLimit(name: LimitName, raw: string | undefined): number {
  const text = raw?.trim();
  if (text === undefined || text === '') return LIMITS[name].default;
  return check(name, /^\d+$/.test(text) ? Number(text) : Number.NaN);
}

export function resolveReceiverLimits(given: Partial<ReceiverLimits> = {}): ReceiverLimits {
  const pick = (name: keyof ReceiverLimits) => check(name, given[name] ?? LIMITS[name].default);
  return {
    maxCachedCallers: pick('maxCachedCallers'),
    cacheIdleSeconds: pick('cacheIdleSeconds'),
    maxSourceAddresses: pick('maxSourceAddresses'),
    callsPerOwnerPerSecond: pick('callsPerOwnerPerSecond'),
    reservePercent: pick('reservePercent'),
  };
}

/** The receiver limits from `KEY=value` settings. */
export const receiverLimitsFrom = (read: (name: string) => string | undefined): ReceiverLimits => ({
  maxCachedCallers: parseLimit('maxCachedCallers', read(LIMITS.maxCachedCallers.env)),
  cacheIdleSeconds: parseLimit('cacheIdleSeconds', read(LIMITS.cacheIdleSeconds.env)),
  maxSourceAddresses: parseLimit('maxSourceAddresses', read(LIMITS.maxSourceAddresses.env)),
  callsPerOwnerPerSecond: parseLimit(
    'callsPerOwnerPerSecond',
    read(LIMITS.callsPerOwnerPerSecond.env),
  ),
  reservePercent: parseLimit('reservePercent', read(LIMITS.reservePercent.env)),
});
