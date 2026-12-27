// SPDX-License-Identifier: Apache-2.0
// Security bootstrap before every outgoing A2A message (D-058; D-064; agent-cards.md):
// 1. this agent's own signing key is still ACTIVE (a deactivated agent stops signing);
// 2. a fresh ACTIVE Registry record of the counterpart, and the endpoint selected from it;
// 3. the live card from the verified origin, through the SSRF-safe pinned egress, never cached;
// 4. the card must be valid, name exactly that endpoint, activate the signed-request and negotiation
//    extensions (and order, for order messages), require no other extension and require AEN-Signature.
// The card can only cause a refusal. No URL from it is contacted and nothing is stored.
import { isProductionLike } from '@aen/registry/config/config';
import { normalizeOrigin } from '@aen/registry/origin/normalize';
import { checkLiveCard, type CardCheckFailure } from '@aen/agent-sdk/card';
import { A2A_JSONRPC_PATH } from '../shared/cards.js';
import type { PersonalConfig } from '../shared/config.js';
import type { Egress } from '../shared/egress.js';
import { appendEvent } from '../shared/events.js';
import type { RegistryClient, RegistryFailure } from '../shared/registryClient.js';
import type { RequestSigner } from '../shared/signatures/signer.js';
import type { AgentStore } from '../shared/store/sqlite.js';
import { selectEndpoint } from './discovery.js';

export { checkCardSecurity, type CardCheckFailure } from '@aen/agent-sdk/card';

export type BootstrapFailure =
  | CardCheckFailure
  | 'SIGNING_KEY_NOT_ACTIVE'
  | 'COUNTERPART_NOT_ACTIVE'
  | 'NO_QUALIFYING_INTERFACE'
  | 'REGISTRY_UNAVAILABLE'
  | 'REGISTRY_RATE_LIMITED'
  | 'REGISTRY_INVALID_RESPONSE';

export type BootstrapResult =
  | { readonly ok: true; readonly endpoint: string }
  | { readonly ok: false; readonly reason: BootstrapFailure };

export interface BootstrapDependencies {
  readonly config: PersonalConfig;
  readonly egress: Egress;
  readonly registry: RegistryClient;
  readonly store: AgentStore;
  readonly signer: RequestSigner;
}

const registryReason = (code: RegistryFailure): BootstrapFailure =>
  code === 'REGISTRY_RATE_LIMITED' || code === 'REGISTRY_INVALID_RESPONSE'
    ? code
    : 'REGISTRY_UNAVAILABLE';

export async function bootstrapCounterpart(
  deps: BootstrapDependencies,
  input: {
    readonly negotiationId: string;
    readonly sellerAgentId: string;
    readonly order: boolean;
  },
): Promise<BootstrapResult> {
  const { negotiationId, sellerAgentId } = input;
  const event = (
    type:
      | 'ACTIVE_CHECK_PASSED'
      | 'ACTIVE_CHECK_FAILED'
      | 'COUNTERPART_VALIDATED'
      | 'COUNTERPART_REJECTED',
    summary: Record<string, unknown>,
  ): void =>
    void deps.store.transaction(() =>
      appendEvent(deps.store, {
        type,
        negotiationId,
        summary: { counterpartAgentId: sellerAgentId, ...summary },
      }),
    );
  const fail = (reason: BootstrapFailure): BootstrapResult => ({ ok: false, reason });

  const own = await deps.registry.getSigningKey(deps.signer.agentId);
  if (!own.ok || own.value.keyId !== deps.signer.keyId) {
    const reason =
      own.ok || own.code === 'NOT_FOUND' ? 'SIGNING_KEY_NOT_ACTIVE' : registryReason(own.code);
    event('ACTIVE_CHECK_FAILED', { reason });
    return fail(reason);
  }

  const profile = await deps.registry.getActiveProfile(sellerAgentId);
  if (!profile.ok) {
    const notActive = profile.code === 'NOT_FOUND';
    event('ACTIVE_CHECK_FAILED', { reason: notActive ? 'NOT_ACTIVE' : profile.code });
    return fail(notActive ? 'COUNTERPART_NOT_ACTIVE' : registryReason(profile.code));
  }
  event('ACTIVE_CHECK_PASSED', {});

  const { profile: environment, localDevelopmentEnabled } = deps.config;
  const endpoint = selectEndpoint(profile.value, {
    profile: environment,
    localDevelopmentEnabled,
  });
  const origin = normalizeOrigin(profile.value.origin, {
    localDevelopmentEnabled: localDevelopmentEnabled && !isProductionLike(environment),
  });
  if (
    endpoint === null ||
    !origin.ok ||
    endpoint !== `${origin.origin.canonicalOrigin}${A2A_JSONRPC_PATH}`
  )
    return fail('NO_QUALIFYING_INTERFACE');

  const failure = await checkLiveCard(
    deps.egress,
    origin.origin.canonicalOrigin,
    endpoint,
    input.order,
  );
  event(failure === null ? 'COUNTERPART_VALIDATED' : 'COUNTERPART_REJECTED', {
    cardSource: 'LIVE_CARD',
    check: 'SECURITY_BOOTSTRAP',
    ...(failure === null ? {} : { reason: failure }),
  });
  return failure === null ? { ok: true, endpoint } : fail(failure);
}
