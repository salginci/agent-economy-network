// SPDX-License-Identifier: Apache-2.0
// FR-029: nothing is signed or submitted unless the token is the reviewed code at that moment.
// SIMULATED: loopback fake chain with stand-in code, throwaway keys.
import { keccak256 } from 'viem';
import { afterEach, describe, expect, it } from 'vitest';
import { rpcChain } from '../src/chain.js';
import { USDC_ADDRESS, VERIFIED_TOKEN } from '../src/network.js';
import { assertVerifiedToken, tokenPins } from '../src/token.js';
import { SELLER } from './helpers.js';
import { world, type World } from './world.js';

let current: World | undefined;
afterEach(async () => {
  await current?.seller.idle();
  await current?.fake.close();
});
const start = async () => (current = await world());

type Control = World['fake']['control'];
const OTHER = `0x${'9'.repeat(40)}`;
const changes: [string, string, (c: Control) => void][] = [
  ['another implementation', '(implementation)', (c) => (c.implementation = OTHER)],
  [
    'changed implementation code',
    '(implementation code hash)',
    (c) => (c.code[VERIFIED_TOKEN.implementation] = '0x00'),
  ],
  ['changed proxy code', '(proxy code hash)', (c) => (c.code[USDC_ADDRESS.toLowerCase()] = '0x00')],
  ['changed library code', '(library code hash)', (c) => (c.code[VERIFIED_TOKEN.library] = '0x00')],
  ['another chain', 'chain ID', (c) => (c.chainId = 8453)],
  ['an unreadable code', 'could not be read', (c) => c.failMethods.push('eth_getCode')],
  ['an unreadable slot', 'could not be read', (c) => c.failMethods.push('eth_getStorageAt')],
  ['an unreadable chain ID', 'could not be read', (c) => c.failMethods.push('eth_chainId')],
];
const upgrade = (c: Control) => (c.implementation = OTHER);
const restore = (c: Control) => (c.implementation = VERIFIED_TOKEN.implementation);

describe('the token check', () => {
  it('passes on the expected contract', async () => {
    const w = await start();
    await expect(assertVerifiedToken(rpcChain(w.fake.url), 'SIMULATED')).resolves.toBeUndefined();
  });

  it('holds testnet to the reviewed values, which the stand-in does not have', async () => {
    const w = await start();
    expect(tokenPins('LIVE')).toBe(VERIFIED_TOKEN);
    expect(tokenPins('LIVE').proxy).toBe(USDC_ADDRESS);
    expect(tokenPins('LIVE').implementationCodeHash).not.toBe(keccak256('0x5101'));
    await expect(assertVerifiedToken(rpcChain(w.fake.url), 'LIVE')).rejects.toThrow(
      'not the reviewed one (proxy code hash, implementation code hash, library code hash)',
    );
  });

  it.each(changes)('fails closed on %s, naming no endpoint', async (_, said, change) => {
    const w = await start();
    // A reader that already confirmed the chain must still notice.
    const chain = rpcChain(w.fake.url);
    await chain.head();
    change(w.fake.control);
    const error = await assertVerifiedToken(chain, 'SIMULATED').then(
      () => undefined,
      (e: Error) => e,
    );
    expect(error?.message).toContain(said);
    expect(error?.message).not.toContain('127.0.0.1');
  });
});

describe('the buyer', () => {
  it.each(changes)('signs and reserves nothing on %s', async (_, said, change) => {
    const w = await start();
    const order = w.order();
    // Changed once both sides have read the chain, as between two payments of a running agent.
    await w.buyer.precheck(SELLER, 1);
    w.hooks.onAnswer = () => change(w.fake.control);
    const result = await w.buyer.pay(order);
    expect(result.message).toMatch(/^not paid, nothing signed: /);
    expect(result.message).toContain(said);
    expect(w.signatures.count).toBe(0);
    expect(w.sent.map((r) => r.type)).toEqual(['GET_PAYMENT_TERMS']);
    expect(w.buyerStore().countedCents()).toBe(0);
  });

  it('does not send on resume, keeps the one authorization and sends it once the check passes', async () => {
    const w = await start();
    const order = w.order();
    w.faults.SUBMIT_PAYMENT = ['lose-request'];
    await w.buyer.pay(order);
    w.restartBuyer();
    upgrade(w.fake.control);
    const sent = w.sent.length;
    const [held] = await w.buyer.resume();
    expect(held?.message).toContain('Not sent: the USDC contract is not the reviewed one');
    expect(w.sent.slice(sent).map((r) => r.type)).toEqual(['GET_PAYMENT']);
    expect(w.fake.control.facilitatorCalls).toBe(0);
    restore(w.fake.control);
    const [paid] = await w.buyer.resume();
    await w.seller.idle();
    expect(w.signatures.count).toBe(1);
    expect(w.fake.control.submissions).toHaveLength(1);
    expect(paid?.record?.orderId).toBe(order.orderId);
  });

  it('checks again after signing, before the authorization leaves', async () => {
    const w = await start();
    // The token changes while the seller is asked whether it holds a payment.
    w.hooks.onDeliver = (r) => void (r.type === 'GET_PAYMENT' && upgrade(w.fake.control));
    const result = await w.buyer.pay(w.order());
    expect(w.signatures.count).toBe(1);
    expect(result.record?.state).toBe('AUTHORIZED');
    expect(w.sent.map((r) => r.type)).toEqual(['GET_PAYMENT_TERMS', 'GET_PAYMENT']);
  });
});

describe('the seller', () => {
  it('gives the facilitator nothing on a failed check, and takes the same authorization later', async () => {
    const w = await start();
    const order = w.order();
    // The buyer's checks pass; the token changes as its submission arrives.
    w.hooks.onDeliver = (r) => void (r.type === 'SUBMIT_PAYMENT' && upgrade(w.fake.control));
    await w.buyer.pay(order);
    await w.seller.idle();
    expect(w.fake.control.facilitatorCalls).toBe(0);
    const record = w.sellerStore().get('seller', order.orderId);
    expect(record).toMatchObject({ state: 'FAILED', reason: 'TOKEN_UNVERIFIED' });
    expect(w.seller.describe(record as NonNullable<typeof record>)).toContain(
      'not sent to the facilitator: the USDC contract check failed',
    );
    expect(w.errors.map((e) => e.message).join()).toContain('not the reviewed one');

    delete w.hooks.onDeliver;
    restore(w.fake.control);
    await w.buyer.resume();
    await w.seller.idle();
    expect(w.signatures.count).toBe(1);
    expect(w.fake.control.submissions).toHaveLength(1);
  });
});
