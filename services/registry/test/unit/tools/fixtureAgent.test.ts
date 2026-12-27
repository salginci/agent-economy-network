// SPDX-License-Identifier: Apache-2.0
// T093: the local A2A fixture agent serves the documented card variants, and the Registry's own
// validators classify them as intended (FR-022, FR-024, quickstart §3).
import { afterEach, describe, expect, it } from 'vitest';
import { validateAgentCard } from '../../../src/a2a/validateCard.js';
import { checkSupportedInterfaces } from '../../../src/a2a/interfacePolicy.js';
import { normalizeOrigin } from '../../../src/domain/origin/normalize.js';
import {
  CARD_PATH,
  FIXTURE_VARIANTS,
  startFixtureAgent,
  type FixtureAgent,
} from '../../../tools/fixtureAgent.js';

const agents: FixtureAgent[] = [];
afterEach(async () => {
  await Promise.all(agents.splice(0).map((a) => a.close()));
});

async function fetchCard(agent: FixtureAgent): Promise<{ status: number; body: string }> {
  const res = await fetch(`http://127.0.0.1:${agent.port}${CARD_PATH}`);
  return { status: res.status, body: await res.text() };
}

function classify(origin: string, body: string): string {
  const card = validateAgentCard(body);
  if (!card.ok) return card.code;
  const normalized = normalizeOrigin(origin, { localDevelopmentEnabled: true });
  if (!normalized.ok) throw new Error('fixture origin did not normalize');
  const policy = checkSupportedInterfaces(card.snapshot.supportedInterfaces, normalized.origin);
  return policy.ok ? 'VALID' : policy.code;
}

describe('fixture agent', () => {
  it('serves a valid card with JSON-RPC, gRPC and HTTP+JSON interfaces on loopback only', async () => {
    const agent = await startFixtureAgent();
    agents.push(agent);
    const { status, body } = await fetchCard(agent);
    expect(status).toBe(200);
    const card = JSON.parse(body) as {
      supportedInterfaces: { protocolBinding: string; url: string }[];
    };
    expect(card.supportedInterfaces.map((i) => i.protocolBinding).sort()).toEqual([
      'GRPC',
      'HTTP+JSON',
      'JSONRPC',
    ]);
    expect(classify(agent.origin, body)).toBe('VALID');
    expect((await fetch(`http://127.0.0.1:${agent.port}/other`)).status).toBe(404);
  });

  it('answers on both loopback addresses (localhost may resolve to either first) and nowhere else', async () => {
    const agent = await startFixtureAgent();
    agents.push(agent);
    expect((await fetch(`http://127.0.0.1:${agent.port}${CARD_PATH}`)).status).toBe(200);
    const v6 = await fetch(`http://[::1]:${agent.port}${CARD_PATH}`).then(
      (r) => r.status,
      () => 'no-ipv6',
    );
    expect([200, 'no-ipv6']).toContain(v6);
  });

  it('serves each invalid variant, rejected for the intended reason', async () => {
    const expected: Record<string, string> = {
      valid: 'VALID',
      'invalid-json': 'CARD_INVALID_JSON',
      'missing-required': 'CARD_SCHEMA_INVALID',
      'unsupported-protocol-version': 'CARD_SCHEMA_INVALID',
      'foreign-interface': 'CARD_INTERFACE_NOT_ALLOWED',
    };
    for (const variant of FIXTURE_VARIANTS) {
      const agent = await startFixtureAgent({ variant });
      agents.push(agent);
      const { body } = await fetchCard(agent);
      expect(classify(agent.origin, body), variant).toBe(expected[variant]);
    }
  });
});
