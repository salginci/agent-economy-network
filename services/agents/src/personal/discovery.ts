// Counterpart discovery and validation (Feature 002 T031; FR-001–FR-005, C-003, D-043).
// 1. Discovery through the Registry by the negotiation skill (only ACTIVE agents are listed).
// 2. The agent's own ID is never a counterpart (no self-negotiation).
// 3. A fresh ACTIVE check through the public profile (FR-002).
// 4. Endpoint selection from the Registry's verified card copy (FR-003, FR-004): a JSON-RPC interface
//    with protocolVersion "1.0" that passes the Feature 001 interface policy for the verified origin.
//    The live Agent Card is never fetched (C-003), and no URL from a payload is ever used (FR-005).
import { checkInterfaceUrl } from '@aen/registry/a2a/interfacePolicy';
import { normalizeOrigin } from '@aen/registry/origin/normalize';
import { isProductionLike, type EnvironmentProfile } from '@aen/registry/config/config';
import { appendEvent } from '../shared/events.js';
import { NEGOTIATION_SKILL_ID } from '../shared/negotiation/contract.js';
import type {
  AgentPublicProfile,
  RegistryClient,
  RegistryFailure,
} from '../shared/registryClient.js';
import type { AgentStore } from '../shared/store/sqlite.js';

export interface Counterpart {
  readonly agentId: string;
  readonly origin: string;
  readonly endpointUrl: string;
  readonly ownershipTruthLabel: 'LIVE' | 'SIMULATED';
}

export type DiscoveryFailure = 'NO_COUNTERPART_FOUND' | RegistryFailure;
export type DiscoveryResult =
  | { readonly ok: true; readonly counterpart: Counterpart }
  | { readonly ok: false; readonly reason: DiscoveryFailure };

export interface DiscoveryDeps {
  readonly registry: RegistryClient;
  readonly store: AgentStore;
  readonly selfAgentId: string;
  readonly profile: EnvironmentProfile;
  readonly localDevelopmentEnabled: boolean;
}

export type RejectionReason = 'SELF_NEGOTIATION_REFUSED' | 'NOT_ACTIVE' | 'NO_QUALIFYING_INTERFACE';

/** FR-003/FR-004: the JSON-RPC 1.0 interface from the verified card copy, under the interface policy. */
export function selectEndpoint(
  profile: AgentPublicProfile,
  options: { profile: EnvironmentProfile; localDevelopmentEnabled: boolean },
): string | null {
  const origin = normalizeOrigin(profile.origin, {
    localDevelopmentEnabled: options.localDevelopmentEnabled && !isProductionLike(options.profile),
  });
  if (!origin.ok) return null;
  const candidate = profile.card.supportedInterfaces.find(
    (i) =>
      i.protocolBinding === 'JSONRPC' &&
      i.protocolVersion === '1.0' &&
      typeof i.url === 'string' &&
      checkInterfaceUrl(i.url, origin.origin),
  );
  return candidate?.url ?? null;
}

export async function discoverCounterpart(
  deps: DiscoveryDeps,
  options: { negotiationId?: string } = {},
): Promise<DiscoveryResult> {
  const negotiationId = options.negotiationId ?? null;
  const record = (
    type: Parameters<typeof appendEvent>[1]['type'],
    summary: Record<string, unknown>,
  ): void => {
    deps.store.transaction(() => appendEvent(deps.store, { type, negotiationId, summary }));
  };

  const listed = await deps.registry.discover(NEGOTIATION_SKILL_ID);
  if (!listed.ok) {
    record('NO_COUNTERPART_FOUND', { reason: listed.code });
    return { ok: false, reason: listed.code };
  }

  for (const candidate of listed.value) {
    const reject = (reason: RejectionReason): void =>
      record('COUNTERPART_REJECTED', { counterpartAgentId: candidate.agentId, reason });
    if (candidate.agentId === deps.selfAgentId) {
      reject('SELF_NEGOTIATION_REFUSED');
      continue;
    }
    const current = await deps.registry.getActiveProfile(candidate.agentId);
    if (!current.ok) {
      if (current.code === 'NOT_FOUND') {
        reject('NOT_ACTIVE');
        continue;
      }
      record('NO_COUNTERPART_FOUND', { reason: current.code });
      return { ok: false, reason: current.code };
    }
    const endpointUrl = selectEndpoint(current.value, deps);
    if (endpointUrl === null) {
      reject('NO_QUALIFYING_INTERFACE');
      continue;
    }
    const counterpart: Counterpart = {
      agentId: current.value.agentId,
      origin: current.value.origin,
      endpointUrl,
      ownershipTruthLabel: current.value.ownershipTruthLabel,
    };
    record('COUNTERPART_DISCOVERED', {
      counterpartAgentId: counterpart.agentId,
      origin: counterpart.origin,
      endpointUrl,
      ownershipTruthLabel: counterpart.ownershipTruthLabel,
    });
    record('COUNTERPART_VALIDATED', {
      counterpartAgentId: counterpart.agentId,
      endpointUrl,
      protocolBinding: 'JSONRPC',
      protocolVersion: '1.0',
      activeCheck: 'PASSED',
    });
    return { ok: true, counterpart };
  }

  record('NO_COUNTERPART_FOUND', {});
  return { ok: false, reason: 'NO_COUNTERPART_FOUND' };
}
