// SPDX-License-Identifier: Apache-2.0
// The payment extension (Feature 009 T006 to T008): contract, dispatch, card and buyer call. A real buyer
// signs requests to a real seller in memory, with a fake Registry. No money, chain or signature of funds.
import { generateKeyPairSync, randomUUID, randomUUIDv7, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { publicJwkOf } from '@aen/protocol/agentKeys';
import { afterAll, describe, expect, it } from 'vitest';
import { BuyerError, createBuyer, type PaymentRef } from '../src/buyer.js';
import { buildSellerCard, checkCardSecurity } from '../src/card.js';
import type { Egress } from '../src/egress.js';
import { validatePaymentPayload, type PaymentResponsePayload } from '../src/payment/contract.js';
import { openNonceStore } from '../src/receiver/nonces.js';
import type { RegistryClient } from '../src/registryClient.js';
import { createSeller, type SellerHandlers } from '../src/seller.js';

const ORIGIN = 'http://localhost:4100';
const dir = mkdtempSync(path.join(tmpdir(), 'aen-pay-sdk-'));
let stores = 0;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const identity = { agentName: 's', agentDescription: 'd', agentVersion: '1', agentOrigin: ORIGIN };
const skill = { name: 'n', description: 'd', tags: ['t'] };
const orderId = randomUUID();
const address = `0x${'a'.repeat(40)}`;
const nonce = `0x${'b'.repeat(64)}`;
const requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  amount: '2000000',
  asset: address,
  payTo: address,
  maxTimeoutSeconds: 900,
  extra: { name: 'USDC', version: '2' },
} as const;
const paymentPayload = {
  x402Version: 2,
  resource: { url: `urn:aen:order:${orderId}` },
  accepted: requirements,
  payload: {
    signature: `0x${'1'.repeat(130)}`,
    authorization: {
      from: address,
      to: address,
      value: '2000000',
      validAfter: '0',
      validBefore: '1800000000',
      nonce,
    },
  },
} as const;

function setup(options: { handler?: boolean; advertise?: boolean } = {}) {
  const sellerId = randomUUIDv7();
  const buyerId = randomUUIDv7();
  const keyId = randomUUIDv7();
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const card = buildSellerCard(identity, skill, { payment: options.advertise ?? true });
  const seen: { type: string; caller: string }[] = [];
  const bodies: string[] = [];
  const respond = (inResponseTo: string, id: string, negotiationId: string) =>
    ({
      contract: 'aen.payment',
      version: '1.0',
      type: 'PAYMENT_RESPONSE',
      negotiationId,
      truthLabel: 'SIMULATED',
      inResponseTo,
      orderId: id,
      result: 'PENDING',
      respondedAt: new Date().toISOString(),
    }) as PaymentResponsePayload;
  const handlers = {
    ...(options.handler === false
      ? {}
      : {
          payment: (context, { payload }) => {
            seen.push({ type: payload.type, caller: context.callerAgentId });
            return respond(payload.type, payload.orderId, payload.negotiationId);
          },
        }),
  } as SellerHandlers;
  const answered = new Map<string, { digest: string; result: unknown }>();
  const registry = {
    getSigningKey: async (agentId: string) =>
      agentId === buyerId
        ? {
            ok: true,
            value: {
              agentId,
              keyId,
              algorithm: 'ecdsa-p256-sha256',
              status: 'ACTIVE',
              publicKey: publicJwkOf(privateKey),
            },
          }
        : { ok: false, code: 'NOT_FOUND' },
    getActiveProfile: async () => ({
      ok: true,
      value: {
        agentId: sellerId,
        origin: ORIGIN,
        card: { supportedInterfaces: card['supportedInterfaces'] },
      },
    }),
  } as unknown as RegistryClient;
  const seller = createSeller({
    registry,
    nonces: openNonceStore(path.join(dir, `${++stores}.sqlite`)),
    agentId: sellerId,
    agentOrigin: ORIGIN,
    handlers,
    messages: {
      get: (c, m) => answered.get(`${c} ${m}`),
      put: (c, m, e) => void answered.set(`${c} ${m}`, e),
    },
  });
  const faults: number[] = [];
  const egress: Egress = {
    async request({ method, headers, body }) {
      if (method === 'GET')
        return { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify(card)) };
      const fault = faults.shift();
      if (fault === 429) return { statusCode: 429, headers: {}, body: Buffer.alloc(0) };
      bodies.push(body as string);
      const response = await seller.handle({
        method: 'POST',
        target: '/a2a/jsonrpc',
        rawHeaders: Object.entries({ host: 'localhost:4100', ...headers }).flat() as string[],
        body: Buffer.from(body as string),
        remoteAddress: '127.0.0.1',
      });
      if (fault === 0) throw new Error('answer lost');
      return {
        statusCode: response.status,
        headers: response.headers,
        body: Buffer.from(response.body),
      };
    },
  };
  const buyer = createBuyer({
    agentId: buyerId,
    keyId,
    signer: {
      publicKey: publicJwkOf(privateKey),
      sign: async (data) =>
        sign('sha256', Buffer.from(data), { key: privateKey, dsaEncoding: 'ieee-p1363' }),
    },
    registry,
    egress,
    profile: 'test',
    localDevelopmentEnabled: true,
  });
  const ref: PaymentRef = {
    sellerAgentId: sellerId,
    negotiationId: randomUUID(),
    contextId: randomUUID(),
    taskId: randomUUID(),
    truthLabel: 'SIMULATED',
  };
  return { buyer, ref, seen, bodies, faults, buyerId, card };
}

describe('payment contract', () => {
  const base = {
    contract: 'aen.payment',
    version: '1.0',
    negotiationId: randomUUID(),
    truthLabel: 'SIMULATED',
    orderId,
  };
  const response = {
    ...base,
    type: 'PAYMENT_RESPONSE',
    inResponseTo: 'GET_PAYMENT',
    respondedAt: new Date().toISOString(),
  };

  it('accepts every request and result', () => {
    const paymentRequired = {
      x402Version: 2,
      resource: { url: `urn:aen:order:${orderId}` },
      accepts: [requirements],
    };
    for (const payload of [
      { ...base, type: 'GET_PAYMENT_TERMS' },
      { ...base, type: 'GET_PAYMENT' },
      { ...base, type: 'SUBMIT_PAYMENT', paymentPayload },
      { ...response, result: 'TERMS', paymentRequired },
      { ...response, result: 'PENDING' },
      { ...response, result: 'NONE' },
      { ...response, result: 'SETTLED', transaction: nonce },
      { ...response, result: 'FAILED', reason: 'REVERTED' },
      { ...response, result: 'EXPIRED' },
      { ...response, result: 'REFUSED', reason: 'WINDOW_CLOSED' },
    ])
      expect(validatePaymentPayload(payload)).toMatchObject({ ok: true });
  });

  it('refuses unknown fields, missing evidence and unknown values', () => {
    for (const payload of [
      { ...base, type: 'GET_PAYMENT', extra: 1 },
      { ...base, type: 'SUBMIT_PAYMENT' },
      { ...base, type: 'GET_PAYMENT', truthLabel: 'MAINNET' },
      { ...response, result: 'SETTLED' },
      { ...response, result: 'REFUSED' },
      { ...response, result: 'PENDING', transaction: nonce },
    ])
      expect(validatePaymentPayload(payload)).toMatchObject({ ok: false });
  });
});

describe('cards', () => {
  it('advertises payment only when asked, always optional, leaving other cards unchanged', () => {
    const plain = buildSellerCard(identity, skill);
    expect(JSON.stringify(plain)).toBe(JSON.stringify(buildSellerCard(identity, skill, {})));
    expect(checkCardSecurity(plain, true, true)).toBe('PAYMENT_EXTENSION_NOT_ADVERTISED');
    const paying = buildSellerCard(identity, skill, { payment: true });
    expect(checkCardSecurity(paying, true)).toBeNull();
    expect(checkCardSecurity(paying, false, true)).toBeNull();
  });
});

describe('buyer to seller', () => {
  it('delivers a signed request and returns the matching answer', async () => {
    const s = setup();
    await expect(
      s.buyer.payment(s.ref, { type: 'SUBMIT_PAYMENT', orderId, paymentPayload }),
    ).resolves.toMatchObject({ result: 'PENDING', orderId });
    expect(s.seen).toEqual([{ type: 'SUBMIT_PAYMENT', caller: s.buyerId }]);
  });

  it('uses a new messageId for every retry, so progress can be learned', async () => {
    const s = setup();
    await s.buyer.payment(s.ref, { type: 'GET_PAYMENT', orderId });
    await s.buyer.payment(s.ref, { type: 'GET_PAYMENT', orderId });
    const ids = s.bodies.map((b) => JSON.parse(b).params.message.messageId);
    expect(new Set(ids).size).toBe(2);
    expect(s.seen).toHaveLength(2);
  });

  it('applies a lost-answer retry once', async () => {
    const s = setup();
    s.faults.push(0);
    await expect(s.buyer.payment(s.ref, { type: 'GET_PAYMENT', orderId })).resolves.toMatchObject({
      result: 'PENDING',
    });
    expect(s.seen).toHaveLength(1);
  });

  it('reports a busy seller as retryable', async () => {
    const s = setup();
    s.faults.push(429);
    await expect(s.buyer.payment(s.ref, { type: 'GET_PAYMENT', orderId })).rejects.toMatchObject({
      failure: 'SELLER_UNAVAILABLE',
    });
    expect(s.seen).toHaveLength(0);
  });

  it('refuses an answer in the other truth mode', async () => {
    const s = setup();
    await expect(
      s.buyer.payment({ ...s.ref, truthLabel: 'LIVE' }, { type: 'GET_PAYMENT', orderId }),
    ).rejects.toThrow(BuyerError);
  });

  it('sends nothing to a seller that does not advertise payment', async () => {
    const s = setup({ advertise: false });
    await expect(s.buyer.takesPayment(s.ref.sellerAgentId)).resolves.toBe(false);
    await expect(s.buyer.payment(s.ref, { type: 'GET_PAYMENT', orderId })).rejects.toMatchObject({
      detail: 'PAYMENT_EXTENSION_NOT_ADVERTISED',
    });
    expect(s.bodies).toHaveLength(0);
  });

  it('gets "unsupported operation" from a seller without a payment handler', async () => {
    const s = setup({ handler: false });
    await expect(s.buyer.payment(s.ref, { type: 'GET_PAYMENT', orderId })).rejects.toMatchObject({
      failure: 'SELLER_REFUSED_MESSAGE',
      detail: '-32004',
    });
  });
});
