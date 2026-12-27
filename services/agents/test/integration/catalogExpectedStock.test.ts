// SPDX-License-Identifier: Apache-2.0
// T043 (Feature 003, US3): owner stock edits under OD-9 (FR-030a–FR-030d; D-050; data-model.md §1.4).
// For an existing product: `put` without stock keeps stock; a stock value requires the expected stock,
// compared with the persisted stock in the same write transaction; a mismatch is 409 STOCK_CHANGED and
// nothing at all is applied. New products are unchanged from Feature 002. Owner edits and order
// placement share one concurrency strategy (BEGIN IMMEDIATE on the same store), shown across processes.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCatalogCommand } from '../../src/cli/catalogCommand.js';
import { exportEvents } from '../../src/shared/events.js';
import { buyerCaller } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { agreedNegotiation, orderMessage, sendOrder } from '../support/order.js';

let h: Harness;
let configPath: string;

beforeAll(async () => {
  h = await startHarness();
  configPath = h.writeConfig('catalog-od9.env', {
    AEN_ENVIRONMENT_PROFILE: 'test',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_MARKET_AGENT_URL: `http://localhost:${h.market.port}`,
    AEN_OWNER_CREDENTIAL: await h.ownerCredential(h.market.ownerSubject),
  });
});
afterAll(async () => {
  await h?.close();
});

const base = {
  name: 'OD-9 item',
  unit: 'each',
  currency: 'USD',
  listPriceCents: 500,
  floorPriceCents: 400,
};

async function put(productId: string, body: Record<string, unknown>) {
  const res = await fetch(
    `http://localhost:${h.market.port}/owner/v1/catalog/products/${productId}`,
    {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        authorization: await h.ownerCredential(h.market.ownerSubject),
      },
      body: JSON.stringify(body),
    },
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
const row = (productId: string) =>
  h.market.runtime.store.db
    .prepare('SELECT * FROM catalog_product WHERE product_id = ?')
    .get(productId) as Record<string, unknown> | undefined;
const catalogEvents = (productId: string) =>
  exportEvents(h.market.runtime.store).filter(
    (e) => e.eventType.startsWith('CATALOG_') && e.summary['productId'] === productId,
  );
const cli = async (args: string[]) => {
  const out: string[] = [];
  const code = await runCatalogCommand(['--config', configPath, ...args], {
    stdout: (t) => out.push(t),
    stderr: (t) => out.push(t),
    shellEnv: {},
  });
  return { code, text: out.join('\n') };
};

describe('OD-9 owner-required cases', () => {
  it('1. metadata only: name, unit and prices change without --stock; stock is unchanged', async () => {
    expect((await put('od-meta', { ...base, stockQuantity: 7 })).status).toBe(200);
    const r = await put('od-meta', {
      ...base,
      name: 'Renamed',
      unit: 'kg',
      listPriceCents: 650,
      floorPriceCents: 600,
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      name: 'Renamed',
      unit: 'kg',
      listPriceCents: 650,
      stockQuantity: 7,
    });
    expect(catalogEvents('od-meta').at(-1)?.summary).toMatchObject({
      stockChanged: false,
      stockQuantity: 7,
    });
    // The same through the CLI.
    const c = await cli([
      'put',
      'od-meta',
      '--name',
      'Again',
      '--unit',
      'kg',
      '--list-price',
      '6.50',
      '--floor-price',
      '6.00',
    ]);
    expect(c.code).toBe(0);
    expect(c.text).toContain('stock 7');
  });

  it('2. a stock update with the matching expected value is applied', async () => {
    await put('od-match', { ...base, stockQuantity: 7 });
    const r = await put('od-match', { ...base, stockQuantity: 12, expectedStockQuantity: 7 });
    expect(r.status).toBe(200);
    expect(r.json['stockQuantity']).toBe(12);
    expect(catalogEvents('od-match').at(-1)?.summary).toMatchObject({
      stockChanged: true,
      stockQuantity: 12,
    });
    const c = await cli([
      'put',
      'od-match',
      '--name',
      'n',
      '--unit',
      'u',
      '--list-price',
      '5',
      '--floor-price',
      '4',
      '--stock',
      '20',
      '--expected-stock',
      '12',
    ]);
    expect(c.code).toBe(0);
    expect(c.text).toContain('stock 20');
  });

  it('3. changing existing stock without the expected value → 400, nothing changed; the CLI exits 2', async () => {
    await put('od-missing', { ...base, stockQuantity: 7 });
    const before = row('od-missing');
    const r = await put('od-missing', { ...base, name: 'Changed', stockQuantity: 9 });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ status: 400, code: 'EXPECTED_STOCK_REQUIRED' });
    expect(row('od-missing')).toEqual(before);
    const c = await cli([
      'put',
      'od-missing',
      '--name',
      'n',
      '--unit',
      'u',
      '--list-price',
      '5',
      '--floor-price',
      '4',
      '--stock',
      '9',
    ]);
    expect(c.code).toBe(2);
    expect(c.text).toMatch(/--expected-stock/);
    expect(row('od-missing')).toEqual(before);
  });

  it('4. a stale expected value → 409 STOCK_CHANGED with currentStockQuantity; the CLI exits 1 and prints it', async () => {
    await put('od-stale', { ...base, stockQuantity: 7 });
    await put('od-stale', { ...base, stockQuantity: 5, expectedStockQuantity: 7 }); // changed in between
    const r = await put('od-stale', { ...base, stockQuantity: 9, expectedStockQuantity: 7 });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ status: 409, code: 'STOCK_CHANGED', currentStockQuantity: 5 });
    const c = await cli([
      'put',
      'od-stale',
      '--name',
      'n',
      '--unit',
      'u',
      '--list-price',
      '5',
      '--floor-price',
      '4',
      '--stock',
      '9',
      '--expected-stock',
      '7',
    ]);
    expect(c.code).toBe(1);
    expect(c.text).toContain('STOCK_CHANGED');
    expect(c.text).toContain('current stock 5');
  });

  it('5. no partial update after a mismatch: every column, removed_at and the event log are unchanged', async () => {
    await put('od-partial', { ...base, stockQuantity: 7 });
    await fetch(`http://localhost:${h.market.port}/owner/v1/catalog/products/od-partial`, {
      method: 'DELETE',
      headers: { authorization: await h.ownerCredential(h.market.ownerSubject) },
    });
    const before = row('od-partial');
    const eventsBefore = catalogEvents('od-partial').length;
    const r = await put('od-partial', {
      ...base,
      name: 'Should not apply',
      unit: 'kg',
      listPriceCents: 900,
      floorPriceCents: 800,
      stockQuantity: 3,
      expectedStockQuantity: 6,
    });
    expect(r.status).toBe(409);
    expect(row('od-partial')).toEqual(before); // still removed, same name, prices, stock and timestamps
    expect(catalogEvents('od-partial')).toHaveLength(eventsBefore);
  });

  it('6. re-adding a removed product without --stock keeps stock restored by a cancellation (Q-R1)', async () => {
    await put('od-readd', { ...base, stockQuantity: 5 });
    const token = await buyerCaller(h);
    const agreed = await agreedNegotiation(h, { productId: 'od-readd', quantity: 2, token });
    const placed = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed)); // stock 5 → 3
    const orderId = (
      placed.json['result'] as {
        task: { status: { message: { parts: { data: { order: { orderId: string } } }[] } } };
      }
    ).task.status.message.parts[0]?.data.order.orderId as string;
    await fetch(`http://localhost:${h.market.port}/owner/v1/catalog/products/od-readd`, {
      method: 'DELETE',
      headers: { authorization: await h.ownerCredential(h.market.ownerSubject) },
    });
    // US7 (T063 completes this case): a real Q-R1 cancellation restores 3 → 5; the product stays removed.
    const canceled = await sendOrder(h, token, orderMessage('CANCEL_ORDER', agreed, { orderId }));
    expect(
      (
        canceled.json['result'] as {
          task: { status: { message: { parts: { data: { result: string } }[] } } };
        }
      ).task.status.message.parts[0]?.data.result,
    ).toBe('CANCELED');
    expect(row('od-readd')).toMatchObject({ stock_quantity: 5 });
    expect(row('od-readd')?.['removed_at']).not.toBeNull();
    const r = await put('od-readd', base);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ removedAt: null, stockQuantity: 5 });
  });
});

describe('OD-9: concurrency with order placement (7)', () => {
  it('owner stock edits from a second process and a parallel order burst serialize; stale puts get STOCK_CHANGED; never negative', async () => {
    const S0 = 30;
    await put('od-conc', { ...base, stockQuantity: S0 });
    const token = await buyerCaller(h);
    const agreements = [];
    for (let i = 0; i < 12; i++)
      agreements.push(await agreedNegotiation(h, { productId: 'od-conc', quantity: 3, token }));

    const tsx = createRequire(import.meta.url).resolve('tsx');
    const script = path.resolve(import.meta.dirname, '../support/storeChild.ts');
    const proc = spawn(
      process.execPath,
      [
        '--import',
        tsx,
        script,
        'owner-put',
        h.market.config.storePath,
        'MARKET_AGENT',
        h.market.agentId,
        '40',
        'od-conc',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    proc.stdout.on('data', (c: Buffer) => (out += c.toString()));
    proc.stderr.on('data', (c: Buffer) => (err += c.toString()));
    const exited = new Promise<number>((r) => proc.on('exit', (code) => r(code ?? -1)));
    while (!out.includes('ready')) await new Promise((r) => setTimeout(r, 10));

    proc.stdin.write('go\n');
    const results = await Promise.all(
      agreements.map(async (a) => {
        const r = await sendOrder(h, token, orderMessage('PLACE_ORDER', a));
        return (
          (
            r.json['result'] as {
              task: { status: { message: { parts: { data: Record<string, unknown> }[] } } };
            }
          ).task.status.message.parts[0]?.data ?? {}
        );
      }),
    );
    expect(await exited, err).toBe(0);
    const child = JSON.parse(out.slice(out.indexOf('{'))) as { applied: number; stale: number };

    for (const r of results) expect(['PLACED', 'REFUSED']).toContain(r['result']);
    const placedTotal = results.filter((r) => r['result'] === 'PLACED').length * 3;
    const finalStock = row('od-conc')?.['stock_quantity'] as number;
    expect(finalStock).toBeGreaterThanOrEqual(0);
    // Sequential result: each applied owner edit added exactly 1, each placed order removed 3.
    expect(finalStock).toBe(S0 + child.applied - placedTotal);
    expect(child.stale).toBeGreaterThanOrEqual(1); // at least the deliberately stale first put
    expect(child.applied + child.stale).toBe(41);
  }, 60_000);
});

describe('unchanged Feature 002 rules', () => {
  it('a new product requires stock and refuses an expected value; stock validation is unchanged', async () => {
    expect(await put('od-new-1', base)).toMatchObject({
      status: 400,
      json: { code: 'STOCK_REQUIRED' },
    });
    expect(
      await put('od-new-2', { ...base, stockQuantity: 3, expectedStockQuantity: 0 }),
    ).toMatchObject({
      status: 400,
      json: { code: 'EXPECTED_STOCK_NOT_ALLOWED' },
    });
    expect(row('od-new-1')).toBeUndefined();
    expect(row('od-new-2')).toBeUndefined();
    for (const stockQuantity of [-1, 1.5, '3'])
      expect((await put('od-new-3', { ...base, stockQuantity })).status).toBe(400);
    await put('od-new-4', { ...base, stockQuantity: 2 });
    for (const expectedStockQuantity of [-1, 2.5, '2'])
      expect(
        (await put('od-new-4', { ...base, stockQuantity: 3, expectedStockQuantity })).status,
      ).toBe(400);
    expect((await put('od-new-4', { ...base, expectedStockQuantity: 2 })).status).toBe(400); // expected without stock
    expect(row('od-new-4')?.['stock_quantity']).toBe(2);
    const c = await cli([
      'put',
      'od-new-5',
      '--name',
      'n',
      '--unit',
      'u',
      '--list-price',
      '5',
      '--floor-price',
      '4',
      '--expected-stock',
      '1',
    ]);
    expect(c.code).toBe(2);
  });
});
