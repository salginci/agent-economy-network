// SPDX-License-Identifier: Apache-2.0
// Seller selection with a fake Registry and fake cards (Feature 006 SEL-01 to SEL-06).
import { randomUUIDv7 } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildSellerCard } from '../src/card.js';
import type { Egress } from '../src/egress.js';
import type { AgentPublicProfile, RegistryClient } from '../src/registryClient.js';
import { selectSeller, type SelectionDeps } from '../src/selection.js';

interface Fake {
  id: string;
  active?: boolean;
  card?: 'ok' | 'down' | 'no-security';
}

function setup(fakes: Fake[], registryDown = false) {
  const requested: string[] = [];
  const origin = (i: number) => `http://localhost:${5000 + i}`;
  const card = (i: number) =>
    buildSellerCard(
      { agentName: `s${i}`, agentDescription: 'd', agentVersion: '1', agentOrigin: origin(i) },
      { name: 'n', description: 'd', tags: ['grocery'] },
    );
  const profile = (f: Fake, i: number) =>
    ({
      agentId: f.id,
      origin: origin(i),
      ownershipTruthLabel: 'SIMULATED',
      card: card(i),
    }) as unknown as AgentPublicProfile;
  const registry = {
    discover: async () =>
      registryDown
        ? { ok: false, code: 'REGISTRY_UNAVAILABLE' }
        : { ok: true, value: fakes.map(profile) },
    getActiveProfile: async (id: string) => {
      const i = fakes.findIndex((f) => f.id === id);
      const f = fakes[i];
      return f === undefined || f.active === false
        ? { ok: false, code: 'NOT_FOUND' }
        : { ok: true, value: profile(f, i) };
    },
  } as unknown as RegistryClient;
  const egress: Egress = {
    async request({ url }) {
      requested.push(url);
      const i = Number(new URL(url).port) - 5000;
      const state = fakes[i]?.card ?? 'ok';
      if (state === 'down') throw new Error('connection refused');
      const body = state === 'no-security' ? { ...card(i), securityRequirements: [] } : card(i);
      return { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify(body)) };
    },
  };
  const deps: SelectionDeps = {
    registry,
    egress,
    selfAgentId: randomUUIDv7(),
    profile: 'test',
    localDevelopmentEnabled: true,
  };
  return { deps, requested };
}

// Sorted, so that `a` is the lowest: IDs made in the same millisecond are not ordered by creation.
const [a, b, c] = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()].sort() as [
  string,
  string,
  string,
];

describe('seller selection', () => {
  it('picks the lowest Agent ID whatever the Registry order, and reports the others', async () => {
    const { deps } = setup([{ id: c }, { id: a }, { id: b }]);
    const r = await selectSeller(deps);
    expect(r.ok && r.seller.agentId).toBe(a);
    expect(r.ok && r.others.map((s) => s.agentId)).toEqual([b, c]);
  });

  it('skips unavailable sellers and says why', async () => {
    const { deps } = setup([{ id: a, card: 'down' }, { id: b, card: 'no-security' }, { id: c }]);
    const r = await selectSeller(deps);
    expect(r.ok && r.seller.agentId).toBe(c);
    expect(r.rejected).toEqual([
      { agentId: a, reason: 'COUNTERPART_CARD_UNAVAILABLE' },
      { agentId: b, reason: 'AEN_SIGNATURE_NOT_REQUIRED_BY_CARD' },
    ]);
  });

  it('never replaces an explicit choice', async () => {
    const { deps, requested } = setup([{ id: a }, { id: b, card: 'down' }]);
    const r = await selectSeller(deps, { agentId: b });
    expect(r).toEqual({
      ok: false,
      reason: 'CHOSEN_SELLER_UNAVAILABLE',
      rejected: [{ agentId: b, reason: 'COUNTERPART_CARD_UNAVAILABLE' }],
    });
    expect(requested).toEqual(['http://localhost:5001/.well-known/agent-card.json']);
    const chosen = await selectSeller(deps, { agentId: a });
    expect(chosen.ok && chosen.seller.agentId).toBe(a);
    expect((await selectSeller(deps, { agentId: randomUUIDv7() })).ok).toBe(false);
    expect((await selectSeller(deps, { agentId: 'not-an-id' })).ok).toBe(false);
  });

  it('lets a function choose among qualifying sellers only', async () => {
    const { deps } = setup([{ id: a }, { id: b }, { id: c, card: 'down' }]);
    const last = await selectSeller(deps, { choose: (sellers) => sellers.at(-1) });
    expect(last.ok && last.seller.agentId).toBe(b);
    for (const choose of [() => undefined, () => ({ agentId: c }) as never]) {
      const r = await selectSeller(deps, { choose });
      expect(!r.ok && r.reason).toBe('INVALID_CHOICE');
    }
  });

  it('reports no seller, a Registry failure, and never selects itself', async () => {
    const none = await selectSeller(setup([{ id: a, active: false }]).deps);
    expect(!none.ok && none.reason).toBe('NO_QUALIFYING_SELLER');
    const down = await selectSeller(setup([], true).deps);
    expect(!down.ok && down.reason).toBe('REGISTRY_UNAVAILABLE');
    const self = setup([{ id: a }]);
    const r = await selectSeller({ ...self.deps, selfAgentId: a });
    expect(r.rejected).toEqual([{ agentId: a, reason: 'SELF_NEGOTIATION_REFUSED' }]);
  });

  it('checks at most 10 candidates', async () => {
    const ids = Array.from({ length: 15 }, () => randomUUIDv7());
    const { deps, requested } = setup(ids.map((id) => ({ id })));
    const r = await selectSeller(deps);
    expect(requested).toHaveLength(10);
    expect(r.ok && r.others).toHaveLength(9);
  });

  it('excludes the caller before counting to 10', async () => {
    const self = '00000000-0000-7000-8000-000000000001'; // sorts before every other ID
    const ids = Array.from({ length: 10 }, () => randomUUIDv7());
    const { deps, requested } = setup([self, ...ids].map((id) => ({ id })));
    const r = await selectSeller({ ...deps, selfAgentId: self });
    expect(requested).toHaveLength(10);
    expect(r.ok && r.others).toHaveLength(9);
    expect(r.ok && r.rejected).toEqual([{ agentId: self, reason: 'SELF_NEGOTIATION_REFUSED' }]);
  });

  it('checks an explicit choice alone, and leaves its card to the bootstrap when asked', async () => {
    const { deps, requested } = setup([{ id: a }, { id: b, card: 'down' }]);
    const strict = await selectSeller(deps, { agentId: b });
    expect(strict).toMatchObject({ ok: false, reason: 'CHOSEN_SELLER_UNAVAILABLE' });
    const deferred = await selectSeller(deps, { agentId: b, liveCardCheck: 'when-comparing' });
    expect(deferred.ok && deferred.seller.agentId).toBe(b);
    expect(requested).toHaveLength(1); // only the strict call, and never the other seller
  });

  it('when-comparing: one candidate needs no live card, two are both checked', async () => {
    const one = setup([{ id: a, card: 'down' }]);
    const r = await selectSeller(one.deps, { liveCardCheck: 'when-comparing' });
    expect(r.ok).toBe(true); // the caller's D-058 bootstrap checks it before the first message
    expect(one.requested).toEqual([]);
    const two = setup([{ id: a, card: 'down' }, { id: b }]);
    const chosen = await selectSeller(two.deps, { liveCardCheck: 'when-comparing' });
    expect(chosen.ok && chosen.seller.agentId).toBe(b);
    expect(two.requested).toHaveLength(2);
  });
});
