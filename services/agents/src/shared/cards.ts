// SPDX-License-Identifier: Apache-2.0
// Agent Cards of the two demo agents (Feature 002 T028; FR-009, FR-009a, D-039; contracts/agent-cards.md),
// built by the SDK. Name, description and version are the owner's configuration.
import { buildBuyerCard, buildSellerCard } from '@aen/agent-sdk/card';
import type { AgentIdentityConfig } from './config.js';

export { A2A_JSONRPC_PATH, AGENT_CARD_PATH, SIGNATURE_SCHEME_NAME } from '@aen/agent-sdk/card';

export const buildMarketCard = (config: AgentIdentityConfig): Record<string, unknown> =>
  buildSellerCard(config, {
    name: 'Grocery price negotiation',
    description: "Quotes and negotiates USD prices for products in this seller's catalog.",
    tags: ['negotiation', 'grocery'],
  });

/** Client-only (C-005): no skills, so the Personal Agent never appears in negotiation discovery. */
export const buildPersonalCard = (config: AgentIdentityConfig): Record<string, unknown> =>
  buildBuyerCard(config);
