// SPDX-License-Identifier: Apache-2.0
// Counterpart selection (Feature 002 T031; FR-001–FR-005, D-043; Feature 006 SEL-01 to SEL-06, D-065).
// The SDK finds the qualifying sellers and picks one: the lowest Agent ID unless one was named. A named
// seller is never replaced. This agent records what was chosen and why others were refused.
import { selectSeller, type SellerRejection } from '@aen/agent-sdk/selection';
import type { EnvironmentProfile } from '@aen/registry/config/config';
import type { Egress } from '../shared/egress.js';
import { appendEvent } from '../shared/events.js';
import type { RegistryClient, RegistryFailure } from '../shared/registryClient.js';
import type { AgentStore } from '../shared/store/sqlite.js';

export { selectEndpoint } from '@aen/agent-sdk/endpoint';

export interface Counterpart {
  readonly agentId: string;
  readonly origin: string;
  readonly endpointUrl: string;
  readonly ownershipTruthLabel: 'LIVE' | 'SIMULATED';
}

export type DiscoveryFailure =
  'NO_COUNTERPART_FOUND' | 'CHOSEN_SELLER_UNAVAILABLE' | RegistryFailure;
export type DiscoveryResult =
  | {
      readonly ok: true;
      readonly counterpart: Counterpart;
      /** Other sellers that also qualified, by Agent ID; absent when there are none. */
      readonly others?: readonly string[];
    }
  | { readonly ok: false; readonly reason: DiscoveryFailure };

export interface DiscoveryDeps {
  readonly registry: RegistryClient;
  readonly egress: Egress;
  readonly store: AgentStore;
  readonly selfAgentId: string;
  readonly profile: EnvironmentProfile;
  readonly localDevelopmentEnabled: boolean;
}

export type RejectionReason = SellerRejection;

export async function discoverCounterpart(
  deps: DiscoveryDeps,
  options: { negotiationId?: string; sellerAgentId?: string } = {},
): Promise<DiscoveryResult> {
  const negotiationId = options.negotiationId ?? null;
  const record = (
    type: Parameters<typeof appendEvent>[1]['type'],
    summary: Record<string, unknown>,
  ): void => {
    deps.store.transaction(() => appendEvent(deps.store, { type, negotiationId, summary }));
  };

  // The D-058 bootstrap fetches the chosen seller's live card before the first message, so selection
  // fetches live cards only to choose between sellers (C-003).
  const selected = await selectSeller(deps, {
    liveCardCheck: 'when-comparing',
    ...(options.sellerAgentId !== undefined ? { agentId: options.sellerAgentId } : {}),
  });
  for (const { agentId, reason } of selected.rejected)
    record('COUNTERPART_REJECTED', { counterpartAgentId: agentId, reason });
  if (!selected.ok) {
    // INVALID_CHOICE needs a custom function, which this agent does not use.
    const reason =
      selected.reason === 'NO_QUALIFYING_SELLER' || selected.reason === 'INVALID_CHOICE'
        ? 'NO_COUNTERPART_FOUND'
        : selected.reason;
    record('NO_COUNTERPART_FOUND', reason === 'NO_COUNTERPART_FOUND' ? {} : { reason });
    return { ok: false, reason };
  }

  const { agentId, origin, endpointUrl, ownershipTruthLabel } = selected.seller;
  const others = selected.others.map((s) => s.agentId);
  record('COUNTERPART_DISCOVERED', {
    counterpartAgentId: agentId,
    origin,
    endpointUrl,
    ownershipTruthLabel,
    ...(others.length > 0 ? { otherQualifyingAgentIds: others } : {}),
  });
  record('COUNTERPART_VALIDATED', {
    counterpartAgentId: agentId,
    endpointUrl,
    protocolBinding: 'JSONRPC',
    protocolVersion: '1.0',
    activeCheck: 'PASSED',
  });
  return {
    ok: true,
    counterpart: { agentId, origin, endpointUrl, ownershipTruthLabel },
    ...(others.length > 0 ? { others } : {}),
  };
}
