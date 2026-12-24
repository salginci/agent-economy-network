// Agent Cards (Feature 002 T028; FR-009, FR-009a, D-039; contracts/agent-cards.md). Technical metadata
// only: no prices, stock or catalog data. Field names follow the normative A2A v1.0.1 proto
// (`securityRequirements`, D-034). Name, description and version are the owner's configuration.
import { NEGOTIATION_EXTENSION_URI, NEGOTIATION_SKILL_ID } from './negotiation/contract.js';
import { ORDER_EXTENSION_URI } from './order/contract.js';
import type { AgentIdentityConfig } from './config.js';
import { SIGNATURE_SCHEME, SIGNED_REQUEST_EXTENSION_URI } from './signatures/httpSignature.js';

export const A2A_JSONRPC_PATH = '/a2a/jsonrpc';
export const AGENT_CARD_PATH = '/.well-known/agent-card.json';
export const SIGNATURE_SCHEME_NAME = 'aenSignature';

function common(config: AgentIdentityConfig) {
  return {
    name: config.agentName,
    description: config.agentDescription,
    version: config.agentVersion,
    supportedInterfaces: [
      {
        url: `${config.agentOrigin}${A2A_JSONRPC_PATH}`,
        protocolBinding: 'JSONRPC',
        protocolVersion: '1.0',
      },
    ],
  };
}

export function buildMarketCard(config: AgentIdentityConfig): Record<string, unknown> {
  return {
    ...common(config),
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
        // Feature 003 (D-047): optional, so unchanged negotiation requests need not declare it
        // (A2A v1.0.1 §3.3.4). No new skill; the Registry copy omits extensions (D-039).
        {
          uri: ORDER_EXTENSION_URI,
          description:
            'AEN order contract v1 (place, cancel and query orders from agreed negotiations).',
          required: false,
        },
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
        id: NEGOTIATION_SKILL_ID,
        name: 'Grocery price negotiation',
        description: "Quotes and negotiates USD prices for products in this seller's catalog.",
        tags: ['negotiation', 'grocery'],
        inputModes: ['application/json'],
        outputModes: ['application/json'],
      },
    ],
  };
}

/** Client-only (C-005): no skills, so the Personal Agent never appears in negotiation discovery. */
export function buildPersonalCard(config: AgentIdentityConfig): Record<string, unknown> {
  return {
    ...common(config),
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills: [],
  };
}
