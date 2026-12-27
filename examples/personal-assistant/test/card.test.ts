// SPDX-License-Identifier: Apache-2.0
// The Agent Card advertises only what the owner's items make real (FR-004, FR-005, FR-009).
import { validateAgentCard } from '@aen/protocol/a2a/validateCard';
import { describe, expect, it } from 'vitest';
import { buildAssistantCard } from '../card.js';
import type { Items } from '../items.js';

const identity = {
  agentName: 'a',
  agentDescription: 'd',
  agentVersion: '1',
  agentOrigin: 'http://localhost:1',
};
const forSale: Items['forSale'] = [
  {
    productId: 'old',
    name: 'Old',
    unit: 'item',
    tag: 'used',
    listCents: 2,
    floorCents: 1,
    stock: 1,
  },
];
const wanted: Items['wanted'] = [
  { productId: 'new', tag: 'fresh', quantity: 1, targetCents: 1, maxCents: 2 },
];
type Skill = { id: string; tags: string[] };
const skills = (items: Items) => {
  const card = buildAssistantCard(identity, items);
  expect(validateAgentCard(JSON.stringify(card))).toMatchObject({ ok: true });
  return Object.fromEntries((card['skills'] as Skill[]).map((s) => [s.id, s.tags]));
};

describe('agent card', () => {
  it('lists exactly four capabilities for an agent that buys and sells', () => {
    expect(skills({ forSale, wanted })).toEqual({
      'commerce-negotiation': ['used'],
      buy: ['fresh'],
      sell: ['used'],
      'manage-orders': ['used', 'fresh'],
    });
  });

  it('lists only what is configured', () => {
    expect(Object.keys(skills({ forSale, wanted: [] }))).toEqual([
      'commerce-negotiation',
      'sell',
      'manage-orders',
    ]);
    expect(Object.keys(skills({ forSale: [], wanted }))).toEqual(['buy', 'manage-orders']);
    expect(skills({ forSale: [], wanted: [] })).toEqual({});
  });
});
