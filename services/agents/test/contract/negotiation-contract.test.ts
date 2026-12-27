// SPDX-License-Identifier: Apache-2.0
// T019: the negotiation payload contract (D-035, FR-007; contracts/negotiation-extension.md).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NEGOTIATION_EXTENSION_URI,
  OUTCOME_NOTICE,
  validateNegotiationPayload,
} from '../../src/shared/negotiation/contract.js';

const contractPath = path.resolve(
  import.meta.dirname,
  '../../../../specs/002-a2a-agent-interaction-negotiation/contracts/negotiation-v1.schema.json',
);
const vendoredPath = path.resolve(
  import.meta.dirname,
  '../../../../packages/agent-sdk/src/negotiation/negotiation-v1.schema.json',
);

const nid = '0193f4e0-0000-7000-8000-000000000001';
const oid = '0193f4e0-0000-7000-8000-000000000002';
const cid = '0193f4e0-0000-7000-8000-000000000003';
const ts = '2026-12-10T12:00:00.000Z';
const exp = '2026-12-10T12:05:00.000Z';
const usd = (amountCents: number) => ({ currency: 'USD', amountCents });
const base = {
  contract: 'aen.negotiation',
  version: '1.0',
  negotiationId: nid,
  truthLabel: 'LIVE',
};

const valid = {
  QUOTE_REQUEST: { ...base, type: 'QUOTE_REQUEST', productId: 'test-item', quantity: 2 },
  OFFER: {
    ...base,
    type: 'OFFER',
    offerId: oid,
    round: 0,
    isFinal: false,
    productId: 'test-item',
    productName: 'Test item',
    unit: 'each',
    quantity: 2,
    unitPrice: usd(500),
    totalPrice: usd(1000),
    issuedAt: ts,
    expiresAt: exp,
  },
  COUNTER_OFFER: {
    ...base,
    type: 'COUNTER_OFFER',
    counterOfferId: cid,
    inResponseTo: oid,
    round: 1,
    unitPrice: usd(400),
    totalPrice: usd(800),
    issuedAt: ts,
    expiresAt: exp,
  },
  ACCEPT: { ...base, type: 'ACCEPT', acceptsOfferId: oid },
  DECLINE: { ...base, type: 'DECLINE', inResponseTo: oid, reason: 'BUYER_DECLINED' },
  OUTCOME: {
    ...base,
    type: 'OUTCOME',
    outcome: 'NO_AGREEMENT',
    reason: 'ROUNDS_EXHAUSTED',
    decidedAt: ts,
    notice: OUTCOME_NOTICE,
  },
} as const;

describe('negotiation contract v1', () => {
  it('vendors a byte-identical copy of the approved schema', () => {
    expect(readFileSync(vendoredPath).equals(readFileSync(contractPath))).toBe(true);
  });

  it('uses the one extension identifier, equal to the schema $id', () => {
    expect(NEGOTIATION_EXTENSION_URI).toBe('urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72');
    expect((JSON.parse(readFileSync(vendoredPath, 'utf8')) as { $id: string }).$id).toBe(
      NEGOTIATION_EXTENSION_URI,
    );
  });

  it('accepts all six message types', () => {
    for (const [type, payload] of Object.entries(valid)) {
      expect(validateNegotiationPayload(payload), type).toMatchObject({ ok: true });
    }
    const agreed = {
      ...valid.OUTCOME,
      outcome: 'AGREED',
      reason: undefined,
      agreedTerms: {
        offerId: oid,
        productId: 'test-item',
        productName: 'Test item',
        unit: 'each',
        quantity: 2,
        unitPrice: usd(500),
        totalPrice: usd(1000),
      },
    };
    delete (agreed as Record<string, unknown>).reason;
    expect(validateNegotiationPayload(agreed)).toMatchObject({ ok: true });
  });

  const invalid: [string, unknown][] = [
    ['round 4 counteroffer', { ...valid.COUNTER_OFFER, round: 4 }],
    ['round 4 offer', { ...valid.OFFER, round: 4 }],
    ['non-USD amount', { ...valid.OFFER, unitPrice: { currency: 'EUR', amountCents: 500 } }],
    ['SIMULATED label', { ...valid.QUOTE_REQUEST, truthLabel: 'SIMULATED' }],
    ['buyer ID in the payload', { ...valid.QUOTE_REQUEST, buyerAgentId: nid }],
    ['unknown field', { ...valid.ACCEPT, note: 'x' }],
    ['version 1.1', { ...valid.ACCEPT, version: '1.1' }],
    ['version 2.0', { ...valid.ACCEPT, version: '2.0' }],
    ['fractional cents', { ...valid.OFFER, unitPrice: usd(4.5) }],
    ['AGREED without terms', { ...valid.OUTCOME, outcome: 'AGREED', reason: undefined }],
    ['terms on a non-agreement', { ...valid.OUTCOME, agreedTerms: { offerId: oid } }],
    ['wrong notice', { ...valid.OUTCOME, notice: 'Order placed.' }],
    ['quantity 0', { ...valid.QUOTE_REQUEST, quantity: 0 }],
    ['non-UUID negotiation ID', { ...valid.QUOTE_REQUEST, negotiationId: 'abc' }],
    ['missing type', { ...base }],
    ['not an object', 'QUOTE_REQUEST'],
    ['URL-shaped product id', { ...valid.QUOTE_REQUEST, productId: 'http://x' }],
  ];
  for (const [name, payload] of invalid) {
    it(`rejects: ${name}`, () => {
      const p =
        payload !== null && typeof payload === 'object'
          ? JSON.parse(JSON.stringify(payload)) // drops undefined fields
          : payload;
      expect(validateNegotiationPayload(p)).toMatchObject({ ok: false });
    });
  }

  it('returns the validated type on success', () => {
    const r = validateNegotiationPayload(valid.COUNTER_OFFER);
    expect(r.ok && r.payload.type).toBe('COUNTER_OFFER');
  });
});
