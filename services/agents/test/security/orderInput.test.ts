// T030 (Feature 003, US1): order input and authentication boundaries (Q2, FR-002, FR-004, US2-AC3).
// Buyer payloads carry no commercial terms and no owner ID; terms in Message.metadata are ignored;
// order requests are authenticated exactly like Feature 002 requests (401 / 403 / 503) and a refused
// request creates no order state. Two controlled Market runtimes trust a test issuer: one uses the
// real Registry (401, 403), the other an unreachable Registry (503, fail closed).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMarketRuntime, type MarketRuntime } from '../../src/market/runtime.js';
import { loadConfig } from '../../src/shared/config.js';
import { buyerToken, putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { captureLogger } from '../support/logCapture.js';
import {
  ORDER_HEADER,
  agreedNegotiation,
  errorOf,
  orderMessage,
  orderStateSnapshot,
  sendOrder,
  stockOf,
  type AgreedIds,
} from '../support/order.js';
import { freePort } from '../support/processes.js';

let h: Harness;
let token: string;
let agreed: AgreedIds;
let jwks: http.Server;
let issuer: string;
let key: { kid: string; privateKey: CryptoKey; jwk: JWK };
let withRegistry: { rt: MarketRuntime; url: string };
let registryDown: { rt: MarketRuntime; url: string };

async function controlled(name: string, registryUrl: string) {
  const port = await freePort();
  const config = loadConfig('market', {
    argv: [
      '--config',
      h.writeConfig(`${name}.env`, {
        AEN_ENVIRONMENT_PROFILE: 'test',
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
        AEN_REGISTRY_URL: registryUrl,
        AEN_AGENT_TOKEN_ISSUER_URL: issuer,
        AEN_HTTP_PORT: String(port),
        AEN_AGENT_ID: h.market.agentId,
        AEN_AGENT_ORIGIN: `http://localhost:${port}`,
        AEN_AGENT_STORE_PATH: path.join(h.dir, `${name}.sqlite`),
        AEN_AGENT_NAME: 'Controlled market',
        AEN_AGENT_DESCRIPTION: 'Test-only',
        AEN_AGENT_VERSION: '0.1.0',
      }),
    ],
    shellEnv: {},
  });
  const rt = await createMarketRuntime(config, { logger: captureLogger().logger });
  await rt.listen();
  return { rt, url: `http://localhost:${port}` };
}

async function signed(claims: { aud?: string; sub?: string; exp?: number } = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: key.kid, typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(claims.aud ?? h.market.agentId)
    .setSubject(claims.sub ?? h.personal.agentId)
    .setIssuedAt(now)
    .setNotBefore(now)
    .setExpirationTime(claims.exp ?? now + 300)
    .setJti('0193f4e0-0000-7000-8000-0000000000e1')
    .sign(key.privateKey);
}

beforeAll(async () => {
  h = await startHarness();
  token = await buyerToken(h);
  await putProduct(h, 'in-item', { listPriceCents: 800, floorPriceCents: 700, stockQuantity: 6 });
  agreed = await agreedNegotiation(h, { productId: 'in-item', quantity: 2, token });
  const pair = await generateKeyPair('ES256');
  const pub = await exportJWK(pair.publicKey);
  const kid = await calculateJwkThumbprint(pub);
  key = { kid, privateKey: pair.privateKey, jwk: { ...pub, kid, alg: 'ES256', use: 'sig' } };
  jwks = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ keys: [key.jwk] }));
  });
  await new Promise<void>((r) => jwks.listen(0, '127.0.0.1', r));
  issuer = `http://localhost:${(jwks.address() as AddressInfo).port}`;
  withRegistry = await controlled('order-auth', h.registryUrl);
  registryDown = await controlled('order-auth-down', `http://localhost:${await freePort()}`);
});
afterAll(async () => {
  await withRegistry?.rt.close();
  await registryDown?.rt.close();
  jwks?.closeAllConnections();
  await new Promise<void>((r) => (jwks ? jwks.close(() => r()) : r()));
  await h?.close();
});

const CONTRACT = { code: -32602, reason: 'ORDER_CONTRACT_INVALID', domain: 'aen.order' };

describe('FR-002: buyer payloads carry no commercial terms and no owner ID', () => {
  it.each([
    ['productId', { productId: 'in-item' }],
    ['quantity', { quantity: 1 }],
    ['unitPrice', { unitPrice: { currency: 'USD', amountCents: 1 } }],
    ['totalPrice', { totalPrice: { currency: 'USD', amountCents: 1 } }],
    ['ownerId', { ownerId: 'owner-1' }],
    ['buyerAgentId', { buyerAgentId: '0193f4e0-0000-7000-8000-000000000123' }],
  ])('%s → -32602 ORDER_CONTRACT_INVALID, no task and no state change', async (_l, extra) => {
    const before = orderStateSnapshot(h);
    const stock = await stockOf(h, 'in-item');
    expect(
      errorOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed, { extra }))),
    ).toEqual(CONTRACT);
    expect(orderStateSnapshot(h)).toEqual(before);
    expect(await stockOf(h, 'in-item')).toBe(stock);
  });

  it('terms in Message.metadata are ignored: the order uses the agreement, the buyer is the token subject', async () => {
    const body = orderMessage('PLACE_ORDER', agreed) as {
      params: { message: Record<string, unknown> };
    };
    body.params.message['metadata'] = {
      quantity: 99,
      unitPrice: { currency: 'USD', amountCents: 1 },
      productId: 'other',
      ownerId: 'someone',
      buyerAgentId: 'someone-else',
    };
    const r = await sendOrder(h, token, body);
    const task = (r.json['result'] as { task: { status: { state: string } } }).task;
    expect(task.status.state).toBe('TASK_STATE_COMPLETED');
    const order = h.market.runtime.store.db
      .prepare('SELECT * FROM market_order WHERE negotiation_id = ?')
      .get(agreed.negotiationId) as Record<string, unknown>;
    expect(order).toMatchObject({
      product_id: 'in-item',
      quantity: 2,
      unit_price_cents: agreed.unitPriceCents,
      total_cents: agreed.totalCents,
      buyer_agent_id: h.personal.agentId,
    });
  });
});

describe('FR-004: order requests are authenticated like Feature 002 requests; refusals leave no state', () => {
  const orderState = (rt: MarketRuntime) =>
    ['processed_message', 'order_task', 'market_order'].map(
      (t) => (rt.store.db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c,
    );
  const post = async (url: string, authorization: string | undefined) =>
    fetch(`${url}/a2a/jsonrpc`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'a2a-version': '1.0',
        'a2a-extensions': ORDER_HEADER,
        ...(authorization !== undefined ? { authorization } : {}),
      },
      body: JSON.stringify(orderMessage('PLACE_ORDER', agreed)),
    });

  it('missing, malformed, expired and wrong-audience tokens → identical 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const cases = [
      undefined,
      'Bearer not.a.jwt',
      `Bearer ${await signed({ exp: now - 61 })}`,
      `Bearer ${await signed({ aud: h.personal.agentId })}`,
    ];
    const bodies = new Set<string>();
    for (const auth of cases) {
      const res = await post(withRegistry.url, auth);
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
    expect(orderState(withRegistry.rt)).toEqual([0, 0, 0]);
  });

  it('a caller that is not ACTIVE → 403', async () => {
    const pending = await h.registry.register('http://localhost:9', 'someone-pending');
    const res = await post(withRegistry.url, `Bearer ${await signed({ sub: pending.agentId })}`);
    expect(res.status).toBe(403);
    expect(orderState(withRegistry.rt)).toEqual([0, 0, 0]);
  });

  it('Registry unavailable for the ACTIVE check → 503 (fail closed)', async () => {
    const res = await post(registryDown.url, `Bearer ${await signed()}`);
    expect(res.status).toBe(503);
    expect(orderState(registryDown.rt)).toEqual([0, 0, 0]);
  });
});
