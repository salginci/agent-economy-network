// Public keys of callers this receiver has already verified (D-055 specification §10.2; D-065). A held
// key only rejects or prioritizes a request; it never accepts one. Memory only: a restart clears it.
import type { PublicJwk } from '@aen/protocol/agentKeys';

export const DEFAULT_KEY_CACHE = { maxEntries: 1000, ttlMs: 15 * 60 * 1000 } as const;

interface Held {
  readonly keyId: string;
  readonly publicKey: PublicJwk;
  readonly expiresAt: number;
}

export interface KeyCache {
  /** The key held for exactly this caller and key ID, if it has not expired. */
  get(caller: string, keyId: string): PublicJwk | undefined;
  /** Called only after a request was accepted with a freshly read key. */
  put(caller: string, keyId: string, publicKey: PublicJwk): void;
  /** The Registry no longer knows an ACTIVE key for this caller. */
  forget(caller: string): void;
  /** The Registry's ACTIVE key ID for this caller: an entry for any other key ID is stale. */
  keepOnly(caller: string, activeKeyId: string): void;
  size(): number;
}

export function createKeyCache(
  options: { maxEntries?: number; ttlMs?: number } = {},
  monotonicMs: () => number = () => performance.now(),
): KeyCache {
  const { maxEntries = DEFAULT_KEY_CACHE.maxEntries, ttlMs = DEFAULT_KEY_CACHE.ttlMs } = options;
  const entries = new Map<string, Held>(); // least recently used first; one ACTIVE key per caller

  return {
    get(caller, keyId) {
      const held = entries.get(caller);
      if (held === undefined) return undefined;
      if (held.expiresAt <= monotonicMs()) {
        entries.delete(caller);
        return undefined;
      }
      return held.keyId === keyId ? held.publicKey : undefined;
    },
    put(caller, keyId, publicKey) {
      entries.delete(caller);
      entries.set(caller, { keyId, publicKey, expiresAt: monotonicMs() + ttlMs });
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value as string);
    },
    forget(caller) {
      entries.delete(caller);
    },
    keepOnly(caller, activeKeyId) {
      if (entries.get(caller)?.keyId !== activeKeyId) entries.delete(caller);
    },
    size: () => entries.size,
  };
}
