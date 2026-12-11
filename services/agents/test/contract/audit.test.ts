// T062: the contract audit (FR-006, Constitution XIII). Every integration suite's harness audits every
// response the Market Agent and the issuer serve and fails on close if any violates its contract. This
// file proves the auditor detects violations and that a full exchange is clean and actually audited.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { createAuditor } from '../support/contractAudit.js';
import { buyerToken, putProduct, rpc } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => h?.close());

describe('the auditor', () => {
  it('flags responses that violate their contracts', () => {
    const a = createAuditor('market');
    const req = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'GetTask', params: { id: 'x' } });
    a.observe({
      method: 'POST',
      url: '/a2a/jsonrpc',
      requestBody: req,
      statusCode: 200,
      contentType: 'application/json',
      payload: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { id: 't', bogus: true } }),
    });
    a.observe({
      method: 'POST',
      url: '/a2a/jsonrpc',
      requestBody: req,
      statusCode: 200,
      contentType: 'application/json',
      payload: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: 'x' } }),
    });
    a.observe({
      method: 'GET',
      url: '/owner/v1/catalog/products',
      requestBody: undefined,
      statusCode: 200,
      contentType: 'application/json',
      payload: JSON.stringify({ items: [] }),
    });
    const i = createAuditor('issuer');
    i.observe({
      method: 'POST',
      url: '/v1/agent-tokens',
      requestBody: '{}',
      statusCode: 200,
      contentType: 'application/json',
      payload: JSON.stringify({ token: 1 }),
    });
    expect(a.violations).toHaveLength(3);
    expect(i.violations).toHaveLength(1);
  });
});

describe('a full exchange', () => {
  it('is audited and clean: issuer, catalog and every JSON-RPC response', async () => {
    await putProduct(h, 'a-item', { listPriceCents: 1000, floorPriceCents: 800 });
    const store = openPersonalStore(h.personal.config);
    setLimit(store, { productId: 'a-item', currency: 'USD', targetCents: 500, maxCents: 700 });
    await createPersonalNegotiator({ config: h.personal.config, store }).negotiate({
      productId: 'a-item',
      quantity: 1,
    });
    store.close();
    const token = await buyerToken(h);
    await rpc(h, token, { jsonrpc: '2.0', id: 9, method: 'GetTask', params: { id: 'missing' } }); // an error response
    await rpc(h, 'not-a-token', { jsonrpc: '2.0', id: 10, method: 'GetTask', params: { id: 'x' } }); // 401
    expect(h.audits.market.checked()).toBeGreaterThanOrEqual(8);
    expect(h.audits.issuer.checked()).toBeGreaterThanOrEqual(2);
    expect([...h.audits.market.violations, ...h.audits.issuer.violations]).toEqual([]);
  });
});
