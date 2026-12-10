// Production Agent Card fetcher (T055; FR-006, R-05, D-014, D-026): HTTPS only, strict IANA + AEN
// address policy, system trust store, URL port. It accepts NO address-policy, CA or port override:
// those exist only in the test-support factory (test/support/testFetchers.ts), which no production
// code imports.
import dns from 'node:dns';
import { createProductionAddressPolicy } from './addressPolicy.js';
import {
  DEFAULT_FETCH_LIMITS,
  fetchAgentCardBody,
  type AddressResolver,
  type FetchedCard,
  type FetchLimits,
  type FetchTarget,
} from './fetchAgentCard.js';

export interface AgentCardFetcher {
  fetch(target: FetchTarget): Promise<FetchedCard>;
}

/** System resolution of every A/AAAA address for a host (used once per fetch). */
export const systemResolver: AddressResolver = async (hostname) => {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

export interface ProductionFetcherOptions {
  /** Address resolution. Every returned address is still validated by the strict policy. */
  readonly resolve?: AddressResolver;
  readonly limits?: Partial<FetchLimits>;
}

export function createProductionFetcher(options: ProductionFetcherOptions = {}): AgentCardFetcher {
  const policy = createProductionAddressPolicy();
  const limits = { ...DEFAULT_FETCH_LIMITS, ...options.limits };
  const resolve = options.resolve ?? systemResolver;
  return {
    fetch: (target) =>
      fetchAgentCardBody(target, {
        scheme: 'https',
        resolve,
        policy,
        forbiddenCode: 'DESTINATION_FORBIDDEN',
        limits,
      }),
  };
}
