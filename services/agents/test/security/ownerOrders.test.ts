// SPDX-License-Identifier: Apache-2.0
// T053 (Feature 003, US5): the seller owner's order listing (US5-AC3; Q18, FR-018, FR-019, OD-2;
// R-9; contracts/market-agent-owner-orders.openapi.yaml, contracts/cli.md `orders`).
// GET /owner/v1/orders reuses the Feature 002 owner authentication unchanged: the credential is
// verified with the Registry against this Market Agent; no caller-supplied owner ID is accepted;
// failures are uniform (401, 404, 400, 503). Every response is checked against the contract. There
// is no seller cancellation route.
import { randomUUIDv7 } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOrdersCommand } from '../../src/cli/ordersCommand.js';
import { markCanceled } from '../../src/market/order/repository.js';
import { createMarketRuntime, type MarketRuntime } from '../../src/market/runtime.js';
import { loadConfig } from '../../src/shared/config.js';
import { ORDER_NOTICE } from '../../src/shared/order/contract.js';
import { buyerCaller, putProduct, type Caller } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { captureLogger } from '../support/logCapture.js';
import { FEATURE_003_CONTRACTS_DIR, loadContract } from '../support/openapi.js';
import { agreedNegotiation, orderMessage, sendOrder, type AgreedIds } from '../support/order.js';
import { freePort } from '../support/processes.js';

const contract = loadContract('market-agent-owner-orders.openapi.yaml', FEATURE_003_CONTRACTS_DIR);

let h: Harness;
let owner: string;
let token: Caller;
let placedIds: AgreedIds;
let canceledLater: AgreedIds;
let registryDown: MarketRuntime;
let registryDownPort: number;

beforeAll(async () => {
  h = await startHarness();
  owner = await h.ownerCredential(h.market.ownerSubject);
  token = await buyerCaller(h);
  await putProduct(h, 'oo-item', { listPriceCents: 900, floorPriceCents: 800, stockQuantity: 10 });
  placedIds = await agreedNegotiation(h, { productId: 'oo-item', quantity: 2, token });
  canceledLater = await agreedNegotiation(h, { productId: 'oo-item', quantity: 1, token });
  for (const ids of [placedIds, canceledLater]) {
    const r = await sendOrder(h, token, orderMessage('PLACE_ORDER', ids));
    if (r.status !== 200 || r.json['error'] !== undefined) throw new Error(r.text);
  }
  // A CANCELED order (test data only: cancellation itself is US7, T065). The guarded PLACED →
  // CANCELED repository change is applied directly so the listing's status filter can be exercised.
  const db = h.market.runtime.store.db;
  const { order_id: canceledOrderId } = db
    .prepare('SELECT order_id FROM market_order WHERE negotiation_id = ?')
    .get(canceledLater.negotiationId) as { order_id: string };
  const changed = markCanceled(
    db,
    canceledOrderId,
    h.personal.agentId,
    new Date().toISOString(),
    randomUUIDv7(),
  );
  if (changed !== 1) throw new Error('test data: the order was not marked CANCELED');

  // A second Market runtime for the same agent whose Registry is unreachable (fail closed).
  registryDownPort = await freePort();
  const config = loadConfig('market', {
    argv: [
      '--config',
      h.writeConfig('orders-registry-down.env', {
        AEN_ENVIRONMENT_PROFILE: 'test',
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
        AEN_REGISTRY_URL: `http://localhost:${await freePort()}`,
        AEN_HTTP_PORT: String(registryDownPort),
        AEN_AGENT_ID: h.market.agentId,
        AEN_AGENT_ORIGIN: `http://localhost:${registryDownPort}`,
        AEN_AGENT_STORE_PATH: path.join(h.dir, 'orders-registry-down.sqlite'),
        AEN_AGENT_NAME: 'Controlled market',
        AEN_AGENT_DESCRIPTION: 'Test-only',
        AEN_AGENT_VERSION: '0.1.0',
      }),
    ],
    shellEnv: {},
  });
  registryDown = await createMarketRuntime(config, { logger: captureLogger().logger });
  await registryDown.listen();
});
afterAll(async () => {
  await registryDown?.close();
  await h?.close();
});

const url = (port = h.market.port, query = '') =>
  `http://localhost:${port}/owner/v1/orders${query}`;

async function list(authorization?: string, query = '', port?: number) {
  const res = await fetch(url(port, query), {
    headers: authorization !== undefined ? { authorization } : {},
  });
  const json = (await res.json()) as Record<string, unknown>;
  contract.check('listOrders', res.status, json);
  return { status: res.status, json, type: res.headers.get('content-type') ?? '' };
}

type Listed = { negotiationId: string; status: string; orderId: string } & Record<string, unknown>;

describe('the Registry-verified owner lists the orders', () => {
  it('lists every order with negotiation, buyer, terms, status and times, plus the not-paid notice', async () => {
    const r = await list(owner);
    expect(r.status).toBe(200);
    expect(r.json['notice']).toBe(ORDER_NOTICE);
    const data = r.json['data'] as Listed[];
    expect(data).toHaveLength(2);
    const db = h.market.runtime.store.db;
    for (const o of data) {
      const row = db
        .prepare('SELECT * FROM market_order WHERE order_id = ?')
        .get(o.orderId) as Record<string, unknown>;
      expect(o).toMatchObject({
        negotiationId: row['negotiation_id'],
        buyerAgentId: h.personal.agentId,
        productId: 'oo-item',
        quantity: row['quantity'],
        unitPriceCents: row['unit_price_cents'],
        totalCents: row['total_cents'],
        currency: 'USD',
        status: row['status'],
        agreedAt: row['agreed_at'],
        placedAt: row['placed_at'],
      });
      expect(JSON.stringify(o)).not.toMatch(/paid|shipped|delivered/i);
    }
    // Newest placement first (contract).
    const placedAt = data.map((o) => o['placedAt'] as string);
    expect([...placedAt].sort().reverse()).toEqual(placedAt);
  });

  it('filters by status', async () => {
    const placed = await list(owner, '?status=PLACED');
    expect((placed.json['data'] as Listed[]).map((o) => o.negotiationId)).toEqual([
      placedIds.negotiationId,
    ]);
    const canceled = await list(owner, '?status=CANCELED');
    const rows = canceled.json['data'] as Listed[];
    expect(rows.map((o) => o.negotiationId)).toEqual([canceledLater.negotiationId]);
    expect(typeof rows[0]?.['canceledAt']).toBe('string');
  });

  it('is read-only: listing changes no order, stock or event', async () => {
    const db = h.market.runtime.store.db;
    const snap = () =>
      JSON.stringify([
        db.prepare('SELECT * FROM market_order ORDER BY order_id').all(),
        db.prepare('SELECT * FROM catalog_product ORDER BY product_id').all(),
        db.prepare('SELECT COUNT(*) AS c FROM agent_event').get(),
      ]);
    const before = snap();
    await list(owner);
    await list(owner, '?status=PLACED');
    expect(snap()).toBe(before);
  });
});

describe('nobody else can list (uniform failures)', () => {
  it('no credential, or a malformed one → 401', async () => {
    for (const auth of [undefined, '', 'Basic abc', 'Bearer']) {
      const r = await list(auth);
      expect(r.status).toBe(401);
      expect(r.type).toMatch(/application\/problem\+json/);
    }
  });

  it('an invalid or expired credential → 401', async () => {
    const r = await list('Bearer not-a-valid-credential');
    expect(r.status).toBe(401);
  });

  it('another owner (the buyer’s owner) → 404, the same as for anything unknown', async () => {
    const r = await list(await h.ownerCredential(h.personal.ownerSubject));
    expect(r.status).toBe(404);
    expect(JSON.stringify(r.json)).not.toContain(placedIds.negotiationId);
  });

  it('a caller-supplied owner or agent ID is not accepted (still 404 for another owner)', async () => {
    const other = await h.ownerCredential(h.personal.ownerSubject);
    const r = await list(
      other,
      `?ownerId=${encodeURIComponent(h.market.ownerSubject)}&agentId=${h.market.agentId}`,
    );
    expect([400, 404]).toContain(r.status);
  });

  it('an invalid filter → 400 (after authentication)', async () => {
    for (const q of [
      '?status=PAID',
      '?status=placed',
      '?status=',
      '?status=PLACED&status=CANCELED',
      '?limit=5',
    ]) {
      const r = await list(owner, q);
      expect(r.status, q).toBe(400);
    }
    // Unauthenticated callers learn nothing about the query rules.
    expect((await list(undefined, '?status=PAID')).status).toBe(401);
  });

  it('Registry unavailable → 503 (fail closed)', async () => {
    const r = await list(owner, '', registryDownPort);
    expect(r.status).toBe(503);
  });
});

describe('no seller cancellation route (OD-2)', () => {
  it.each(['DELETE', 'POST', 'PUT', 'PATCH'])(
    '%s /owner/v1/orders → 404 or 405',
    async (method) => {
      const res = await fetch(url(), {
        method,
        headers: { authorization: owner, 'content-type': 'application/json' },
        ...(method === 'DELETE' ? {} : { body: '{}' }),
      });
      expect([404, 405]).toContain(res.status);
    },
  );

  it('no per-order or cancel sub-route exists', async () => {
    const { order_id: orderId } = h.market.runtime.store.db
      .prepare('SELECT order_id FROM market_order WHERE negotiation_id = ?')
      .get(placedIds.negotiationId) as { order_id: string };
    for (const [method, suffix] of [
      ['GET', `/${orderId}`],
      ['DELETE', `/${orderId}`],
      ['POST', `/${orderId}/cancel`],
      ['POST', `/${orderId}:cancel`],
    ] as const) {
      const res = await fetch(`${url()}${suffix}`, {
        method,
        headers: { authorization: owner },
      });
      expect([404, 405], `${method} ${suffix}`).toContain(res.status);
    }
    expect(
      (
        h.market.runtime.store.db
          .prepare('SELECT status FROM market_order WHERE order_id = ?')
          .get(orderId) as { status: string }
      ).status,
    ).toBe('PLACED');
  });
});

describe('`orders list` (thin client, the catalog --config file)', () => {
  const run = async (configPath: string, ...args: string[]) => {
    const out: string[] = [];
    const code = await runOrdersCommand(['--config', configPath, ...args], {
      stdout: (t: string) => out.push(t),
      stderr: (t: string) => out.push(t),
      shellEnv: {},
    });
    return { code, text: out.join('\n') };
  };
  const catalogConfig = (subject: string) =>
    h.ownerCredential(subject).then((credential) =>
      h.writeConfig(`orders-${subject}.env`, {
        AEN_ENVIRONMENT_PROFILE: 'test',
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
        AEN_MARKET_AGENT_URL: `http://localhost:${h.market.port}`,
        AEN_OWNER_CREDENTIAL: credential,
      }),
    );

  it('prints the orders and the not-paid notice; filters by status; never prints the credential', async () => {
    const file = await catalogConfig(h.market.ownerSubject);
    const all = await run(file, 'list');
    expect(all.code).toBe(0);
    expect(all.text).toContain(placedIds.negotiationId);
    expect(all.text).toContain(canceledLater.negotiationId);
    expect(all.text).toContain(h.personal.agentId);
    expect(all.text).toMatch(/Not paid/);
    expect(all.text).not.toContain(owner.replace(/^Bearer\s+/i, ''));

    const placed = await run(file, 'list', '--status', 'PLACED');
    expect(placed.code).toBe(0);
    expect(placed.text).toContain(placedIds.negotiationId);
    expect(placed.text).not.toContain(canceledLater.negotiationId);
  });

  it('another owner → exit 1; bad usage → exit 2', async () => {
    const other = await catalogConfig(h.personal.ownerSubject);
    expect((await run(other, 'list')).code).toBe(1);
    const file = await catalogConfig(h.market.ownerSubject);
    expect((await run(file, 'list', '--status', 'PAID')).code).toBe(2);
    expect((await run(file, 'cancel')).code).toBe(2);
    expect((await run(file)).code).toBe(2);
  });
});
