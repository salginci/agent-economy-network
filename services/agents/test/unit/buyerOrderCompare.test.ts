// SPDX-License-Identifier: Apache-2.0
// T024 (Feature 003): the buyer's comparison of the seller's reported order with its own agreement,
// and dispute recording that never overwrites either record (FR-016, OD-6; data-model.md §2.1).
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  compareStatus,
  compareWithAgreement,
  getBuyerOrder,
  recordDispute,
  recordObservedOrder,
  recordRequested,
  type AgreedSnapshot,
} from '../../src/personal/order/repository.js';
import { PERSONAL_MIGRATIONS } from '../../src/personal/store/schema.js';
import type { OrderView } from '../../src/shared/order/contract.js';
import { openStore } from '../../src/shared/store/sqlite.js';

const agreed: AgreedSnapshot = {
  productId: 'test-item',
  productName: 'Test item',
  unit: 'each',
  quantity: 2,
  unitPriceCents: 450,
  totalCents: 900,
};
const reported: OrderView = {
  orderId: '0193f4e0-0000-7000-8000-000000000010',
  negotiationId: '0193f4e0-0000-7000-8000-000000000001',
  buyerAgentId: '0193f4e0-0000-7000-8000-000000000002',
  sellerAgentId: '0193f4e0-0000-7000-8000-000000000003',
  productId: 'test-item',
  productName: 'Test item',
  unit: 'each',
  quantity: 2,
  unitPrice: { currency: 'USD', amountCents: 450 },
  totalPrice: { currency: 'USD', amountCents: 900 },
  status: 'PLACED',
  agreedAt: '2026-12-12T10:00:00.000Z',
  placedAt: '2026-12-12T10:01:00.000Z',
};

describe('compareWithAgreement (pure)', () => {
  it('reports no mismatch for identical terms', () => {
    expect(compareWithAgreement(agreed, reported)).toEqual([]);
  });

  it.each([
    ['productId', { productId: 'other' }, 'other'],
    ['productName', { productName: 'Other' }, 'Other'],
    ['unit', { unit: 'kg' }, 'kg'],
    ['quantity', { quantity: 3 }, 3],
    ['unitPriceCents', { unitPrice: { currency: 'USD', amountCents: 451 } }, 451],
    ['totalCents', { totalPrice: { currency: 'USD', amountCents: 901 } }, 901],
  ])('flags %s with both values', (field, change, value) => {
    const mismatches = compareWithAgreement(agreed, { ...reported, ...change } as OrderView);
    expect(mismatches).toEqual([
      { field, agreed: agreed[field as keyof AgreedSnapshot], reported: value },
    ]);
  });

  it('flags several fields at once and modifies neither input', () => {
    const a = structuredClone(agreed);
    const r = structuredClone({ ...reported, quantity: 5, productName: 'X' });
    expect(compareWithAgreement(a, r).map((m) => m.field)).toEqual(['productName', 'quantity']);
    expect(a).toEqual(agreed);
    expect(r).toEqual({ ...reported, quantity: 5, productName: 'X' });
  });
});

describe('compareStatus (pure)', () => {
  it('flags PLACED observed after a confirmed CANCELED, and nothing else', () => {
    expect(compareStatus({ observed: 'CANCELED', cancelConfirmed: true }, 'PLACED')).toEqual({
      field: 'status',
      agreed: 'CANCELED',
      reported: 'PLACED',
    });
    expect(
      compareStatus({ observed: 'PLACED', cancelConfirmed: false }, 'CANCELED'),
    ).toBeUndefined();
    expect(compareStatus({ observed: null, cancelConfirmed: false }, 'PLACED')).toBeUndefined();
    expect(
      compareStatus({ observed: 'CANCELED', cancelConfirmed: true }, 'CANCELED'),
    ).toBeUndefined();
  });
});

describe('recording (store)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aen-buyer-order-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const s = openStore({
    path: path.join(dir, 'p.sqlite'),
    role: 'PERSONAL_AGENT',
    agentId: randomUUID(),
    migrations: PERSONAL_MIGRATIONS,
  });
  const nid = reported.negotiationId;
  s.db
    .prepare(
      `INSERT INTO negotiation (negotiation_id, seller_agent_id, endpoint_url, seller_ownership_truth_label, task_id,
         context_id, product_id, quantity, state, task_state, outcome, agreed_unit_price_cents, agreed_total_cents,
         outcome_observed_by, created_at, updated_at)
       VALUES (?, ?, 'http://localhost:1/a2a/jsonrpc', 'SIMULATED', ?, ?, 'test-item', 2, 'AGREED',
         'TASK_STATE_COMPLETED', 'AGREED', 450, 900, 'BOTH', ?, ?)`,
    )
    .run(
      nid,
      reported.sellerAgentId,
      randomUUID(),
      randomUUID(),
      reported.agreedAt,
      reported.agreedAt,
    );

  it('records a dispute without overwriting the reported values or the agreement', () => {
    s.transaction(() => recordRequested(s, nid));
    expect(getBuyerOrder(s.db, nid)?.request_state).toBe('REQUESTED');
    const bad = {
      ...reported,
      unitPrice: { currency: 'USD' as const, amountCents: 999 },
      totalPrice: { currency: 'USD' as const, amountCents: 1998 },
    };
    s.transaction(() => recordObservedOrder(s, nid, bad, { creationTaskId: 'task-1' }));
    s.transaction(() => recordDispute(s, nid, compareWithAgreement(agreed, bad)));
    const row = getBuyerOrder(s.db, nid);
    expect(row?.request_state).toBe('DISPUTED');
    expect(row?.reported_unit_price_cents).toBe(999);
    expect(row?.reported_total_cents).toBe(1998);
    expect(JSON.parse(row?.mismatch_json ?? 'null')).toEqual([
      { field: 'unitPriceCents', agreed: 450, reported: 999 },
      { field: 'totalCents', agreed: 900, reported: 1998 },
    ]);
    const n = s.db
      .prepare(
        'SELECT agreed_unit_price_cents, agreed_total_cents FROM negotiation WHERE negotiation_id = ?',
      )
      .get(nid) as { agreed_unit_price_cents: number; agreed_total_cents: number };
    expect(n).toEqual({ agreed_unit_price_cents: 450, agreed_total_cents: 900 });
  });

  it('a later matching observation neither clears the dispute nor overwrites the disputed values', () => {
    s.transaction(() => recordObservedOrder(s, nid, reported, {}));
    const row = getBuyerOrder(s.db, nid);
    expect(row?.request_state).toBe('DISPUTED');
    expect(row?.reported_unit_price_cents).toBe(999);
    expect(row?.observed_status).toBe('PLACED');
  });
});
