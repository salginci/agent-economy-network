// SPDX-License-Identifier: Apache-2.0
// Outbound HTTP for every agent call (Feature 002; FR-013, D-014, D-025, D-038): Registry reads, token
// requests, JWKS and A2A JSON-RPC all go through the Feature 001 pinned connector (pinnedRequest).
// - https:// uses the strict production address policy (IANA special-purpose lists plus the D-025
//   deny list) and the system trust store.
// - http:// is allowed only in an enabled local or test profile, only to loopback addresses.
// - Redirects are never followed; time and size are bounded.
// There is no address-policy, CA or port override here; those seams exist only in Registry test
// support, which production code cannot import (T007).
import { isProductionLike, type EnvironmentProfile } from '@aen/protocol/profile';
import {
  createLoopbackOnlyPolicy,
  createProductionAddressPolicy,
} from '@aen/protocol/egress/addressPolicy';
import { EgressError } from '@aen/protocol/egress/errors';
import {
  DEFAULT_FETCH_LIMITS,
  type AddressResolver,
  type FetchLimits,
} from '@aen/protocol/egress/fetchAgentCard';
import {
  pinnedRequest,
  type PinnedRequestInput,
  type PinnedResponse,
} from '@aen/protocol/egress/pinnedRequest';
import { systemResolver } from '@aen/protocol/egress/resolver';

export { EgressError };
export type { PinnedRequestInput as EgressRequest, PinnedResponse as EgressResponse };

export interface Egress {
  request(input: PinnedRequestInput): Promise<PinnedResponse>;
}

export interface EgressOptions {
  readonly profile: EnvironmentProfile;
  readonly localDevelopmentEnabled: boolean;
  readonly limits?: Partial<FetchLimits>;
  /** Observation only (logging, test spies): called before each request with the method and URL. */
  readonly onRequest?: (method: string, url: string) => void;
}

export const AGENT_USER_AGENT = 'AEN-Agent/0.1.0';

/**
 * Loopback resolution for the local profile: every address is still validated by the loopback-only
 * policy; IPv4 is ordered first because the local processes listen on 127.0.0.1 by default
 * (AEN_HTTP_HOST), while `localhost` may resolve to ::1 first.
 */
const loopbackResolver: AddressResolver = async (hostname) =>
  [...(await systemResolver(hostname))].sort((a, b) => a.family - b.family);

export function createEgress(options: EgressOptions): Egress {
  const production = createProductionAddressPolicy();
  const loopback = createLoopbackOnlyPolicy();
  const limits = { ...DEFAULT_FETCH_LIMITS, ...options.limits };
  const localAllowed = options.localDevelopmentEnabled && !isProductionLike(options.profile);
  return {
    request(input) {
      options.onRequest?.(input.method, input.url);
      if (input.url.startsWith('https://')) {
        return pinnedRequest(input, {
          scheme: 'https',
          resolve: systemResolver,
          policy: production,
          forbiddenCode: 'DESTINATION_FORBIDDEN',
          limits,
          userAgent: AGENT_USER_AGENT,
        });
      }
      if (input.url.startsWith('http://') && localAllowed) {
        return pinnedRequest(input, {
          scheme: 'http',
          resolve: loopbackResolver,
          policy: loopback,
          forbiddenCode: 'LOCALHOST_NOT_LOOPBACK',
          limits,
          userAgent: AGENT_USER_AGENT,
        });
      }
      return Promise.reject(new EgressError('DESTINATION_FORBIDDEN'));
    },
  };
}

/** Parses a JSON response body; returns undefined when it is not valid JSON. */
export function jsonBody(response: PinnedResponse): unknown {
  try {
    return JSON.parse(response.body.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}
