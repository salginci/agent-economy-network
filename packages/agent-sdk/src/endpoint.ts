// SPDX-License-Identifier: Apache-2.0
// Which URL an agent may be called on (FR-003, FR-004): from the Registry's verified card copy, under the
// Feature 001 interface policy, and only the AEN JSON-RPC path of the verified origin (D-055 §5.6).
import { checkInterfaceUrl } from '@aen/protocol/a2a/interfacePolicy';
import { isProductionLike, type EnvironmentProfile } from '@aen/protocol/profile';
import { normalizeOrigin } from '@aen/protocol/origin/normalize';
import type { AgentPublicProfile } from './registryClient.js';

export interface NetworkProfile {
  readonly profile: EnvironmentProfile;
  readonly localDevelopmentEnabled: boolean;
}

/** The JSON-RPC 1.0 interface from the verified card copy, or null. */
export function selectEndpoint(agent: AgentPublicProfile, options: NetworkProfile): string | null {
  const origin = normalizeOrigin(agent.origin, {
    localDevelopmentEnabled: options.localDevelopmentEnabled && !isProductionLike(options.profile),
  });
  if (!origin.ok) return null;
  const candidate = agent.card.supportedInterfaces.find(
    (i) =>
      i.protocolBinding === 'JSONRPC' &&
      i.protocolVersion === '1.0' &&
      typeof i.url === 'string' &&
      checkInterfaceUrl(i.url, origin.origin),
  );
  return candidate?.url ?? null;
}
