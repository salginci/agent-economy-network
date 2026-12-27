// SPDX-License-Identifier: Apache-2.0
// T040 (US2): the Market Agent owner's catalog (FR-015, FR-015a, I-3, C-011;
// contracts/market-agent-owner.openapi.yaml). Owner authority comes only from the Registry's owner
// lookup of the Market Agent's canonical ID. No product data ships with the repository.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCatalogCommand } from '../../src/cli/catalogCommand.js';
import { exportEvents } from '../../src/shared/events.js';
import { startHarness, type Harness } from '../support/harness.js';
import { loadContract } from '../support/openapi.js';

let h: Harness;
let owner: string;
let other: string;
const contract = loadContract('market-agent-owner.openapi.yaml');

beforeAll(async () => {
  h = await startHarness();
  owner = await h.ownerCredential(h.market.ownerSubject);
  other = await h.ownerCredential(h.personal.ownerSubject);
});
afterAll(async () => h?.close());

const base = () => `http://localhost:${h.market.port}/owner/v1/catalog/products`;
const operationFor = (method: string) =>
  ({ GET: 'listCatalogProducts', PUT: 'upsertCatalogProduct', DELETE: 'removeCatalogProduct' })[
    method
  ] as string;

async function api(
  method: 'GET' | 'PUT' | 'DELETE',
  suffix: string,
  authorization?: string,
  body?: unknown,
) {
  const res = await fetch(`${base()}${suffix}`, {
    method,
    headers: {
      ...(authorization !== undefined ? { authorization } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as Record<string, unknown>;
  contract.check(operationFor(method), res.status, json);
  return { status: res.status, json };
}

const product = {
  name: 'Test item A',
  unit: 'each',
  currency: 'USD',
  listPriceCents: 500,
  floorPriceCents: 400,
  stockQuantity: 12,
};

describe('owner authority', () => {
  it('lets the Market Agent’s owner upsert, list and remove products', async () => {
    const put = await api('PUT', '/test-a', owner, product);
    expect(put).toMatchObject({
      status: 200,
      json: { productId: 'test-a', ...product, removedAt: null },
    });
    const list = await api('GET', '', owner);
    expect((list.json['data'] as { productId: string }[]).map((p) => p.productId)).toEqual([
      'test-a',
    ]);
    const removed = await api('DELETE', '/test-a', owner);
    expect(removed.status).toBe(200);
    expect(typeof removed.json['removedAt']).toBe('string');
    expect(((await api('GET', '', owner)).json['data'] as unknown[]).length).toBe(0);
    const withRemoved = await api('GET', '?includeRemoved=true', owner);
    expect((withRemoved.json['data'] as unknown[]).length).toBe(1);
  });

  it('returns a uniform 404 to a non-owner and a uniform 401 without valid credentials', async () => {
    const results = [
      await api('GET', '', other),
      await api('PUT', '/test-b', other, product),
      await api('DELETE', '/test-a', other),
      await api('DELETE', '/does-not-exist', owner), // unknown product: same body as non-owner
    ];
    for (const r of results) expect(r.status).toBe(404);
    for (const r of results) expect(r.json).toEqual(results[0]?.json);
    const unauth = [
      await api('GET', ''),
      await api('PUT', '/test-b', 'Bearer invalid-owner-token', product),
    ];
    for (const r of unauth)
      expect(r).toMatchObject({ status: 401, json: { code: 'UNAUTHENTICATED' } });
    expect(unauth[0]?.json).toEqual(unauth[1]?.json);
    expect((await api('GET', '?includeRemoved=true', owner)).json['data']).toHaveLength(1); // nothing created
  });

  it('rejects a caller-supplied owner ID field', async () => {
    const r = await api('PUT', '/test-c', owner, { ...product, ownerId: 'owner-1' });
    expect(r).toMatchObject({ status: 400, json: { code: 'VALIDATION_FAILED' } });
  });
});

describe('validation (data-model.md catalog_product)', () => {
  const invalid: [string, string, unknown][] = [
    ['floor above list', '/v-1', { ...product, floorPriceCents: 501 }],
    ['zero list price', '/v-2', { ...product, listPriceCents: 0, floorPriceCents: 0 }],
    ['negative stock', '/v-3', { ...product, stockQuantity: -1 }],
    ['fractional cents', '/v-4', { ...product, listPriceCents: 4.5 }],
    ['non-USD', '/v-5', { ...product, currency: 'EUR' }],
    ['missing name', '/v-6', { ...product, name: '' }],
    ['list price too large', '/v-7', { ...product, listPriceCents: 100_000_001 }],
    ['invalid JSON', '/v-8', '{not json'],
    ['bad product ID', '/bad%20id', product],
  ];
  for (const [name, suffix, body] of invalid) {
    it(`rejects: ${name}`, async () => {
      expect(await api('PUT', suffix, owner, body)).toMatchObject({
        status: 400,
        json: { code: 'VALIDATION_FAILED' },
      });
    });
  }
});

describe('soft delete and events', () => {
  it('re-adding a removed product clears removed_at and keeps created_at', async () => {
    const first = await api('PUT', '/test-r', owner, product);
    await api('DELETE', '/test-r', owner);
    const again = await api('DELETE', '/test-r', owner); // idempotent
    expect(again.status).toBe(200);
    // Feature 003 OD-9: a stock value on an existing product carries the expected stock.
    const readded = await api('PUT', '/test-r', owner, {
      ...product,
      listPriceCents: 650,
      expectedStockQuantity: product.stockQuantity,
    });
    expect(readded.json).toMatchObject({
      removedAt: null,
      listPriceCents: 650,
      createdAt: first.json['createdAt'],
    });
  });

  it('records CATALOG_PRODUCT_UPSERTED and CATALOG_PRODUCT_REMOVED events', () => {
    const events = exportEvents(h.market.runtime.store).filter((e) =>
      e.eventType.startsWith('CATALOG_'),
    );
    const forR = events.filter((e) => e.summary['productId'] === 'test-r').map((e) => e.eventType);
    expect(forR).toEqual([
      'CATALOG_PRODUCT_UPSERTED',
      'CATALOG_PRODUCT_REMOVED',
      'CATALOG_PRODUCT_UPSERTED',
    ]);
    expect(events.every((e) => e.truthLabel === 'LIVE')).toBe(true);
  });
});

describe('catalog CLI', () => {
  it('converts USD decimals to exact cents and manages products through the owner interface', async () => {
    const configPath = h.writeConfig('catalog.env', {
      AEN_ENVIRONMENT_PROFILE: 'test',
      AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
      AEN_MARKET_AGENT_URL: `http://localhost:${h.market.port}`,
      AEN_OWNER_CREDENTIAL: owner,
    });
    const out: string[] = [];
    const io = {
      stdout: (s: string) => out.push(s),
      stderr: (s: string) => out.push(s),
      shellEnv: {},
    };
    const put = await runCatalogCommand(
      [
        '--config',
        configPath,
        'put',
        'cli-item',
        '--name',
        'CLI item',
        '--unit',
        'kg',
        '--list-price',
        '4.99',
        '--floor-price',
        '3.5',
        '--stock',
        '7',
      ],
      io,
    );
    expect(put).toBe(0);
    const stored = (await api('GET', '', owner)).json['data'] as {
      productId: string;
      listPriceCents: number;
      floorPriceCents: number;
    }[];
    expect(stored.find((p) => p.productId === 'cli-item')).toMatchObject({
      listPriceCents: 499,
      floorPriceCents: 350,
    });
    expect(await runCatalogCommand(['--config', configPath, 'list'], io)).toBe(0);
    expect(out.join('\n')).toContain('cli-item');
    expect(await runCatalogCommand(['--config', configPath, 'remove', 'cli-item'], io)).toBe(0);
    // Usage errors: exit 2. Amounts with more than two decimals are refused.
    expect(
      await runCatalogCommand(
        [
          '--config',
          configPath,
          'put',
          'x',
          '--name',
          'n',
          '--unit',
          'u',
          '--list-price',
          '4.999',
          '--floor-price',
          '1',
          '--stock',
          '1',
        ],
        io,
      ),
    ).toBe(2);
    expect(await runCatalogCommand(['--config', configPath, 'frobnicate'], io)).toBe(2);
    expect(await runCatalogCommand(['list'], io)).toBe(2);
    // A refused operation: exit 1.
    expect(await runCatalogCommand(['--config', configPath, 'remove', 'never-existed'], io)).toBe(
      1,
    );
    expect(out.join('\n')).not.toContain(owner.slice(7));
  });
});

describe('no shipped catalog data (FR-015, C-011)', () => {
  it('finds no product data, seed file or price fixture under services/agents outside test/', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (['node_modules', 'test', '.git'].includes(f)) continue;
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(root);
    expect(
      files.filter((f) => /seed|fixture|sample|catalog\.(json|csv|sql)/i.test(path.basename(f))),
    ).toEqual([]);
    expect(files.filter((f) => /\.(csv|sql|ndjson|sqlite)$/.test(f))).toEqual([]);
    for (const f of files.filter((p) => p.endsWith('.ts'))) {
      const text = readFileSync(f, 'utf8');
      expect(/INSERT INTO catalog_product[^;]*VALUES\s*\([^?)]*\d/.test(text), f).toBe(false);
      expect(/listPriceCents:\s*\d|list_price_cents\s*=\s*\d/.test(text), f).toBe(false);
    }
  });
});
