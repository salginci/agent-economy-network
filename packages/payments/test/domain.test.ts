// SPDX-License-Identifier: Apache-2.0
// T002 to T004: network guard, amounts, authorization, signer and store. Ephemeral keys only.
import { chmodSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { recoverTypedDataAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { atomicFromCents } from '../src/amounts.js';
import { assertSigningWindow, orderNonce, typedData, validBeforeOf } from '../src/authorization.js';
import { USDC_ADDRESS, assertNetwork } from '../src/network.js';
import { createKeyFile, ephemeralSigner, loadKeySigner } from '../src/signer.js';
import { openPaymentStore } from '../src/store.js';
import { BUYER, SELLER, address, newPayment, tempDir } from './helpers.js';

describe('network and amounts', () => {
  it('allows only Base Sepolia test USDC', () => {
    expect(() => assertNetwork('eip155:84532', USDC_ADDRESS.toLowerCase())).not.toThrow();
    expect(() => assertNetwork('eip155:8453', USDC_ADDRESS)).toThrow('Base Sepolia');
    expect(() => assertNetwork('eip155:84532', address('2'))).toThrow('USDC');
  });

  it('converts whole cents and refuses everything else', () => {
    expect(atomicFromCents(1)).toBe(10_000n);
    expect(atomicFromCents(500)).toBe(5_000_000n);
    for (const cents of [0, -1, 1.5, 501, Number.NaN])
      expect(() => atomicFromCents(cents)).toThrow();
  });
});

describe('authorization', () => {
  const input = { payer: address('a'), buyerAgentId: BUYER, sellerAgentId: SELLER, orderId: 'o1' };

  it('derives one nonce per payer and order', () => {
    const nonce = orderNonce(input);
    expect(nonce).toMatch(/^0x[0-9a-f]{64}$/);
    expect(orderNonce({ ...input, payer: address('A') })).toBe(nonce);
    expect(orderNonce({ ...input, orderId: 'o2' })).not.toBe(nonce);
    expect(orderNonce({ ...input, payer: address('b') })).not.toBe(nonce);
  });

  it('expires with the order and refuses a window outside 60 seconds to 16 minutes', () => {
    const placed = '2027-01-01T00:00:00.000Z';
    const validBefore = validBeforeOf(placed);
    expect(validBefore).toBe(Date.parse(placed) / 1000 + 900);
    const at = (remaining: number) => (validBefore - remaining) * 1000;
    for (const ok of [60, 900, 960])
      expect(() => assertSigningWindow(validBefore, at(ok))).not.toThrow();
    for (const bad of [59, 961, -5])
      expect(() => assertSigningWindow(validBefore, at(bad))).toThrow();
  });

  it('signs a transfer that recovers to the payer', async () => {
    const signer = ephemeralSigner();
    const authorization = {
      from: signer.address,
      to: address('1'),
      value: '2000000',
      validAfter: '0',
      validBefore: '1800000000',
      nonce: orderNonce(input),
    };
    const signature = (await signer.sign(authorization)) as `0x${string}`;
    await expect(recoverTypedDataAddress({ ...typedData(authorization), signature })).resolves.toBe(
      signer.address,
    );
  });

  it('reads only an owner-only key file, and never creates or overwrites one by itself', () => {
    const file = path.join(tempDir(), 'wallet.key');
    expect(() => loadKeySigner(file)).toThrow('cannot open');
    const created = createKeyFile(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadKeySigner(file).address).toBe(created);
    expect(() => createKeyFile(file)).toThrow();
    const link = `${file}.link`;
    symlinkSync(file, link);
    expect(() => loadKeySigner(link)).toThrow('cannot open');
    chmodSync(file, 0o640);
    const key = readFileSync(file, 'utf8').trim();
    expect(() => loadKeySigner(file)).toThrow(/mode 600/);
    try {
      loadKeySigner(file);
    } catch (error) {
      expect(String(error)).not.toContain(key);
    }
  });
});

describe('store', () => {
  const payload = {
    x402Version: 2,
    resource: { url: 'urn:aen:order:x' },
    accepted: {} as never,
    payload: { signature: `0x${'5'.repeat(130)}`, authorization: {} as never },
  } as const;

  it('keeps one record per role and order, and survives a restart', () => {
    const file = path.join(tempDir(), 'payments.sqlite');
    const store = openPaymentStore(file);
    const input = newPayment();
    const first = store.create(input);
    expect(store.create(input).paymentId).toBe(first.paymentId);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    store.close();
    expect(openPaymentStore(file).get('buyer', input.orderId)).toEqual(first);
  });

  it('allows only listed transitions, one event each, and drops the signature when final', () => {
    const store = openPaymentStore(path.join(tempDir(), 'p.sqlite'));
    const { orderId } = store.create(newPayment());
    expect(() => store.move('buyer', orderId, 'SETTLED')).toThrow('REQUIRED to SETTLED');
    store.move('buyer', orderId, 'AUTHORIZED');
    store.setAuthorization('buyer', orderId, payload);
    expect(() => store.setAuthorization('buyer', orderId, payload)).toThrow();
    store.move('buyer', orderId, 'SUBMITTED');
    expect(() => store.move('buyer', orderId, 'AUTHORIZED')).toThrow();
    const settled = store.move('buyer', orderId, 'SETTLED');
    expect(settled.authorization).toBeUndefined();
    for (const to of ['EXPIRED', 'SUBMITTED', 'AUTHORIZED'] as const)
      expect(() => store.move('buyer', orderId, to)).toThrow();
    const events = store.events(orderId);
    expect(events.map((e) => e.type)).toEqual([
      'PAYMENT_TERMS_ISSUED',
      'PAYMENT_AUTHORIZED',
      'PAYMENT_SUBMITTED',
      'PAYMENT_SETTLED',
    ]);
    expect(JSON.stringify(events)).not.toContain('5'.repeat(130));
  });

  it('gives a gate one winner, also across two connections', () => {
    const file = path.join(tempDir(), 'p.sqlite');
    const a = openPaymentStore(file);
    const b = openPaymentStore(file);
    a.openGate('o', 100);
    expect(b.openGate('o', 999).expiresAt).toBe(100);
    expect(a.setGate('o', 'OPEN', 'PAYMENT_HELD')).toBe(true);
    expect(b.setGate('o', 'OPEN', 'CANCELED')).toBe(false);
  });
});
