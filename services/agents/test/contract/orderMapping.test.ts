// T067 (Feature 003): the complete A2A order mapping, table-driven (contracts/a2a-order-mapping.md
// §4 and §5; D-048, OD-10, FR-010, FR-021, FR-022a, FR-023). Every result row is asserted on both
// layers: the protocol task state, and the AEN result / reason / order presence, plus the stock effect
// and whether the answer is stored for replay. Every error row is asserted with its code, ErrorInfo
// reason and domain, and "not stored": nothing is written to processed_message or any order table.
// The two activation rows are distinct: -32008 (the required negotiation extension) and -32602
// ORDER_EXTENSION_NOT_ACTIVATED (the optional order extension, OD-10).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { randomUUIDv7 } from 'node:crypto';
import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMarketRuntime, type MarketRuntime } from '../../src/market/runtime.js';
import { loadConfig } from '../../src/shared/config.js';
import {
  buyerToken,
  payloads,
  putProduct,
  removeProduct,
  rpc,
  sendMessage,
  taskOf,
  type RpcResult,
} from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { captureLogger } from '../support/logCapture.js';
import {
  NEGOTIATION_URI,
  ORDER_HEADER,
  ORDER_URI,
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

beforeAll(async () => {
  h = await startHarness();
  token = await buyerToken(h);
});
afterAll(async () => h?.close());

const DAY = 24 * 60 * 60 * 1000;
let n = 0;
/** A fresh product (stock `stock`) and a genuine AGREED negotiation for `quantity` of it. */
async function agreement(stock = 5, quantity = 2): Promise<AgreedIds & { productId: string }> {
  const productId = `map-${++n}`;
  await putProduct(h, productId, {
    listPriceCents: 600,
    floorPriceCents: 500,
    stockQuantity: stock,
  });
  return { ...(await agreedNegotiation(h, { productId, quantity, token })), productId };
}
async function placedOrder() {
  const a = await agreement();
  const placed = taskOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', a)));
  return { ...a, orderId: (placed.payload['order'] as { orderId: string }).orderId };
}
const processed = () =>
  (
    h.market.runtime.store.db.prepare('SELECT COUNT(*) AS c FROM processed_message').get() as {
      c: number;
    }
  ).c;

// ---------------------------------------------------------------------------------------------
// §4: result → task state, for every row.

interface ResultRow {
  readonly request: 'PLACE_ORDER' | 'CANCEL_ORDER' | 'GET_ORDER';
  readonly result: string;
  readonly reason?: string;
  readonly state: 'TASK_STATE_COMPLETED' | 'TASK_STATE_REJECTED';
  /** Whether the payload carries `order`, and its status if so. */
  readonly order: 'PLACED' | 'CANCELED' | null;
  /** Stock change caused by this request. */
  readonly stock: number;
  /** Sets up the state and returns the request to send and the product to watch. */
  readonly arrange: () => Promise<{
    body: Record<string, unknown>;
    productId: string;
    after?: () => void;
  }>;
}

const ROWS: readonly ResultRow[] = [
  {
    request: 'PLACE_ORDER',
    result: 'PLACED',
    state: 'TASK_STATE_COMPLETED',
    order: 'PLACED',
    stock: -2,
    arrange: async () => {
      const a = await agreement();
      return { body: orderMessage('PLACE_ORDER', a), productId: a.productId };
    },
  },
  {
    request: 'PLACE_ORDER',
    result: 'REFUSED',
    reason: 'NEGOTIATION_NOT_AGREED',
    state: 'TASK_STATE_REJECTED',
    order: null,
    stock: 0,
    arrange: async () => {
      const productId = `map-${++n}`;
      await putProduct(h, productId, {
        listPriceCents: 600,
        floorPriceCents: 500,
        stockQuantity: 5,
      });
      const nid = randomUUIDv7();
      const quote = taskOf(await rpc(h, token, sendMessage(payloads.quote(nid, productId, 1))));
      const ids = { negotiationId: nid, taskId: quote.id, contextId: quote.contextId };
      return { body: orderMessage('PLACE_ORDER', ids), productId };
    },
  },
  {
    request: 'PLACE_ORDER',
    result: 'REFUSED',
    reason: 'AGREEMENT_ORDER_WINDOW_EXPIRED',
    state: 'TASK_STATE_REJECTED',
    order: null,
    stock: 0,
    arrange: async () => {
      const a = await agreement();
      h.marketClock.advance(DAY); // exactly agreedAt + 24 h or later: expired (OD-5)
      return {
        body: orderMessage('PLACE_ORDER', a),
        productId: a.productId,
        after: () => h.marketClock.advance(-DAY),
      };
    },
  },
  {
    request: 'PLACE_ORDER',
    result: 'ALREADY_ORDERED',
    state: 'TASK_STATE_REJECTED',
    order: 'PLACED',
    stock: 0,
    arrange: async () => {
      const o = await placedOrder();
      return { body: orderMessage('PLACE_ORDER', o), productId: o.productId };
    },
  },
  {
    request: 'PLACE_ORDER',
    result: 'ALREADY_ORDERED',
    state: 'TASK_STATE_REJECTED',
    order: 'CANCELED',
    stock: 0,
    arrange: async () => {
      const o = await placedOrder();
      await sendOrder(h, token, orderMessage('CANCEL_ORDER', o, { orderId: o.orderId }));
      return { body: orderMessage('PLACE_ORDER', o), productId: o.productId };
    },
  },
  {
    request: 'PLACE_ORDER',
    result: 'REFUSED',
    reason: 'PRODUCT_REMOVED',
    state: 'TASK_STATE_REJECTED',
    order: null,
    stock: 0,
    arrange: async () => {
      const a = await agreement();
      await removeProduct(h, a.productId);
      return { body: orderMessage('PLACE_ORDER', a), productId: a.productId };
    },
  },
  {
    request: 'PLACE_ORDER',
    result: 'REFUSED',
    reason: 'INSUFFICIENT_STOCK',
    state: 'TASK_STATE_REJECTED',
    order: null,
    stock: 0,
    arrange: async () => {
      const a = await agreement(5, 2);
      await putProduct(h, a.productId, {
        listPriceCents: 600,
        floorPriceCents: 500,
        stockQuantity: 1,
      });
      return { body: orderMessage('PLACE_ORDER', a), productId: a.productId };
    },
  },
  {
    request: 'CANCEL_ORDER',
    result: 'CANCELED',
    state: 'TASK_STATE_COMPLETED',
    order: 'CANCELED',
    stock: 2,
    arrange: async () => {
      const o = await placedOrder();
      return {
        body: orderMessage('CANCEL_ORDER', o, { orderId: o.orderId }),
        productId: o.productId,
      };
    },
  },
  {
    request: 'CANCEL_ORDER',
    result: 'CANCELED',
    state: 'TASK_STATE_COMPLETED',
    order: 'CANCELED',
    stock: 2, // Q-R1: restored even though the product is removed
    arrange: async () => {
      const o = await placedOrder();
      await removeProduct(h, o.productId);
      return {
        body: orderMessage('CANCEL_ORDER', o, { orderId: o.orderId }),
        productId: o.productId,
      };
    },
  },
  {
    request: 'CANCEL_ORDER',
    result: 'ALREADY_CANCELED',
    state: 'TASK_STATE_COMPLETED',
    order: 'CANCELED',
    stock: 0,
    arrange: async () => {
      const o = await placedOrder();
      await sendOrder(h, token, orderMessage('CANCEL_ORDER', o, { orderId: o.orderId }));
      return {
        body: orderMessage('CANCEL_ORDER', o, { orderId: o.orderId }),
        productId: o.productId,
      };
    },
  },
  {
    request: 'GET_ORDER',
    result: 'FOUND',
    state: 'TASK_STATE_COMPLETED',
    order: 'PLACED',
    stock: 0,
    arrange: async () => {
      const o = await placedOrder();
      return { body: orderMessage('GET_ORDER', o), productId: o.productId };
    },
  },
  {
    request: 'GET_ORDER',
    result: 'NO_ORDER',
    state: 'TASK_STATE_COMPLETED',
    order: null,
    stock: 0,
    arrange: async () => {
      const a = await agreement();
      return { body: orderMessage('GET_ORDER', a), productId: a.productId };
    },
  },
];

describe('§4: every result row, on both layers', () => {
  it.each(ROWS.map((r, i) => [i + 1, r] as const))('row %i', async (_i, row) => {
    const { body, productId, after } = await row.arrange();
    const stock = await stockOf(h, productId);
    const stored = processed();
    let r: RpcResult;
    try {
      r = await sendOrder(h, token, body);
    } finally {
      after?.();
    }
    const task = taskOf(r);
    // Protocol layer.
    expect(task.state, row.result).toBe(row.state);
    // AEN commercial layer.
    expect(task.payload).toMatchObject({
      type: 'ORDER_RESPONSE',
      inResponseTo: row.request,
      result: row.result,
    });
    if (row.reason !== undefined) expect(task.payload['reason']).toBe(row.reason);
    else expect(task.payload['reason']).toBeUndefined();
    if (row.order === null) expect(task.payload['order']).toBeUndefined();
    else expect((task.payload['order'] as { status: string }).status).toBe(row.order);
    // Effects: stock, and every result (including REJECTED refusals) stored for replay.
    expect(await stockOf(h, productId)).toBe(stock + row.stock);
    expect(processed()).toBe(stored + 1);
    const replay = await sendOrder(h, token, body);
    expect(replay.json['result']).toEqual(r.json['result']);
    expect(await stockOf(h, productId)).toBe(stock + row.stock);
  });

  it('covers every row of a2a-order-mapping.md §4', () => {
    expect(ROWS.map((r) => `${r.request} ${r.result} ${r.reason ?? ''}`.trim())).toEqual(
      expect.arrayContaining([
        'PLACE_ORDER PLACED',
        'PLACE_ORDER REFUSED NEGOTIATION_NOT_AGREED',
        'PLACE_ORDER REFUSED AGREEMENT_ORDER_WINDOW_EXPIRED',
        'PLACE_ORDER ALREADY_ORDERED',
        'PLACE_ORDER REFUSED PRODUCT_REMOVED',
        'PLACE_ORDER REFUSED INSUFFICIENT_STOCK',
        'CANCEL_ORDER CANCELED',
        'CANCEL_ORDER ALREADY_CANCELED',
        'GET_ORDER FOUND',
        'GET_ORDER NO_ORDER',
      ]),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// §5: every error row. Each row arranges its state first; the failing request alone must then leave
// processed_message, order tasks, orders, order events and stock unchanged (never stored for replay).

interface ErrorRow {
  readonly name: string;
  readonly code: number;
  readonly reason: string | null;
  readonly domain: string | null;
  readonly arrange: () => Promise<() => Promise<RpcResult>>;
}

const ERRORS: readonly ErrorRow[] = [
  {
    name: 'A2A-Version wrong',
    code: -32009,
    reason: null,
    domain: null,
    arrange: async () => {
      const a = await agreement();
      return () =>
        rpc(h, token, orderMessage('PLACE_ORDER', a), {
          'a2a-version': '9.9',
          'a2a-extensions': ORDER_HEADER,
        });
    },
  },
  {
    name: 'the required negotiation extension missing from A2A-Extensions',
    code: -32008,
    reason: null,
    domain: null,
    arrange: async () => {
      const a = await agreement();
      return () =>
        sendOrder(h, token, orderMessage('PLACE_ORDER', a), { a2aExtensions: ORDER_URI });
    },
  },
  {
    name: 'the order URI missing from the header (OD-10)',
    code: -32602,
    reason: 'ORDER_EXTENSION_NOT_ACTIVATED',
    domain: 'aen.order',
    arrange: async () => {
      const a = await agreement();
      return () =>
        sendOrder(h, token, orderMessage('PLACE_ORDER', a), { a2aExtensions: NEGOTIATION_URI });
    },
  },
  {
    name: 'Message.extensions not exactly [order URI] (OD-10)',
    code: -32602,
    reason: 'ORDER_EXTENSION_NOT_ACTIVATED',
    domain: 'aen.order',
    arrange: async () => {
      const a = await agreement();
      return () =>
        sendOrder(
          h,
          token,
          orderMessage('PLACE_ORDER', a, { extensions: [ORDER_URI, NEGOTIATION_URI] }),
        );
    },
  },
  {
    name: 'schema violation: a commercial field',
    code: -32602,
    reason: 'ORDER_CONTRACT_INVALID',
    domain: 'aen.order',
    arrange: async () => {
      const a = await agreement();
      return () => sendOrder(h, token, orderMessage('PLACE_ORDER', a, { extra: { quantity: 1 } }));
    },
  },
  {
    name: 'negotiation unknown',
    code: -32001,
    reason: 'NEGOTIATION_NOT_FOUND',
    domain: 'aen.order',
    arrange: async () => {
      const a = await agreement();
      return () =>
        sendOrder(h, token, orderMessage('GET_ORDER', { ...a, negotiationId: randomUUIDv7() }));
    },
  },
  {
    name: 'order unknown (CANCEL_ORDER)',
    code: -32001,
    reason: 'ORDER_NOT_FOUND',
    domain: 'aen.order',
    arrange: async () => {
      const o = await placedOrder();
      return () =>
        sendOrder(h, token, orderMessage('CANCEL_ORDER', o, { orderId: randomUUIDv7() }));
    },
  },
  {
    name: 'correlation mismatch',
    code: -32602,
    reason: 'ORDER_CORRELATION_MISMATCH',
    domain: 'aen.order',
    arrange: async () => {
      const a = await agreement();
      return () =>
        sendOrder(h, token, orderMessage('PLACE_ORDER', a, { contextId: randomUUIDv7() }));
    },
  },
  {
    name: 'messageId reused with different content',
    code: -32602,
    reason: 'MESSAGE_ID_REUSED',
    // The shared Feature 002 duplicate-message rule, unchanged (research.md R-3 "unchanged"; the
    // order reasons of errors.ts exclude it): its ErrorInfo domain stays aen.negotiation.
    domain: 'aen.negotiation',
    arrange: async () => {
      const a = await agreement();
      const messageId = randomUUIDv7();
      await sendOrder(h, token, orderMessage('GET_ORDER', a, { messageId })); // stored
      return () => sendOrder(h, token, orderMessage('PLACE_ORDER', a, { messageId }));
    },
  },
  {
    name: 'unexpected processing error (rolled back)',
    code: -32603,
    reason: null,
    domain: null,
    arrange: async () => {
      const a = await agreement();
      return async () => {
        const db = h.market.runtime.store.db;
        db.exec(`CREATE TEMP TRIGGER map_fail BEFORE INSERT ON market_order
                 BEGIN SELECT RAISE(ABORT, 'test-injected failure'); END;`);
        try {
          return await sendOrder(h, token, orderMessage('PLACE_ORDER', a));
        } finally {
          db.exec('DROP TRIGGER temp.map_fail');
        }
      };
    },
  },
];

describe('§5: every JSON-RPC error row, with nothing stored and no state change', () => {
  it.each(ERRORS.map((e) => [e.name, e] as const))('%s', async (_n, row) => {
    const send = await row.arrange();
    const before = orderStateSnapshot(h);
    const r = await send();
    expect(r.status).toBe(200);
    const e = errorOf(r);
    expect(e.code).toBe(row.code);
    if (row.reason !== null)
      expect(e).toEqual({ code: row.code, reason: row.reason, domain: row.domain });
    expect(orderStateSnapshot(h)).toEqual(before);
  });

  it('-32008 and ORDER_EXTENSION_NOT_ACTIVATED stay two distinct rows (OD-10)', () => {
    const a = ERRORS.find((e) => e.code === -32008);
    const b = ERRORS.filter((e) => e.reason === 'ORDER_EXTENSION_NOT_ACTIVATED');
    expect(a?.reason).toBeNull();
    expect(b.length).toBe(2);
    expect(b.every((e) => e.code === -32602)).toBe(true);
  });

  it('an error is not stored: the corrected request with the same messageId is processed', async () => {
    const a = await agreement();
    const messageId = randomUUIDv7();
    const refused = await sendOrder(h, token, orderMessage('PLACE_ORDER', a, { messageId }), {
      a2aExtensions: NEGOTIATION_URI,
    });
    expect(errorOf(refused).reason).toBe('ORDER_EXTENSION_NOT_ACTIVATED');
    expect(
      taskOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', a, { messageId }))).payload[
        'result'
      ],
    ).toBe('PLACED');
  });
});

// ---------------------------------------------------------------------------------------------
// §5, HTTP rows: authentication and the ACTIVE check (Feature 002, unchanged), before any JSON-RPC
// processing. A controlled Market runtime trusts a test issuer; one uses the real Registry (401,
// 403), the other an unreachable Registry (503, fail closed).

describe('§5: HTTP 401, 403 and 503 rows', () => {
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
  const signed = async (sub = h.personal.agentId) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: key.kid, typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience(h.market.agentId)
      .setSubject(sub)
      .setIssuedAt(now)
      .setNotBefore(now)
      .setExpirationTime(now + 300)
      .setJti(randomUUIDv7())
      .sign(key.privateKey);
  };
  const post = async (url: string, authorization?: string) => {
    const res = await fetch(`${url}/a2a/jsonrpc`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'a2a-version': '1.0',
        'a2a-extensions': ORDER_HEADER,
        ...(authorization !== undefined ? { authorization } : {}),
      },
      body: JSON.stringify(
        orderMessage('PLACE_ORDER', {
          negotiationId: randomUUIDv7(),
          taskId: randomUUIDv7(),
          contextId: randomUUIDv7(),
        }),
      ),
    });
    return res.status;
  };
  const untouched = (rt: MarketRuntime) =>
    ['processed_message', 'order_task', 'market_order'].map(
      (t) => (rt.store.db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c,
    );

  beforeAll(async () => {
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
    withRegistry = await controlled('map-auth', h.registryUrl);
    registryDown = await controlled('map-auth-down', `http://localhost:${await freePort()}`);
  });
  afterAll(async () => {
    await withRegistry?.rt.close();
    await registryDown?.rt.close();
    jwks?.closeAllConnections();
    await new Promise<void>((r) => (jwks ? jwks.close(() => r()) : r()));
  });

  it('token missing or invalid → 401', async () => {
    expect(await post(withRegistry.url)).toBe(401);
    expect(await post(withRegistry.url, 'Bearer not.a.jwt')).toBe(401);
    expect(untouched(withRegistry.rt)).toEqual([0, 0, 0]);
  });

  it('caller not ACTIVE → 403', async () => {
    const pending = await h.registry.register('http://localhost:9', 'map-pending');
    expect(await post(withRegistry.url, `Bearer ${await signed(pending.agentId)}`)).toBe(403);
    expect(untouched(withRegistry.rt)).toEqual([0, 0, 0]);
  });

  it('Registry unavailable → 503 (fail closed)', async () => {
    expect(await post(registryDown.url, `Bearer ${await signed()}`)).toBe(503);
    expect(untouched(registryDown.rt)).toEqual([0, 0, 0]);
  });
});
