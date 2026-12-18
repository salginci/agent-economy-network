// D-052 live Agent Card check before every order message (Feature 003 T027; FR-003a). An
// order-only, narrowly scoped amendment to C-003: negotiation never fetches the live card.
// - One GET <Registry-verified origin>/.well-known/agent-card.json through the agents package's
//   existing pinnedRequest egress (D-038, D-045): User-Agent AEN-Agent, DNS validation and IP
//   pinning, TLS and connected-peer validation, redirect refusal, size and timeout limits, SSRF and
//   local/test profile boundaries. The Registry-specific card fetcher is not used (its User-Agent
//   identifies the Registry verification worker).
// - Validated with the existing Feature 001 validateAgentCard.
// - The card's JSON-RPC 1.0 interface must equal the Registry-selected endpoint, and the card must
//   advertise the order extension. No URL from the card is ever contacted, and the card body is not
//   stored. The result is never cached: the caller runs this before every order message.
// No store transaction is open during the network call; the event is written afterwards.
import { validateAgentCard } from '@aen/registry/a2a/validateCard';
import { AGENT_CARD_PATH } from '../../shared/cards.js';
import type { Egress } from '../../shared/egress.js';
import { appendEvent } from '../../shared/events.js';
import { ORDER_EXTENSION_URI } from '../../shared/order/contract.js';
import type { AgentStore } from '../../shared/store/sqlite.js';

export type CardCheckFailure =
  | 'COUNTERPART_CARD_UNAVAILABLE'
  | 'COUNTERPART_CARD_INVALID'
  | 'COUNTERPART_CARD_ENDPOINT_MISMATCH'
  | 'ORDER_EXTENSION_NOT_ADVERTISED';

export type CardCheckResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: CardCheckFailure };

export interface CardCheckInput {
  readonly negotiationId: string;
  readonly sellerAgentId: string;
  /** The Registry-verified, normalized origin of the seller (never a URL from a payload or card). */
  readonly origin: string;
  /** The endpoint selected from the Registry's verified card copy (Feature 002 selectEndpoint). */
  readonly endpointUrl: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

async function evaluate(egress: Egress, input: CardCheckInput): Promise<CardCheckResult> {
  let body: Buffer;
  try {
    const response = await egress.request({
      method: 'GET',
      url: `${input.origin}${AGENT_CARD_PATH}`,
      headers: { accept: 'application/json' },
    });
    if (response.statusCode !== 200) return { ok: false, reason: 'COUNTERPART_CARD_UNAVAILABLE' };
    body = response.body;
  } catch {
    // Any egress refusal: connection, timeout, redirect, content type, size, forbidden address.
    return { ok: false, reason: 'COUNTERPART_CARD_UNAVAILABLE' };
  }
  const validation = validateAgentCard(body);
  if (!validation.ok) return { ok: false, reason: 'COUNTERPART_CARD_INVALID' };
  const matches = validation.snapshot.supportedInterfaces.some(
    (i) =>
      i.protocolBinding === 'JSONRPC' && i.protocolVersion === '1.0' && i.url === input.endpointUrl,
  );
  if (!matches) return { ok: false, reason: 'COUNTERPART_CARD_ENDPOINT_MISMATCH' };
  // The whole card, extensions included, already passed the pinned A2A v1.0.1 schema above; the
  // Feature 001 snapshot omits extensions, so they are read from the validated body.
  const parsed = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
  const capabilities = parsed['capabilities'];
  const extensions = isObject(capabilities) ? capabilities['extensions'] : undefined;
  const advertised =
    Array.isArray(extensions) &&
    extensions.some((e) => isObject(e) && e['uri'] === ORDER_EXTENSION_URI);
  return advertised ? { ok: true } : { ok: false, reason: 'ORDER_EXTENSION_NOT_ADVERTISED' };
}

export async function checkLiveCard(
  deps: { readonly egress: Egress; readonly store: AgentStore },
  input: CardCheckInput,
): Promise<CardCheckResult> {
  const result = await evaluate(deps.egress, input);
  deps.store.transaction(() =>
    appendEvent(deps.store, {
      type: result.ok ? 'COUNTERPART_VALIDATED' : 'COUNTERPART_REJECTED',
      negotiationId: input.negotiationId,
      summary: {
        counterpartAgentId: input.sellerAgentId,
        cardSource: 'LIVE_CARD',
        check: 'ORDER_EXTENSION',
        ...(result.ok ? {} : { reason: result.reason }),
      },
    }),
  );
  return result;
}
