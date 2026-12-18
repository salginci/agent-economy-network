// T026 (Feature 003): the D-052 live Agent Card check before every order message (FR-003a), and the
// shared send pipeline's wire format (D-047: both activation mechanisms). A loopback Market Agent
// double is activated through the real Feature 001 path; its served card can be changed per test,
// and it logs every inbound request. Negotiation (C-003) is checked to fetch no live card.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUIDv7 } from 'node:crypto';
import { buildCard } from '@aen/registry/test-support/agentFixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkLiveCard } from '../../src/personal/order/cardCheck.js';
import { createOrderClient } from '../../src/personal/order/client.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { buildOrderAgentMessage } from '../../src/shared/a2a/messages.js';
import { createEgress } from '../../src/shared/egress.js';
import { exportEvents } from '../../src/shared/events.js';
import { ORDER_NOTICE, type OrderBuyerPayload } from '../../src/shared/order/contract.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { NEGOTIATION_URI, ORDER_HEADER, ORDER_URI } from '../support/order.js';

interface Logged {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

let h: Harness;
let store: AgentStore;
let server: http.Server;
let origin: string;
let sellerId: string;
let card: Record<string, unknown>;
let cardResponse: { status: number; headers: Record<string, string>; body?: string } | undefined;
const inbound: Logged[] = [];
let observed: string[] = [];

/** A card like a Market Agent's: one JSON-RPC 1.0 interface, both extensions, no skill. */
function marketLikeCard(o: { extensions?: unknown[]; url?: string } = {}): Record<string, unknown> {
  const base = buildCard(origin, { skills: [] }, [
    { url: o.url ?? `${origin}/a2a/jsonrpc` },
  ]) as Record<string, unknown>;
  return {
    ...base,
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: o.extensions ?? [
        { uri: NEGOTIATION_URI, description: 'negotiation', required: true },
        { uri: ORDER_URI, description: 'order', required: false },
      ],
    },
  };
}

/** A contract-valid ORDER_RESPONSE task for whatever the double receives. */
function answer(body: string): string {
  const req = JSON.parse(body) as {
    id: string;
    params: {
      message: {
        contextId: string;
        referenceTaskIds: string[];
        parts: { data: { type: string; negotiationId: string } }[];
      };
    };
  };
  const m = req.params.message;
  const data = m.parts[0]?.data;
  const taskId = randomUUIDv7();
  const refused = data?.type === 'PLACE_ORDER';
  const payload = {
    contract: 'aen.order',
    version: '1.0',
    type: 'ORDER_RESPONSE',
    negotiationId: data?.negotiationId,
    truthLabel: 'LIVE',
    inResponseTo: data?.type,
    ...(refused ? { result: 'REFUSED', reason: 'INSUFFICIENT_STOCK' } : { result: 'NO_ORDER' }),
    respondedAt: new Date().toISOString(),
    notice: ORDER_NOTICE,
  };
  return JSON.stringify({
    jsonrpc: '2.0',
    id: req.id,
    result: {
      task: {
        id: taskId,
        contextId: m.contextId,
        status: {
          state: refused ? 'TASK_STATE_REJECTED' : 'TASK_STATE_COMPLETED',
          timestamp: new Date().toISOString(),
          message: buildOrderAgentMessage(payload, {
            messageId: randomUUIDv7(),
            taskId,
            contextId: m.contextId,
            referenceTaskIds: m.referenceTaskIds,
          }),
        },
      },
    },
  });
}

const agreed = { taskId: randomUUIDv7(), contextId: randomUUIDv7() };
let negotiationId: string;

function insertAgreement(): string {
  const id = randomUUIDv7();
  const now = new Date().toISOString();
  store.db
    .prepare(
      `INSERT INTO negotiation (negotiation_id, seller_agent_id, endpoint_url, seller_ownership_truth_label, task_id,
         context_id, product_id, quantity, state, task_state, outcome, agreed_unit_price_cents, agreed_total_cents,
         outcome_observed_by, created_at, updated_at)
       VALUES (?, ?, ?, 'SIMULATED', ?, ?, 'cc-item', 1, 'AGREED', 'TASK_STATE_COMPLETED', 'AGREED', 450, 450, 'BOTH', ?, ?)`,
    )
    .run(id, sellerId, `${origin}/a2a/jsonrpc`, randomUUIDv7(), randomUUIDv7(), now, now);
  return id;
}

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      inbound.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      if (req.url === '/.well-known/agent-card.json') {
        if (cardResponse !== undefined) {
          res.writeHead(cardResponse.status, cardResponse.headers);
          res.end(cardResponse.body ?? '');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(card));
        return;
      }
      if (req.method === 'POST' && req.url === '/a2a/jsonrpc') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(answer(body));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  card = marketLikeCard();
  sellerId = await h.activate(origin, 'double-seller-owner');
  void agreed;
});
afterAll(async () => {
  store?.close();
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  await h?.close();
});
beforeEach(() => {
  card = marketLikeCard();
  cardResponse = undefined;
  inbound.length = 0;
  observed = [];
  negotiationId = insertAgreement();
});

const client = () =>
  createOrderClient({
    config: h.personal.config,
    store,
    onEgress: (method, url) => observed.push(`${method} ${url}`),
  });
const place = (nid = negotiationId): OrderBuyerPayload => ({
  contract: 'aen.order',
  version: '1.0',
  type: 'PLACE_ORDER',
  negotiationId: nid,
  truthLabel: 'LIVE',
});
const posts = () => inbound.filter((r) => r.method === 'POST' && r.url === '/a2a/jsonrpc');
const cardGets = () =>
  inbound.filter((r) => r.method === 'GET' && r.url === '/.well-known/agent-card.json');
const outboundCount = () =>
  (
    store.db
      .prepare('SELECT COUNT(*) AS c FROM outbound_message WHERE negotiation_id = ?')
      .get(negotiationId) as {
      c: number;
    }
  ).c;
const cardEvents = () =>
  exportEvents(store, { negotiationId }).filter(
    (e) =>
      (e.eventType === 'COUNTERPART_VALIDATED' || e.eventType === 'COUNTERPART_REJECTED') &&
      e.summary['cardSource'] === 'LIVE_CARD',
  );

async function blocked(reason: string) {
  const r = await client().send(negotiationId, place(), {});
  expect(r).toMatchObject({ ok: false, reason });
  expect(posts()).toHaveLength(0);
  expect(outboundCount()).toBe(0);
  const events = cardEvents();
  expect(events.at(-1)).toMatchObject({ eventType: 'COUNTERPART_REJECTED', summary: { reason } });
  expect(JSON.stringify(events)).not.toContain('"supportedInterfaces"'); // the card body is not stored
}

describe('1. valid card with the order extension → proceeds, with both activation mechanisms', () => {
  it('sends the order with the exact header and Message.extensions = [order URI]', async () => {
    const r = await client().send(negotiationId, place(), {});
    expect(r.ok).toBe(true);
    expect(posts()).toHaveLength(1);
    const post = posts()[0] as Logged;
    expect(post.headers['a2a-extensions']).toBe(ORDER_HEADER);
    expect(post.headers['a2a-version']).toBe('1.0');
    const message = (JSON.parse(post.body) as { params: { message: Record<string, unknown> } })
      .params.message;
    expect(message['extensions']).toEqual([ORDER_URI]);
    expect(message).not.toHaveProperty('taskId');
    expect(cardEvents().at(-1)).toMatchObject({ eventType: 'COUNTERPART_VALIDATED' });
  });
});

describe('2–5. blocked cards', () => {
  it('2. valid card without the order extension', async () => {
    card = marketLikeCard({
      extensions: [{ uri: NEGOTIATION_URI, description: 'n', required: true }],
    });
    await blocked('ORDER_EXTENSION_NOT_ADVERTISED');
  });

  it('2b. valid card with no extensions at all', async () => {
    card = marketLikeCard({ extensions: [] });
    await blocked('ORDER_EXTENSION_NOT_ADVERTISED');
  });

  it('3. card interface differs from the Registry-verified endpoint', async () => {
    card = marketLikeCard({ url: `${origin}/other/jsonrpc` });
    await blocked('COUNTERPART_CARD_ENDPOINT_MISMATCH');
  });

  it.each([
    ['not JSON', '{not json'],
    ['schema-invalid', JSON.stringify({ name: 'x' })],
    [
      'over the card limits',
      JSON.stringify({ ...marketLikeCard(), description: 'x'.repeat(5000) }),
    ],
  ])('4. invalid card: %s', async (_l, body) => {
    cardResponse = { status: 200, headers: { 'content-type': 'application/json' }, body };
    await blocked('COUNTERPART_CARD_INVALID');
  });

  it.each([
    ['500', { status: 500, headers: { 'content-type': 'application/json' }, body: '{}' }],
    ['404', { status: 404, headers: { 'content-type': 'application/json' }, body: '{}' }],
    [
      'non-JSON content type',
      { status: 200, headers: { 'content-type': 'text/html' }, body: '<html>' },
    ],
  ])('5. fetch failure: %s', async (_l, resp) => {
    cardResponse = resp;
    await blocked('COUNTERPART_CARD_UNAVAILABLE');
  });

  it('5b. connection refused', async () => {
    const dead = http.createServer();
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
    const port = (dead.address() as AddressInfo).port;
    await new Promise<void>((r) => dead.close(() => r()));
    const egress = createEgress({ profile: 'test', localDevelopmentEnabled: true });
    const r = await checkLiveCard(
      { egress, store },
      {
        negotiationId,
        sellerAgentId: sellerId,
        origin: `http://localhost:${port}`,
        endpointUrl: `http://localhost:${port}/a2a/jsonrpc`,
      },
    );
    expect(r).toEqual({ ok: false, reason: 'COUNTERPART_CARD_UNAVAILABLE' });
  });
});

describe('6. egress protections still enforced', () => {
  it.each([301, 302, 307])(
    'a %i redirect is refused and its target is never requested',
    async (status) => {
      cardResponse = {
        status,
        headers: { location: `${origin}/elsewhere.json`, 'content-type': 'application/json' },
      };
      await blocked('COUNTERPART_CARD_UNAVAILABLE');
      expect(inbound.some((r) => r.url === '/elsewhere.json')).toBe(false);
    },
  );

  it('an oversize body is refused', async () => {
    cardResponse = {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(300 * 1024) }),
    };
    await blocked('COUNTERPART_CARD_UNAVAILABLE');
  });

  it('in a production-like profile a loopback origin is forbidden before any request', async () => {
    const egress = createEgress({ profile: 'production', localDevelopmentEnabled: false });
    const before = inbound.length;
    const port = new URL(origin).port;
    const r = await checkLiveCard(
      { egress, store },
      {
        negotiationId,
        sellerAgentId: sellerId,
        origin: `https://localhost:${port}`,
        endpointUrl: `https://localhost:${port}/a2a/jsonrpc`,
      },
    );
    expect(r).toEqual({ ok: false, reason: 'COUNTERPART_CARD_UNAVAILABLE' });
    expect(inbound.length).toBe(before);
  });

  it('identifies itself as AEN-Agent, never the Registry verifier', async () => {
    await client().send(negotiationId, place(), {});
    const ua = String(cardGets()[0]?.headers['user-agent']);
    expect(ua).toMatch(/^AEN-Agent\//);
    expect(ua).not.toMatch(/Registry/i);
  });
});

describe('7. ordering: nothing is sent before the card is verified', () => {
  it('Registry profile → card → token → order POST', async () => {
    await client().send(negotiationId, place(), {});
    const kinds = observed.map((o) =>
      o.includes('/v1/agents/')
        ? 'registry'
        : o.endsWith('/.well-known/agent-card.json')
          ? 'card'
          : o.includes('/v1/agent-tokens')
            ? 'token'
            : o.endsWith('/a2a/jsonrpc')
              ? 'order'
              : `other:${o}`,
    );
    expect(kinds).toEqual(['registry', 'card', 'token', 'order']);
  });
});

describe('8. every order message performs the check; nothing is cached', () => {
  it('PLACE, GET, CANCEL and a stored resend each fetch the card immediately before their POST', async () => {
    const c = client();
    const payloads: OrderBuyerPayload[] = [
      place(),
      {
        contract: 'aen.order',
        version: '1.0',
        type: 'GET_ORDER',
        negotiationId,
        truthLabel: 'LIVE',
      },
      {
        contract: 'aen.order',
        version: '1.0',
        type: 'CANCEL_ORDER',
        negotiationId,
        truthLabel: 'LIVE',
        orderId: randomUUIDv7(),
      },
    ];
    for (const p of payloads) await c.send(negotiationId, p, {});
    // A stored body that never got an answer, resent once (reconciliation).
    const messageId = randomUUIDv7();
    store.db
      .prepare(
        'INSERT INTO outbound_message (message_id, negotiation_id, payload_json, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(
        messageId,
        negotiationId,
        (posts()[0] as Logged).body.replace(/"messageId":"[^"]+"/, `"messageId":"${messageId}"`),
        new Date().toISOString(),
      );
    await c.resend(negotiationId, messageId);
    const sequence = inbound.map((r) =>
      r.url === '/.well-known/agent-card.json' ? 'card' : 'post',
    );
    expect(sequence).toEqual(['card', 'post', 'card', 'post', 'card', 'post', 'card', 'post']);
  });

  it('a card that stops advertising the extension blocks the next message', async () => {
    const c = client();
    expect((await c.send(negotiationId, place(), {})).ok).toBe(true);
    card = marketLikeCard({
      extensions: [{ uri: NEGOTIATION_URI, description: 'n', required: true }],
    });
    const r = await c.send(negotiationId, { ...place(), type: 'GET_ORDER' }, {});
    expect(r).toMatchObject({ ok: false, reason: 'ORDER_EXTENSION_NOT_ADVERTISED' });
    expect(posts()).toHaveLength(1);
  });
});

describe('9. negotiation keeps C-003: no live card fetch', () => {
  it('a full Feature 002 negotiation and its cancellation fetch no Agent Card', async () => {
    await putProduct(h, 'cc-neg', { listPriceCents: 400, floorPriceCents: 300 });
    setLimit(store, { productId: 'cc-neg', currency: 'USD', targetCents: 450, maxCents: 500 });
    const urls: string[] = [];
    const negotiator = createPersonalNegotiator({
      config: h.personal.config,
      store,
      onEgress: (_m, url) => urls.push(url),
    });
    const r = await negotiator.negotiate({ productId: 'cc-neg', quantity: 1 });
    expect(r.ok).toBe(true);
    await negotiator.cancel(r.negotiationId);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter((u) => u.endsWith('/.well-known/agent-card.json'))).toEqual([]);
  });
});
