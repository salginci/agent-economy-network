// SPDX-License-Identifier: Apache-2.0
// T030 (US1): discover and validate a counterpart (FR-001–FR-005, C-003, D-043). The Personal Agent
// finds ACTIVE Market Agents through the Registry, re-checks ACTIVE status, and selects the JSON-RPC
// 1.0 endpoint from the Registry's verified card copy. It never fetches the live card.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildCard } from '@aen/registry/test-support/agentFixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discoverCounterpart } from '../../src/personal/discovery.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { createEgress } from '../../src/shared/egress.js';
import { exportEvents } from '../../src/shared/events.js';
import { RegistryClient } from '../../src/shared/registryClient.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
let store: AgentStore;
const requests: string[] = [];
const fixtures: http.Server[] = [];

function personalEgress() {
  return createEgress({
    profile: h.personal.config.profile,
    localDevelopmentEnabled: h.personal.config.localDevelopmentEnabled,
    onRequest: (_m, url) => requests.push(url),
  });
}

function personalRegistry(): RegistryClient {
  return new RegistryClient({ baseUrl: h.personal.config.registryUrl, egress: personalEgress() });
}

/** Serves a card for an extra agent on a loopback port, then activates it through the Registry. */
async function activateFixture(
  card: (origin: string) => Record<string, unknown>,
  owner: string,
): Promise<string> {
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fixtures.push(server);
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  const body = JSON.stringify(card(origin));
  server.on('request', (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
  return h.activate(origin, owner);
}

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
});

afterAll(async () => {
  store?.close();
  for (const s of fixtures) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  await h?.close();
});

const deps = () => ({
  registry: personalRegistry(),
  egress: personalEgress(),
  store,
  selfAgentId: h.personal.agentId,
  localDevelopmentEnabled: h.personal.config.localDevelopmentEnabled,
  profile: h.personal.config.profile,
});

describe('US-1.1: discovery by skill', () => {
  it('selects the ACTIVE Market Agent and its verified JSON-RPC 1.0 endpoint', async () => {
    requests.length = 0;
    const r = await discoverCounterpart(deps(), { negotiationId: 'n-us11' });
    expect(r).toEqual({
      ok: true,
      counterpart: {
        agentId: h.market.agentId,
        origin: h.market.origin,
        endpointUrl: `${h.market.origin}/a2a/jsonrpc`,
        ownershipTruthLabel: 'SIMULATED',
      },
    });
    const events = exportEvents(store, { negotiationId: 'n-us11' });
    expect(events.map((e) => e.eventType)).toEqual([
      'COUNTERPART_DISCOVERED',
      'COUNTERPART_VALIDATED',
    ]);
    expect(events[0]?.summary).toMatchObject({
      counterpartAgentId: h.market.agentId,
      endpointUrl: `${h.market.origin}/a2a/jsonrpc`,
      ownershipTruthLabel: 'SIMULATED',
    });
    // Only Registry calls: discovery and the ACTIVE re-check (C-003: no live card fetch).
    expect(requests.every((u) => u.startsWith(h.registryUrl))).toBe(true);
    expect(requests.some((u) => u.includes('/.well-known/agent-card.json'))).toBe(false);
    expect(requests).toEqual([
      `${h.registryUrl}/v1/agents?skillId=grocery-price-negotiation&limit=20`,
      `${h.registryUrl}/v1/agents/${h.market.agentId}`,
    ]);
  });
});

describe('D-043: self-negotiation', () => {
  it('refuses a counterpart whose ID equals the agent’s own ID', async () => {
    const r = await discoverCounterpart(
      { ...deps(), selfAgentId: h.market.agentId },
      { negotiationId: 'n-self' },
    );
    expect(r).toEqual({ ok: false, reason: 'NO_COUNTERPART_FOUND' });
    const types = exportEvents(store, { negotiationId: 'n-self' }).map((e) => [
      e.eventType,
      e.summary['reason'],
    ]);
    expect(types).toEqual([
      ['COUNTERPART_REJECTED', 'SELF_NEGOTIATION_REFUSED'],
      ['NO_COUNTERPART_FOUND', undefined],
    ]);
  });
});

describe('US-1.3 and US-1.2: non-ACTIVE agents and no match', () => {
  it('does not contact an agent pending verification after an origin change', async () => {
    const id = await activateFixture(
      (origin) =>
        buildCard(
          origin,
          { skills: [{ id: 'grocery-price-negotiation', name: 'n', description: 'd', tags: [] }] },
          [{ url: `${origin}/a2a/jsonrpc`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
        ),
      'fixture-owner-2',
    );
    await expect(h.changeOrigin(id, 'fixture-owner-2', 'http://localhost:1')).rejects.toThrow(
      /KEY_AUTHORIZATION_REQUIRED/,
    );
    await h.deactivate(id, 'fixture-owner-2');
    requests.length = 0;
    const r = await discoverCounterpart(deps(), { negotiationId: 'n-us13a' });
    expect(r.ok && r.counterpart.agentId).toBe(h.market.agentId);
    expect(requests.some((u) => u.includes(id))).toBe(false);
  });

  it('finds no counterpart once the Market Agent is deactivated, without contacting it', async () => {
    await h.deactivate(h.market.agentId, h.market.ownerSubject);
    requests.length = 0;
    const r = await discoverCounterpart(deps(), { negotiationId: 'n-us12' });
    expect(r).toEqual({ ok: false, reason: 'NO_COUNTERPART_FOUND' });
    expect(exportEvents(store, { negotiationId: 'n-us12' }).map((e) => e.eventType)).toEqual([
      'NO_COUNTERPART_FOUND',
    ]);
    expect(requests.every((u) => u.startsWith(h.registryUrl))).toBe(true);
    expect(requests.some((u) => u.startsWith(h.market.origin))).toBe(false);
  });
});

describe('US-1.4: card copy without a qualifying interface', () => {
  it('rejects an ACTIVE agent whose card has no JSON-RPC protocolVersion 1.0 interface', async () => {
    // Runs after the Market Agent was deactivated, so the fixture is the only candidate.
    const id = await activateFixture(
      (origin) =>
        buildCard(
          origin,
          { skills: [{ id: 'grocery-price-negotiation', name: 'n', description: 'd', tags: [] }] },
          [{ url: `${origin}/rest`, protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' }],
        ),
      'fixture-owner-1',
    );
    requests.length = 0;
    const r = await discoverCounterpart(deps(), { negotiationId: 'n-us14' });
    expect(r).toEqual({ ok: false, reason: 'NO_COUNTERPART_FOUND' });
    expect(
      exportEvents(store, { negotiationId: 'n-us14' }).map((e) => [e.eventType, e.summary]),
    ).toEqual([
      ['COUNTERPART_REJECTED', { counterpartAgentId: id, reason: 'NO_QUALIFYING_INTERFACE' }],
      ['NO_COUNTERPART_FOUND', {}],
    ]);
    expect(requests.some((u) => !u.startsWith(h.registryUrl))).toBe(false);
  });
});
