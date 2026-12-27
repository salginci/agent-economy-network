// SPDX-License-Identifier: Apache-2.0
// DNS TXT ownership proof (T057; FR-016, R-07).
// A fresh resolver is created for every attempt (no in-process caching). Each TXT record's
// character-strings are joined, hashed with SHA-256 and compared in constant time with the stored
// challenge hash. Resolvers are AEN-configured, never caller-supplied, so there is no SSRF path.
import { timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import { hashChallengeValue } from '../domain/challenges/issue.js';

export type TxtResolve = (name: string) => Promise<string[][]>;

export type TxtVerification =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: 'DNS_RECORD_NOT_FOUND' | 'DNS_VALUE_MISMATCH' | 'DNS_LOOKUP_FAILED';
    };

export interface DnsResolverOptions {
  readonly servers?: readonly string[];
  readonly timeoutMs?: number;
  readonly tries?: number;
  /** Test seam: creates the per-attempt resolver. */
  readonly resolverFactory?: () => Pick<dns.promises.Resolver, 'resolveTxt' | 'setServers'>;
}

/** Returns a TXT resolve function that uses a brand-new resolver for every call. */
export function createDnsTxtResolve(options: DnsResolverOptions = {}): TxtResolve {
  const factory =
    options.resolverFactory ??
    (() =>
      new dns.promises.Resolver({
        timeout: options.timeoutMs ?? 3_000,
        tries: options.tries ?? 2,
      }));
  return async (name) => {
    const resolver = factory();
    if (options.servers && options.servers.length > 0) resolver.setServers([...options.servers]);
    return resolver.resolveTxt(name);
  };
}

const NOT_FOUND_CODES = new Set(['ENODATA', 'ENOTFOUND', 'NXDOMAIN']);

export async function verifyTxtChallenge(
  resolveTxt: TxtResolve,
  recordName: string,
  expectedHash: Buffer,
): Promise<TxtVerification> {
  let records: string[][];
  try {
    records = await resolveTxt(recordName);
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    return {
      ok: false,
      code: NOT_FOUND_CODES.has(code) ? 'DNS_RECORD_NOT_FOUND' : 'DNS_LOOKUP_FAILED',
    };
  }
  if (records.length === 0) return { ok: false, code: 'DNS_RECORD_NOT_FOUND' };
  let matched = false;
  for (const record of records) {
    const digest = hashChallengeValue(record.join(''));
    // Evaluate every record (no early exit) to keep timing independent of position.
    if (digest.length === expectedHash.length && timingSafeEqual(digest, expectedHash))
      matched = true;
  }
  return matched ? { ok: true } : { ok: false, code: 'DNS_VALUE_MISMATCH' };
}
