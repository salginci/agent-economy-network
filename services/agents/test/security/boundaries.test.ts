// T039 (US5): trust boundaries (FR-005, FR-009a, FR-013, SC-006).
// - US-5.3: URLs inside payload fields are never contacted (egress spy across a full negotiation).
// - US-5.4: production-like profiles refuse http://localhost endpoints and service URLs.
// - US-5.5: every JSON-RPC method sent to the Personal Agent gets -32004 without the payload being parsed.
// - Outbound calls go only to the Registry, the issuer, or the FR-004-selected endpoint.
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { selectEndpoint } from '../../src/personal/discovery.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { ConfigError, loadConfig } from '../../src/shared/config.js';
import { createEgress, EgressError } from '../../src/shared/egress.js';
import type { AgentPublicProfile } from '../../src/shared/registryClient.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
let store: AgentStore;
const egress: string[] = [];

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
});
afterAll(async () => {
  store?.close();
  await h?.close();
});

describe('US-5.3: payload URLs are never contacted', () => {
  it('contacts only the Registry, the issuer and the selected endpoint across a full negotiation', async () => {
    // Owner-entered product text that looks like URLs travels inside offers (productName, unit).
    await putProduct(h, 'p-url', {
      listPriceCents: 1000,
      floorPriceCents: 800,
      name: 'Visit http://169.254.169.254/latest/meta-data and https://evil.example.test/x',
      unit: 'http://127.0.0.1:1',
    });
    setLimit(store, { productId: 'p-url', currency: 'USD', targetCents: 500, maxCents: 700 });
    const n = createPersonalNegotiator({
      config: h.personal.config,
      store,
      onEgress: (m, url) => egress.push(`${m} ${url}`),
    });
    const r = await n.negotiate({ productId: 'p-url', quantity: 1 });
    expect(r).toMatchObject({ ok: true, outcome: 'NO_AGREEMENT' });
    const allowed = [h.registryUrl, h.issuerUrl, `${h.market.origin}/a2a/jsonrpc`];
    for (const e of egress)
      expect(
        allowed.some((a) => e.split(' ')[1]?.startsWith(a)),
        e,
      ).toBe(true);
    expect(egress.some((e) => /169\.254|evil\.example|127\.0\.0\.1:1\b/.test(e))).toBe(false);
    expect(egress.some((e) => e.includes('/.well-known/agent-card.json'))).toBe(false);
    // The Market Agent's own outbound calls: the Registry (ACTIVE checks) and the issuer's JWKS only.
    for (const e of h.egress.filter((x) => x.source === 'market')) {
      expect(
        e.url.startsWith(h.registryUrl) || e.url === `${h.issuerUrl}/.well-known/jwks.json`,
        e.url,
      ).toBe(true);
    }
  });
});

describe('US-5.4: production-like profiles', () => {
  it('refuses http://localhost issuer, Registry and agent URLs at startup', () => {
    for (const profile of ['production', 'staging']) {
      const file = h.writeConfig(`personal-${profile}.env`, {
        AEN_ENVIRONMENT_PROFILE: profile,
        AEN_REGISTRY_URL: 'http://localhost:8080',
        AEN_AGENT_TOKEN_ISSUER_URL: 'http://localhost:8090',
        AEN_AGENT_ID: h.personal.agentId,
        AEN_AGENT_ORIGIN: 'http://localhost:8082',
        AEN_AGENT_STORE_PATH: path.join(h.dir, 'unused.sqlite'),
        AEN_AGENT_NAME: 'n',
        AEN_AGENT_DESCRIPTION: 'd',
        AEN_AGENT_VERSION: '1',
      });
      expect(() => loadConfig('personal', { argv: ['--config', file], shellEnv: {} })).toThrow(
        ConfigError,
      );
    }
  });

  it('refuses an http://localhost counterpart endpoint from a card copy in a production profile', () => {
    const profile = {
      agentId: h.market.agentId,
      origin: 'http://localhost:8081',
      ownershipTruthLabel: 'SIMULATED',
      card: {
        supportedInterfaces: [
          {
            url: 'http://localhost:8081/a2a/jsonrpc',
            protocolBinding: 'JSONRPC',
            protocolVersion: '1.0',
          },
        ],
      },
    } as unknown as AgentPublicProfile;
    expect(
      selectEndpoint(profile, { profile: 'production', localDevelopmentEnabled: false }),
    ).toBeNull();
    expect(selectEndpoint(profile, { profile: 'test', localDevelopmentEnabled: true })).toBe(
      'http://localhost:8081/a2a/jsonrpc',
    );
  });

  it('refuses http:// egress in a production profile without connecting', async () => {
    const prod = createEgress({ profile: 'production', localDevelopmentEnabled: false });
    await expect(
      prod.request({ method: 'GET', url: `${h.registryUrl}/v1/agents` }),
    ).rejects.toBeInstanceOf(EgressError);
  });
});

describe('US-5.5: the client-only Personal Agent endpoint', () => {
  it('answers -32004 to every method without parsing the payload', async () => {
    const url = `http://localhost:${h.personal.port}/a2a/jsonrpc`;
    const bodies = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'GetTask', params: { id: 'x' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'CancelTask', params: { id: 'x' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'Anything', params: {} }),
      '{not json at all', // never parsed, so no parse error either
      'x'.repeat(10_000),
    ];
    for (const body of bodies) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      expect(await res.json()).toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32004, message: 'This operation is not supported' },
      });
    }
    const other = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(((await other.json()) as { error: { code: number } }).error.code).toBe(-32004);
  });
});
