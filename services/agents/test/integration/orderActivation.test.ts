// SPDX-License-Identifier: Apache-2.0
// T017 (integration part; Feature 003): extension activation and the error distinction end to end
// through the real Market Agent (D-047, D-048, OD-10; contracts/a2a-order-mapping.md §2). Every
// refusal is checked to leave no processed_message, order task, order, order event or stock change.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buyerCaller,
  payloads,
  putProduct,
  rpc,
  sendMessage,
  type Caller,
} from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  NEGOTIATION_URI,
  ORDER_HEADER,
  ORDER_URI,
  agreedNegotiation,
  errorOf,
  orderMessage,
  orderStateSnapshot,
  sendOrder,
  type AgreedIds,
} from '../support/order.js';

let h: Harness;
let token: Caller;
let agreed: AgreedIds;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
  await putProduct(h, 'act-item', { listPriceCents: 1000, floorPriceCents: 800, stockQuantity: 9 });
  agreed = await agreedNegotiation(h, { productId: 'act-item', quantity: 1, token });
});
afterAll(async () => {
  await h?.close();
});

/** Sends, then asserts the exact error and that nothing was written. */
async function refusedWithoutState(
  body: unknown,
  header: string | undefined,
  expected: { code: number; reason: string | null; domain: string | null },
) {
  const before = orderStateSnapshot(h);
  const r = await sendOrder(
    h,
    token,
    body,
    header === undefined ? { omitExtensionsHeader: true } : { a2aExtensions: header },
  );
  expect(r.status).toBe(200);
  expect(errorOf(r)).toEqual(expected);
  expect(orderStateSnapshot(h)).toEqual(before);
}

const NOT_ACTIVATED = {
  code: -32602,
  reason: 'ORDER_EXTENSION_NOT_ACTIVATED',
  domain: 'aen.order',
};
const REQUIRED = { code: -32008, reason: null, domain: null };

describe('case 1: required negotiation extension missing from the HTTP header → -32008', () => {
  it.each([
    ['no header', undefined],
    ['only the order URI', ORDER_URI],
    ['an unrelated URI', 'urn:example:other'],
  ])('order request with %s', async (_l, header) => {
    await refusedWithoutState(orderMessage('PLACE_ORDER', agreed), header, REQUIRED);
  });

  it('negotiation request without the header (unchanged Feature 002 behaviour)', async () => {
    const r = await rpc(h, token, sendMessage(payloads.quote(randomUUIDv7(), 'act-item', 1)), {
      'a2a-extensions': undefined,
    });
    expect(errorOf(r).code).toBe(-32008);
  });
});

describe('case 2 (regression): negotiation header present, Message.extensions omits the negotiation URI → -32602 NEGOTIATION_CONTRACT_INVALID', () => {
  it.each([[[]], [null]])('Message.extensions %j', async (ext) => {
    const body = sendMessage(payloads.quote(randomUUIDv7(), 'act-item', 1)) as unknown as {
      params: { message: Record<string, unknown> };
    };
    if (ext === null) delete body.params.message['extensions'];
    else body.params.message['extensions'] = ext;
    const before = orderStateSnapshot(h);
    const negotiationsBefore = (
      h.market.runtime.store.db.prepare('SELECT COUNT(*) AS c FROM negotiation').get() as {
        c: number;
      }
    ).c;
    const r = await rpc(h, token, body, { 'a2a-extensions': NEGOTIATION_URI });
    expect(errorOf(r)).toEqual({
      code: -32602,
      reason: 'NEGOTIATION_CONTRACT_INVALID',
      domain: 'aen.negotiation',
    });
    expect(orderStateSnapshot(h)).toEqual(before);
    expect(
      (
        h.market.runtime.store.db.prepare('SELECT COUNT(*) AS c FROM negotiation').get() as {
          c: number;
        }
      ).c,
    ).toBe(negotiationsBefore);
  });
});

describe('case 3: order URI missing from the HTTP header → -32602 ORDER_EXTENSION_NOT_ACTIVATED', () => {
  it('negotiation URI only in the header, [order] in the message', async () => {
    await refusedWithoutState(orderMessage('PLACE_ORDER', agreed), NEGOTIATION_URI, NOT_ACTIVATED);
  });
});

describe('case 4: order URI missing or inconsistent in Message.extensions → -32602 ORDER_EXTENSION_NOT_ACTIVATED', () => {
  it.each([
    ['empty', []],
    ['absent', null],
    ['only the negotiation URI', [NEGOTIATION_URI]],
    ['both URIs', [ORDER_URI, NEGOTIATION_URI]],
    ['an extra URI', [ORDER_URI, 'urn:example:other']],
  ])('%s', async (_l, extensions) => {
    await refusedWithoutState(
      orderMessage('PLACE_ORDER', agreed, { extensions }),
      ORDER_HEADER,
      NOT_ACTIVATED,
    );
  });
});

describe('after an activation refusal nothing is recorded for the messageId', () => {
  it('the same messageId sent again correctly is not treated as a duplicate or a reuse', async () => {
    const messageId = randomUUIDv7();
    await refusedWithoutState(
      orderMessage('PLACE_ORDER', agreed, { messageId, extensions: [] }),
      ORDER_HEADER,
      NOT_ACTIVATED,
    );
    const r = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed, { messageId }));
    const err = r.json['error'] as { data?: { reason: string }[] } | undefined;
    // Not MESSAGE_ID_REUSED and not a replayed refusal. The full placement result for this request
    // is asserted by US1 (T029) once the engine exists.
    expect(err?.data?.[0]?.reason).not.toBe('MESSAGE_ID_REUSED');
    expect(err?.data?.[0]?.reason).not.toBe('ORDER_EXTENSION_NOT_ACTIVATED');
  });
});

describe('both mechanisms correct → the order path', () => {
  it('reaches schema validation: commercial fields are ORDER_CONTRACT_INVALID with no state', async () => {
    await refusedWithoutState(
      orderMessage('PLACE_ORDER', agreed, { extra: { quantity: 5 } }),
      ORDER_HEADER,
      {
        code: -32602,
        reason: 'ORDER_CONTRACT_INVALID',
        domain: 'aen.order',
      },
    );
  });
});
