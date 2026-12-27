// SPDX-License-Identifier: Apache-2.0
// The second negotiation skill identifier (D-071; Feature 008 FR-006, FR-007): additive everywhere.
import { randomUUIDv7 } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildSellerCard, type SellerSkill } from '../src/card.js';
import type { Egress } from '../src/egress.js';
import { agentStatus } from '../src/identity.js';
import {
  COMMERCE_NEGOTIATION_SKILL_ID,
  NEGOTIATION_SKILL_ID,
} from '../src/negotiation/contract.js';
import { RegistryClient, type AgentPublicProfile } from '../src/registryClient.js';
import { selectSeller, type SelectionDeps } from '../src/selection.js';

const origin = (port: number) => `http://localhost:${port}`;
const card = (port: number, id?: SellerSkill['id']) =>
  buildSellerCard(
    { agentName: 's', agentDescription: 'd', agentVersion: '1', agentOrigin: origin(port) },
    { ...(id === undefined ? {} : { id }), name: 'n', description: 'd', tags: ['t'] },
  );
const skillIds = (c: Record<string, unknown>) => (c['skills'] as { id: string }[]).map((s) => s.id);

/** Two sellers: the lower ID speaks the old identifier, the higher one the new. */
function setup() {
  const [legacy, commerce] = [randomUUIDv7(), randomUUIDv7()].sort() as [string, string];
  const cards = new Map([
    [legacy, card(5000)],
    [commerce, card(5001, COMMERCE_NEGOTIATION_SKILL_ID)],
  ]);
  const searched: string[] = [];
  const profile = (agentId: string) =>
    ({
      agentId,
      origin: agentId === legacy ? origin(5000) : origin(5001),
      ownershipTruthLabel: 'SIMULATED',
      card: cards.get(agentId),
    }) as unknown as AgentPublicProfile;
  const registry = {
    discover: async (skillId: string) => {
      searched.push(skillId);
      const found = [...cards.keys()].filter((id) =>
        skillIds(cards.get(id) ?? { skills: [] }).includes(skillId),
      );
      return { ok: true, value: found.map(profile) };
    },
    getActiveProfile: async (id: string) => ({ ok: true, value: profile(id) }),
  } as unknown as RegistryClient;
  const egress: Egress = {
    async request({ url }) {
      const id = new URL(url).port === '5000' ? legacy : commerce;
      return { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify(cards.get(id))) };
    },
  };
  const deps: SelectionDeps = {
    registry,
    egress,
    selfAgentId: randomUUIDv7(),
    profile: 'test',
    localDevelopmentEnabled: true,
  };
  return { deps, legacy, commerce, searched };
}

describe('commerce-negotiation', () => {
  it('leaves the default card byte-identical and takes an identifier when given', () => {
    expect(JSON.stringify(card(5000))).toBe(JSON.stringify(card(5000, NEGOTIATION_SKILL_ID)));
    expect(skillIds(card(5000))).toEqual(['grocery-price-negotiation']);
    expect(skillIds(card(5000, COMMERCE_NEGOTIATION_SKILL_ID))).toEqual(['commerce-negotiation']);
    expect(COMMERCE_NEGOTIATION_SKILL_ID).toBe('commerce-negotiation');
  });

  it('selects only the old identifier by default, and only the named one otherwise', async () => {
    const { deps, legacy, commerce, searched } = setup();
    const before = await selectSeller(deps);
    expect(before.ok && before.seller.agentId).toBe(legacy);
    const after = await selectSeller(deps, { skillId: COMMERCE_NEGOTIATION_SKILL_ID });
    expect(after.ok && after.seller.agentId).toBe(commerce);
    expect(searched).toEqual(['grocery-price-negotiation', 'commerce-negotiation']);
  });

  it('holds an explicit choice to the same identifier', async () => {
    const { deps, legacy, commerce } = setup();
    const named: SellerSkill['id'] = COMMERCE_NEGOTIATION_SKILL_ID;
    for (const [agentId, skillId, ok] of [
      [commerce, undefined, false],
      [commerce, named, true],
      [legacy, named, false],
      [legacy, undefined, true],
    ] as [string, SellerSkill['id'], boolean][]) {
      const r = await selectSeller(deps, { agentId, ...(skillId ? { skillId } : {}) });
      expect(r.ok, `${agentId} ${String(skillId)}`).toBe(ok);
      if (!r.ok) expect(r.rejected).toEqual([{ agentId, reason: 'NOT_A_SELLER' }]);
    }
  });

  it('counts a seller with either identifier as able to receive', async () => {
    for (const id of [NEGOTIATION_SKILL_ID, COMMERCE_NEGOTIATION_SKILL_ID] as const) {
      const served = card(5000, id);
      // The endpoint is read from the card itself, as the Registry's profile would give it.
      const spies = [
        vi.spyOn(RegistryClient.prototype, 'getActiveProfile').mockResolvedValue({
          ok: true,
          value: { origin: origin(5000), card: served },
        } as never),
        vi.spyOn(RegistryClient.prototype, 'getSigningKey').mockResolvedValue({
          ok: true,
          value: { keyId: 'k' },
        } as never),
      ];
      const egress: Egress = {
        async request() {
          return { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify(served)) };
        },
      };
      const status = await agentStatus(
        { registryUrl: origin(1), egress, profile: 'test', localDevelopmentEnabled: true },
        randomUUIDv7(),
      );
      expect(status, id).toMatchObject({ card: 'SELLER_READY', canReceive: true });
      for (const spy of spies) spy.mockRestore();
    }
  });
});
