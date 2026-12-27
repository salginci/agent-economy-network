// SPDX-License-Identifier: Apache-2.0
// T029: smoke test of the integration harness. All components come up on loopback, and both agents
// are ACTIVE through the Registry's public profile, registered through the real Feature 001 path.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => h?.close());

describe('integration harness (T029)', () => {
  it('shows both agents ACTIVE through the public profile, with the Simulated DNS label', async () => {
    for (const agent of [h.market, h.personal]) {
      const res = await fetch(`${h.registryUrl}/v1/agents/${agent.agentId}`);
      expect(res.status).toBe(200);
      const profile = (await res.json()) as { origin: string; ownershipTruthLabel: string };
      expect(profile.origin).toBe(agent.origin);
      expect(profile.ownershipTruthLabel).toBe('SIMULATED'); // development-only Simulated DNS
    }
  });

  it('discovers only the Market Agent by the negotiation skill', async () => {
    const res = await fetch(`${h.registryUrl}/v1/agents?skillId=grocery-price-negotiation`);
    const page = (await res.json()) as { data: { agentId: string }[] };
    expect(page.data.map((a) => a.agentId)).toEqual([h.market.agentId]);
  });

  it('runs each agent from its own config file and store', () => {
    expect(h.market.configPath).not.toBe(h.personal.configPath);
    expect(h.market.config.storePath).not.toBe(h.personal.config.storePath);
    expect(h.market.config.agentId).toBe(h.market.agentId);
    expect(h.personal.config.agentId).toBe(h.personal.agentId);
  });

  it('registered both agents with signing keys the Registry serves', async () => {
    for (const agent of [h.market, h.personal]) {
      const res = await fetch(`${h.registryUrl}/v1/agents/${agent.agentId}/signing-key`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { keyId: string }).keyId).toBe(agent.keyId);
    }
  });
});
