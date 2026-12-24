// Security bootstrap before every outgoing A2A message (D-058; D-064; agent-cards.md):
// 1. this agent's own signing key is still ACTIVE (a deactivated agent stops signing);
// 2. a fresh ACTIVE Registry record of the counterpart, and the endpoint selected from it;
// 3. the live card from the verified origin, through the SSRF-safe pinned egress, never cached;
// 4. the card must be valid, name exactly that endpoint, activate the signed-request and negotiation
//    extensions (and order, for order messages), require no other extension and require AEN-Signature.
// The card can only cause a refusal. No URL from it is contacted and nothing is stored.
import { validateAgentCard } from '@aen/registry/a2a/validateCard';
import { isProductionLike } from '@aen/registry/config/config';
import { normalizeOrigin } from '@aen/registry/origin/normalize';
import { A2A_JSONRPC_PATH, AGENT_CARD_PATH } from '../shared/cards.js';
import type { PersonalConfig } from '../shared/config.js';
import type { Egress } from '../shared/egress.js';
import { appendEvent } from '../shared/events.js';
import { NEGOTIATION_EXTENSION_URI } from '../shared/negotiation/contract.js';
import { ORDER_EXTENSION_URI } from '../shared/order/contract.js';
import type { RegistryClient, RegistryFailure } from '../shared/registryClient.js';
import {
  SIGNATURE_SCHEME,
  SIGNED_REQUEST_EXTENSION_URI,
} from '../shared/signatures/httpSignature.js';
import type { RequestSigner } from '../shared/signatures/signer.js';
import type { AgentStore } from '../shared/store/sqlite.js';
import { selectEndpoint } from './discovery.js';

export type CardCheckFailure =
  | 'COUNTERPART_CARD_UNAVAILABLE'
  | 'COUNTERPART_CARD_INVALID'
  | 'COUNTERPART_CARD_ENDPOINT_MISMATCH'
  | 'NEGOTIATION_EXTENSION_NOT_ADVERTISED'
  | 'SIGNED_REQUEST_EXTENSION_NOT_ADVERTISED'
  | 'ORDER_EXTENSION_NOT_ADVERTISED'
  | 'UNSUPPORTED_REQUIRED_EXTENSION'
  | 'AEN_SIGNATURE_NOT_REQUIRED_BY_CARD';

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

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** What the card must declare. Exported for tests. */
export function checkCardSecurity(
  card: Record<string, unknown>,
  order: boolean,
): CardCheckFailure | null {
  const capabilities = card['capabilities'];
  const extensions = (isObject(capabilities) ? capabilities['extensions'] : undefined) ?? [];
  const list = Array.isArray(extensions) ? extensions.filter(isObject) : [];
  const has = (uri: string): boolean => list.some((e) => e['uri'] === uri);
  if (!has(NEGOTIATION_EXTENSION_URI)) return 'NEGOTIATION_EXTENSION_NOT_ADVERTISED';
  if (!has(SIGNED_REQUEST_EXTENSION_URI)) return 'SIGNED_REQUEST_EXTENSION_NOT_ADVERTISED';
  if (order && !has(ORDER_EXTENSION_URI)) return 'ORDER_EXTENSION_NOT_ADVERTISED';
  const known = [NEGOTIATION_EXTENSION_URI, SIGNED_REQUEST_EXTENSION_URI, ORDER_EXTENSION_URI];
  if (list.some((e) => e['required'] === true && !known.includes(e['uri'] as string)))
    return 'UNSUPPORTED_REQUIRED_EXTENSION';

  const schemes = isObject(card['securitySchemes']) ? card['securitySchemes'] : {};
  const signature = Object.entries(schemes).find(([, s]) => {
    const http = isObject(s) ? s['httpAuthSecurityScheme'] : undefined;
    return (
      isObject(http) &&
      typeof http['scheme'] === 'string' &&
      http['scheme'].toLowerCase() === SIGNATURE_SCHEME.toLowerCase()
    );
  });
  const requirements = Array.isArray(card['securityRequirements'])
    ? card['securityRequirements']
    : [];
  const required = requirements.some(
    (r) => isObject(r) && isObject(r['schemes']) && signature && signature[0] in r['schemes'],
  );
  return required ? null : 'AEN_SIGNATURE_NOT_REQUIRED_BY_CARD';
}

async function checkCard(
  egress: Egress,
  origin: string,
  endpoint: string,
  order: boolean,
): Promise<CardCheckFailure | null> {
  let body: Buffer;
  try {
    const response = await egress.request({
      method: 'GET',
      url: `${origin}${AGENT_CARD_PATH}`,
      headers: { accept: 'application/json' },
    });
    if (response.statusCode !== 200) return 'COUNTERPART_CARD_UNAVAILABLE';
    body = response.body;
  } catch {
    // Any egress refusal: connection, timeout, redirect, content type, size, forbidden address.
    return 'COUNTERPART_CARD_UNAVAILABLE';
  }
  const validation = validateAgentCard(body);
  if (!validation.ok) return 'COUNTERPART_CARD_INVALID';
  const matches = validation.snapshot.supportedInterfaces.some(
    (i) => i.protocolBinding === 'JSONRPC' && i.protocolVersion === '1.0' && i.url === endpoint,
  );
  if (!matches) return 'COUNTERPART_CARD_ENDPOINT_MISMATCH';
  // The Feature 001 snapshot omits extensions and security, so they come from the validated body.
  return checkCardSecurity(JSON.parse(body.toString('utf8')) as Record<string, unknown>, order);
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

  const failure = await checkCard(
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
