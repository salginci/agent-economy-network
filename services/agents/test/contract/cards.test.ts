// SPDX-License-Identifier: Apache-2.0
// T027: Agent Cards (D-039, C-005, FR-009, FR-009a; contracts/agent-cards.md,
// contracts/negotiation-extension.md §5). Cards are technical only and must pass Feature 001 card
// validation and the interface policy; the served Market Agent card must match the negotiation
// contract's security and extension requirements.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkSupportedInterfaces } from '@aen/registry/a2a/interfacePolicy';
import { validateAgentCard } from '@aen/registry/a2a/validateCard';
import { normalizeOrigin } from '@aen/registry/origin/normalize';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMarketServer } from '../../src/market/server.js';
import { MARKET_MIGRATIONS } from '../../src/market/store/schema.js';
import { buildPersonalServer } from '../../src/personal/server.js';
import {
  NEGOTIATION_EXTENSION_URI,
  NEGOTIATION_SKILL_ID,
} from '../../src/shared/negotiation/contract.js';
import { createLogger } from '../../src/shared/logger.js';
import { ORDER_EXTENSION_URI } from '../../src/shared/order/contract.js';
import { RegistryClient } from '../../src/shared/registryClient.js';
import { openStore, type AgentStore } from '../../src/shared/store/sqlite.js';
import type { MarketConfig, PersonalConfig } from '../../src/shared/config.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-cards-test-'));
const logger = createLogger({ level: 'silent' });
const base = {
  configPath: path.join(dir, 'x.env'),
  profile: 'test' as const,
  localDevelopmentEnabled: true,
  logLevel: 'silent' as const,
  registryUrl: 'http://localhost:8080',
  issuerUrl: 'http://localhost:8090',
  httpHost: '127.0.0.1',
  agentName: 'Test agent',
  agentDescription: 'Test-only agent',
  agentVersion: '0.1.0',
};
const marketConfig: MarketConfig = {
  ...base,
  kind: 'market',
  httpPort: 8081,
  agentId: randomUUID(),
  agentOrigin: 'http://localhost:8081',
  storePath: path.join(dir, 'market.sqlite'),
  expirySweepIntervalSeconds: 30,
};
const personalConfig: PersonalConfig = {
  ...base,
  kind: 'personal',
  httpPort: 8082,
  agentId: randomUUID(),
  agentOrigin: 'http://localhost:8082',
  storePath: path.join(dir, 'personal.sqlite'),
  ownerCredential: undefined,
};

let store: AgentStore;
let market: FastifyInstance;
let personal: FastifyInstance;

beforeAll(async () => {
  store = openStore({
    path: marketConfig.storePath,
    role: 'MARKET_AGENT',
    agentId: marketConfig.agentId,
    migrations: MARKET_MIGRATIONS,
  });
  const registry = new RegistryClient({
    baseUrl: marketConfig.registryUrl,
    egress: { request: () => Promise.reject(new Error('no egress in card tests')) },
  });
  market = await buildMarketServer({
    config: marketConfig,
    store,
    registry,
    logger,
    authenticator: {
      authenticate: () => Promise.resolve({ ok: false, kind: 'REFUSED', status: 401 }),
    },
  });
  personal = await buildPersonalServer({ config: personalConfig, logger });
});

afterAll(async () => {
  await market?.close();
  await personal?.close();
  store?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function servedCard(
  app: FastifyInstance,
): Promise<{ body: string; json: Record<string, unknown>; type: string }> {
  const res = await app.inject({ method: 'GET', url: '/.well-known/agent-card.json' });
  expect(res.statusCode).toBe(200);
  return { body: res.body, json: res.json(), type: String(res.headers['content-type']) };
}

function passesFeature001(body: string, origin: string): void {
  const validation = validateAgentCard(body);
  expect(validation.ok).toBe(true);
  const normalized = normalizeOrigin(origin, { localDevelopmentEnabled: true });
  if (!validation.ok || !normalized.ok) throw new Error('unreachable');
  expect(
    checkSupportedInterfaces(validation.snapshot.supportedInterfaces, normalized.origin),
  ).toEqual({ ok: true });
}

describe('Market Agent card', () => {
  it('passes Feature 001 card validation and the interface policy', async () => {
    const { body, type } = await servedCard(market);
    expect(type).toMatch(/^application\/json/);
    passesFeature001(body, marketConfig.agentOrigin);
  });

  it('declares one JSON-RPC 1.0 interface at <origin>/a2a/jsonrpc and the negotiation skill', async () => {
    const { json } = await servedCard(market);
    expect(json['supportedInterfaces']).toEqual([
      {
        url: 'http://localhost:8081/a2a/jsonrpc',
        protocolBinding: 'JSONRPC',
        protocolVersion: '1.0',
      },
    ]);
    expect(json['skills']).toEqual([
      {
        id: NEGOTIATION_SKILL_ID,
        name: 'Grocery price negotiation',
        description: "Quotes and negotiates USD prices for products in this seller's catalog.",
        tags: ['negotiation', 'grocery'],
        inputModes: ['application/json'],
        outputModes: ['application/json'],
      },
    ]);
    expect(json).toMatchObject({
      name: base.agentName,
      description: base.agentDescription,
      version: base.agentVersion,
      defaultInputModes: ['application/json'],
      defaultOutputModes: ['application/json'],
    });
  });

  it('matches the negotiation contract: AEN-Signature scheme, security requirement and required extensions (D-064)', async () => {
    const { json } = await servedCard(market);
    expect(json['securitySchemes']).toEqual({
      aenSignature: {
        httpAuthSecurityScheme: {
          scheme: 'AEN-Signature',
          description:
            'AEN HTTP scheme; the proof is an RFC 9421 signature. See the signed-request extension.',
        },
      },
    });
    expect(json['securityRequirements']).toEqual([{ schemes: { aenSignature: { list: [] } } }]);
    expect(json['capabilities']).toEqual({
      streaming: false,
      pushNotifications: false,
      extensions: [
        {
          uri: 'urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82',
          description: 'AEN signed requests v1: RFC 9421, tag aen-a2a-v1, ecdsa-p256-sha256.',
          required: true,
        },
        {
          uri: NEGOTIATION_EXTENSION_URI,
          description:
            'AEN negotiation contract v1 (quote, offer, counteroffer, acceptance, outcome).',
          required: true,
        },
        {
          uri: ORDER_EXTENSION_URI,
          description:
            'AEN order contract v1 (place, cancel and query orders from agreed negotiations).',
          required: false,
        },
      ],
    });
  });

  it('T015 (D-047): declares exactly the signed-request and negotiation (required) and order (optional) extensions, adds no skill', async () => {
    const { json } = await servedCard(market);
    const extensions = (
      json['capabilities'] as { extensions: { uri: string; required: boolean }[] }
    ).extensions;
    expect(extensions.map((e) => [e.uri, e.required])).toEqual([
      ['urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82', true],
      [NEGOTIATION_EXTENSION_URI, true],
      [ORDER_EXTENSION_URI, false],
    ]);
    expect((json['skills'] as { id: string }[]).map((x) => x.id)).toEqual([NEGOTIATION_SKILL_ID]);
  });

  it('T015 (D-039): the Registry verified-copy snapshot is unchanged: no extensions, same skills', async () => {
    const { body } = await servedCard(market);
    const validation = validateAgentCard(body);
    if (!validation.ok) throw new Error('card invalid');
    expect(validation.snapshot.capabilities).toEqual({
      streaming: false,
      pushNotifications: false,
    });
    expect(JSON.stringify(validation.snapshot)).not.toContain(ORDER_EXTENSION_URI);
    expect(validation.snapshot.skills.map((x) => x.id)).toEqual([NEGOTIATION_SKILL_ID]);
  });

  it('carries no commercial data', async () => {
    // The approved skill description mentions prices in prose; no field may carry commercial data.
    const { json } = await servedCard(market);
    const keys: string[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v !== null && typeof v === 'object') {
        for (const [k, child] of Object.entries(v)) {
          keys.push(k);
          walk(child);
        }
      } else if (typeof v === 'number') throw new Error(`numeric value in card: ${String(v)}`);
    };
    walk(json);
    expect(
      keys.filter((k) => /price|stock|cents|amount|inventory|catalog|product/i.test(k)),
    ).toEqual([]);
  });
});

describe('Personal Agent card (client-only)', () => {
  it('passes Feature 001 validation with no skills and no negotiation extension', async () => {
    const { body, json } = await servedCard(personal);
    passesFeature001(body, personalConfig.agentOrigin);
    expect(json['skills']).toEqual([]);
    expect(json['capabilities']).toEqual({ streaming: false, pushNotifications: false });
    expect(json).not.toHaveProperty('securitySchemes');
    expect(json['supportedInterfaces']).toEqual([
      {
        url: 'http://localhost:8082/a2a/jsonrpc',
        protocolBinding: 'JSONRPC',
        protocolVersion: '1.0',
      },
    ]);
  });
});
