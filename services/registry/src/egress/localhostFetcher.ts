// SPDX-License-Identifier: Apache-2.0
// Local-development Agent Card fetcher (T056; FR-022, R-06, D-014).
// Only `http://localhost[:port]`. Every resolved address must be loopback (127.0.0.0/8 or ::1), the
// connected peer must be loopback, and redirects are never followed, so a fetch can never leave
// loopback. It can only be constructed in an explicitly enabled local or test profile.
import { isProductionLike, type RegistryConfig } from '../config/config.js';
import { createLoopbackOnlyPolicy } from './addressPolicy.js';
import { EgressError } from './errors.js';
import {
  DEFAULT_FETCH_LIMITS,
  fetchAgentCardBody,
  type AddressResolver,
  type FetchLimits,
} from './fetchAgentCard.js';
import { systemResolver, type AgentCardFetcher } from './productionFetcher.js';

export interface LocalhostFetcherOptions {
  readonly resolve?: AddressResolver;
  readonly limits?: Partial<FetchLimits>;
}

/**
 * Every address is still validated by the loopback-only policy; IPv4 is ordered first because the
 * local processes listen on 127.0.0.1 by default, while `localhost` may resolve to ::1 first.
 */
const loopbackResolver: AddressResolver = async (hostname) =>
  [...(await systemResolver(hostname))].sort((a, b) => a.family - b.family);

export function createLocalhostFetcher(
  config: Pick<RegistryConfig, 'profile' | 'localDevelopmentEnabled'>,
  options: LocalhostFetcherOptions = {},
): AgentCardFetcher {
  if (isProductionLike(config.profile) || !config.localDevelopmentEnabled) {
    throw new Error('The localhost fetcher is only available in enabled local or test profiles');
  }
  const policy = createLoopbackOnlyPolicy();
  const limits = { ...DEFAULT_FETCH_LIMITS, ...options.limits };
  return {
    fetch(target) {
      if (target.host !== 'localhost')
        return Promise.reject(new EgressError('LOCALHOST_NOT_LOOPBACK'));
      return fetchAgentCardBody(target, {
        scheme: 'http',
        resolve: options.resolve ?? loopbackResolver,
        policy,
        forbiddenCode: 'LOCALHOST_NOT_LOOPBACK',
        limits,
      });
    },
  };
}
