// SPDX-License-Identifier: Apache-2.0
// One Agent Card for everything this agent does. A capability is advertised only when the owner's items
// make it real, and advertising it permits nothing (D-070).
import {
  buildBuyerCard,
  buildSellerCard,
  COMMERCE_NEGOTIATION_SKILL_ID,
  type CardIdentity,
} from '@aen/agent-sdk';
import type { Items } from './items.js';

const tagsOf = (list: readonly { tag: string }[]) => [...new Set(list.map((i) => i.tag))];

const capability = (id: string, name: string, description: string, tags: string[]) => ({
  id,
  name,
  description,
  tags,
  inputModes: ['application/json'],
  outputModes: ['application/json'],
});

export function buildAssistantCard(
  identity: CardIdentity,
  items: Items,
  options: { readonly payment?: boolean } = {},
): Record<string, unknown> {
  const selling = tagsOf(items.forSale);
  const buying = tagsOf(items.wanted);
  const card =
    selling.length === 0
      ? buildBuyerCard(identity)
      : buildSellerCard(
          identity,
          {
            id: COMMERCE_NEGOTIATION_SKILL_ID,
            name: 'Price negotiation',
            description: 'Quotes and negotiates USD prices for listed items.',
            tags: selling,
          },
          options,
        );
  const skills = [...(card['skills'] as unknown[])];
  if (buying.length > 0)
    skills.push(capability('buy', 'Buy', 'Buys items for its owner, within limits.', buying));
  if (selling.length > 0)
    skills.push(capability('sell', 'Sell', 'Sells its owner’s items, within limits.', selling));
  const trading = [...new Set([...selling, ...buying])];
  if (trading.length > 0)
    skills.push(
      capability('manage-orders', 'Orders', 'Places, reports and cancels orders.', trading),
    );
  return { ...card, skills };
}
