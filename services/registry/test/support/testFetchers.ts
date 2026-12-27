// SPDX-License-Identifier: Apache-2.0
// TEST-ONLY egress factory (D-026). Exposes the address-policy, extra-CA and port overrides that the
// production fetcher deliberately does not accept, so local loopback TLS fixtures can stand in for
// public HTTPS hosts. Nothing under src/ may import this module (enforced by a unit test).
import type { AddressPolicy } from '../../src/egress/addressPolicy.js';
import {
  DEFAULT_FETCH_LIMITS,
  fetchAgentCardBody,
  type AddressResolver,
  type FetchLimits,
} from '../../src/egress/fetchAgentCard.js';
import type { AgentCardFetcher } from '../../src/egress/productionFetcher.js';

export interface TestHttpsFetcherOptions {
  readonly resolve: AddressResolver;
  readonly addressPolicy: AddressPolicy;
  readonly ca?: string | Buffer;
  readonly connectPortOverride?: number;
  readonly limits?: Partial<FetchLimits>;
}

export function createTestHttpsFetcher(options: TestHttpsFetcherOptions): AgentCardFetcher {
  const limits = { ...DEFAULT_FETCH_LIMITS, ...options.limits };
  return {
    fetch: (target) =>
      fetchAgentCardBody(target, {
        scheme: 'https',
        resolve: options.resolve,
        policy: options.addressPolicy,
        forbiddenCode: 'DESTINATION_FORBIDDEN',
        limits,
        ...(options.ca !== undefined ? { ca: options.ca } : {}),
        ...(options.connectPortOverride !== undefined
          ? { connectPortOverride: options.connectPortOverride }
          : {}),
      }),
  };
}
