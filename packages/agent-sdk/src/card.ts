// SPDX-License-Identifier: Apache-2.0
// Agent Cards: build, fetch and check (D-039, D-058, D-064). Technical metadata only; a card can cause
// a refusal but never weaker authentication. Field names follow the A2A v1.0.1 proto (D-034).
import { validateAgentCard } from '@aen/protocol/a2a/validateCard';
import type { Egress } from './egress.js';
import {
  NEGOTIATION_EXTENSION_URI,
  NEGOTIATION_SKILL_ID,
  type NegotiationSkillId,
} from './negotiation/contract.js';
import { ORDER_EXTENSION_URI } from './order/contract.js';
import { PAYMENT_EXTENSION_URI } from './payment/contract.js';
import { A2A_JSONRPC_PATH } from './receiver/authenticator.js';
import { SIGNATURE_SCHEME, SIGNED_REQUEST_EXTENSION_URI } from './signature.js';

export { A2A_JSONRPC_PATH };
export const AGENT_CARD_PATH = '/.well-known/agent-card.json';
export const SIGNATURE_SCHEME_NAME = 'aenSignature';

export interface CardIdentity {
  readonly agentName: string;
  readonly agentDescription: string;
  readonly agentVersion: string;
  /** Canonical origin, for example `https://shop.example` or `http://localhost:8091`. */
  readonly agentOrigin: string;
}

export interface SellerSkill {
  /** Which negotiation identifier to advertise (D-071); the original one if not given. */
  readonly id?: NegotiationSkillId;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
}

const common = (identity: CardIdentity) => ({
  name: identity.agentName,
  description: identity.agentDescription,
  version: identity.agentVersion,
  supportedInterfaces: [
    {
      url: `${identity.agentOrigin}${A2A_JSONRPC_PATH}`,
      protocolBinding: 'JSONRPC',
      protocolVersion: '1.0',
    },
  ],
});

/** The card of an agent that receives negotiation and order requests. */
export function buildSellerCard(
  identity: CardIdentity,
  skill: SellerSkill,
  options: { readonly payment?: boolean } = {},
): Record<string, unknown> {
  return {
    ...common(identity),
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: [
        {
          uri: SIGNED_REQUEST_EXTENSION_URI,
          description: 'AEN signed requests v1: RFC 9421, tag aen-a2a-v1, ecdsa-p256-sha256.',
          required: true,
        },
        {
          uri: NEGOTIATION_EXTENSION_URI,
          description:
            'AEN negotiation contract v1 (quote, offer, counteroffer, acceptance, outcome).',
          required: true,
        },
        // Feature 003 (D-047): optional, so unchanged negotiation requests need not declare it.
        {
          uri: ORDER_EXTENSION_URI,
          description:
            'AEN order contract v1 (place, cancel and query orders from agreed negotiations).',
          required: false,
        },
        // Feature 009: advertised only by a seller that takes payment, and always optional.
        ...(options.payment === true
          ? [
              {
                uri: PAYMENT_EXTENSION_URI,
                description: 'AEN payment contract v1 (testnet payment for a placed order).',
                required: false,
              },
            ]
          : []),
      ],
    },
    securitySchemes: {
      [SIGNATURE_SCHEME_NAME]: {
        httpAuthSecurityScheme: {
          scheme: SIGNATURE_SCHEME,
          description:
            'AEN HTTP scheme; the proof is an RFC 9421 signature. See the signed-request extension.',
        },
      },
    },
    securityRequirements: [{ schemes: { [SIGNATURE_SCHEME_NAME]: { list: [] } } }],
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills: [
      {
        id: skill.id ?? NEGOTIATION_SKILL_ID,
        name: skill.name,
        description: skill.description,
        tags: [...skill.tags],
        inputModes: ['application/json'],
        outputModes: ['application/json'],
      },
    ],
  };
}

/** Client only (C-005): no skills, so a buyer never appears in seller discovery. */
export function buildBuyerCard(identity: CardIdentity): Record<string, unknown> {
  return {
    ...common(identity),
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills: [],
  };
}

export type CardCheckFailure =
  | 'COUNTERPART_CARD_UNAVAILABLE'
  | 'COUNTERPART_CARD_INVALID'
  | 'COUNTERPART_CARD_ENDPOINT_MISMATCH'
  | 'NEGOTIATION_EXTENSION_NOT_ADVERTISED'
  | 'SIGNED_REQUEST_EXTENSION_NOT_ADVERTISED'
  | 'ORDER_EXTENSION_NOT_ADVERTISED'
  | 'PAYMENT_EXTENSION_NOT_ADVERTISED'
  | 'UNSUPPORTED_REQUIRED_EXTENSION'
  | 'AEN_SIGNATURE_NOT_REQUIRED_BY_CARD';

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** What a seller's card must declare. */
export function checkCardSecurity(
  card: Record<string, unknown>,
  order: boolean,
  payment = false,
): CardCheckFailure | null {
  const capabilities = card['capabilities'];
  const extensions = (isObject(capabilities) ? capabilities['extensions'] : undefined) ?? [];
  const list = Array.isArray(extensions) ? extensions.filter(isObject) : [];
  const has = (uri: string): boolean => list.some((e) => e['uri'] === uri);
  if (!has(NEGOTIATION_EXTENSION_URI)) return 'NEGOTIATION_EXTENSION_NOT_ADVERTISED';
  if (!has(SIGNED_REQUEST_EXTENSION_URI)) return 'SIGNED_REQUEST_EXTENSION_NOT_ADVERTISED';
  if (order && !has(ORDER_EXTENSION_URI)) return 'ORDER_EXTENSION_NOT_ADVERTISED';
  if (payment && !has(PAYMENT_EXTENSION_URI)) return 'PAYMENT_EXTENSION_NOT_ADVERTISED';
  const known = [
    NEGOTIATION_EXTENSION_URI,
    SIGNED_REQUEST_EXTENSION_URI,
    ORDER_EXTENSION_URI,
    PAYMENT_EXTENSION_URI,
  ];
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

/** Fetches the live card from the verified origin, uncached, and checks it against `endpoint`. */
export async function checkLiveCard(
  egress: Egress,
  origin: string,
  endpoint: string,
  order: boolean,
  payment = false,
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
  return checkCardSecurity(
    JSON.parse(body.toString('utf8')) as Record<string, unknown>,
    order,
    payment,
  );
}
