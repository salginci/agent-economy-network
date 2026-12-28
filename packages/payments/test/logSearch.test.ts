// SPDX-License-Identifier: Apache-2.0
// The bounded search for an authorization's event, against the public RPC's 200-block log limit, at Base
// Sepolia's 0.2-second blocks (4,500 in one payment window). SIMULATED: throwaway keys, loopback only,
// controlled clock.
import type { PaymentPayload } from '@aen/agent-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { orderNonce } from '../src/authorization.js';
import {
  CANCELED_TOPIC,
  RATE_LIMIT_RETRIES,
  TRANSFER_TOPIC,
  USED_TOPIC,
  rpcChain,
  type ChainReader,
  type Log,
  type Receipt,
} from '../src/chain.js';
import { startFakeChain, type FakeChain } from '../src/fake/chainServer.js';
import { NETWORK, USDC_ADDRESS } from '../src/network.js';
import { ephemeralSigner } from '../src/signer.js';
import { inspect, type Expected } from '../src/verify.js';
import { BUYER, PAYEE, SELLER } from './helpers.js';

let fake: FakeChain | undefined;
afterEach(() => fake?.close());

/** An authorization signed at second 0 that expires at second 900. */
async function setup() {
  const clock = { ms: Date.parse('2027-01-01T00:00:00Z') };
  const start = clock.ms;
  fake = await startFakeChain({ now: () => clock.ms, blockMs: 200 });
  const chain = rpcChain(fake.url);
  const signer = ephemeralSigner();
  const nonce = orderNonce({
    payer: signer.address,
    buyerAgentId: BUYER,
    sellerAgentId: SELLER,
    orderId: 'o',
  });
  const authorization = {
    from: signer.address,
    to: PAYEE,
    value: '2000000',
    validAfter: '0',
    validBefore: String(start / 1000 + 900),
    nonce,
  };
  const payload: PaymentPayload = {
    x402Version: 2,
    resource: { url: 'urn:aen:order:x' },
    accepted: {
      scheme: 'exact',
      network: NETWORK,
      amount: '2000000',
      asset: USDC_ADDRESS,
      payTo: PAYEE,
      maxTimeoutSeconds: 900,
      extra: { name: 'USDC', version: '2' },
    },
    payload: { signature: await signer.sign(authorization), authorization },
  };
  const expected: Expected = {
    payer: signer.address,
    payTo: PAYEE,
    amountAtomic: 2_000_000n,
    nonce,
    validBefore: start / 1000 + 900,
    fromBlock: String((await chain.head()).number),
  };
  const node = fake;
  return {
    fake: node,
    chain,
    payer: signer.address,
    nonce,
    expected,
    at: (seconds: number) => void (clock.ms = start + seconds * 1000),
    execute: () => node.execute(payload),
    look: () => inspect(chain, expected),
  };
}

/** Every log query within the limit, and few of them however long the history is. */
function expectBounded(s: Awaited<ReturnType<typeof setup>>) {
  const { logQueries, stateReads } = s.fake.control;
  for (const [from, to] of logQueries) expect(to - from + 1n).toBeLessThanOrEqual(200n);
  expect(logQueries.length).toBeLessThanOrEqual(4);
  // One read at the confirmed depth, then one per halving of the range.
  expect(stateReads.length).toBeLessThanOrEqual(32);
}

const DAY = 86_400;

describe('the RPC log limit', () => {
  it('is enforced by the fake chain: 200 blocks are served, 201 refused', async () => {
    const s = await setup();
    await expect(s.chain.logs([TRANSFER_TOPIC], 1n, 200n)).resolves.toEqual([]);
    await expect(s.chain.logs([TRANSFER_TOPIC], 1n, 201n)).rejects.toThrow('HTTP 413');
  });
});

describe('finding a payment', () => {
  for (const [when, paid, seen] of [
    ['shortly after authorization', 2, 10],
    ['about 7 minutes after', 2, 420],
    ['close to the 15-minute expiry', 2, 895],
    ['a day after', 2, DAY],
    ['made near expiry', 898, 920],
    ['made in a middle range', 450, DAY],
    ['made just past the first range', 41, 100],
    ['made at the end of the first range', 39, 100],
  ] as const)
    it(`verifies a payment ${when}`, async () => {
      const s = await setup();
      s.at(paid);
      await expect(s.execute()).resolves.toBe(true);
      s.at(seen);
      await expect(s.look()).resolves.toMatchObject({ status: 'SETTLED' });
      expectBounded(s);
    });

  it('needs no old state for a payment made soon after the terms', async () => {
    const s = await setup();
    s.at(2);
    await s.execute();
    s.at(DAY);
    s.fake.control.historyBlocks = 1000n;
    await expect(s.look()).resolves.toMatchObject({ status: 'SETTLED' });
  });

  it('proves "unused" from the token state, without any log search', async () => {
    const s = await setup();
    s.at(1500);
    await expect(s.look()).resolves.toEqual({ status: 'UNUSABLE' });
    expect(s.fake.control.logQueries).toHaveLength(0);
  });
});

describe('a revocation', () => {
  for (const [when, revoked, seen] of [
    ['before expiry', 60, 1000],
    ['after expiry', 2000, 2100],
    ['a day after expiry, seen later still', DAY, DAY + 100],
  ] as const)
    it(`is found when made ${when}`, async () => {
      const s = await setup();
      s.at(revoked);
      expect(s.fake.revoke(s.payer, s.nonce)).toBe(true);
      s.at(seen);
      await expect(s.look()).resolves.toEqual({ status: 'UNUSABLE', reason: 'CANCELED_ON_CHAIN' });
      expectBounded(s);
    });
});

describe('an incomplete search', () => {
  it('never concludes anything from missing events, and stops', async () => {
    const s = await setup();
    s.at(450);
    await s.execute();
    s.fake.control.hideLogs = true;
    for (const seconds of [600, 1500, DAY]) {
      s.at(seconds);
      s.fake.control.logQueries.length = 0;
      s.fake.control.stateReads.length = 0;
      await expect(s.look()).resolves.toEqual({ status: 'UNKNOWN' });
      expectBounded(s);
    }
  });

  it('throws when any log query fails, and succeeds when asked again', async () => {
    const s = await setup();
    s.at(450);
    await s.execute();
    s.at(1500);
    // First range: use and revocation. Then the block found by halving.
    for (const failing of [1, 2, 3]) {
      s.fake.control.failLogQuery = failing;
      await expect(s.look()).rejects.toThrow();
    }
    await expect(s.look()).resolves.toMatchObject({ status: 'SETTLED' });
  });

  it('throws when the endpoint has no old state for a late payment', async () => {
    const s = await setup();
    s.at(450);
    await s.execute();
    s.at(DAY);
    s.fake.control.historyBlocks = 1000n;
    await expect(s.look()).rejects.toThrow();
  });
});

describe('a rate-limited endpoint', () => {
  it('is asked again after growing pauses, a limited number of times', async () => {
    const s = await setup();
    const pauses: number[] = [];
    const chain = rpcChain(s.fake.url, 3000, async (ms) => void pauses.push(ms));
    await chain.head();
    s.fake.control.rateLimited = 2;
    await expect(chain.head()).resolves.toBeDefined();
    expect(pauses).toEqual([500, 1000]);
    pauses.length = 0;
    s.fake.control.rateLimited = 100;
    await expect(chain.head()).rejects.toThrow('HTTP 429');
    expect(pauses).toHaveLength(RATE_LIMIT_RETRIES);
    expect(s.fake.control.rateLimited).toBe(100 - RATE_LIMIT_RETRIES - 1);
  });
});

/** The block the fake chain put the transfer or revocation in. */
const lastQuery = (s: Awaited<ReturnType<typeof setup>>) =>
  s.fake.control.logQueries.at(-1) as [bigint, bigint];

describe('the block found by halving', () => {
  it('is the block the nonce was used in, on both sides of every boundary', async () => {
    for (const offset of [199, 200, 201, 399, 400, 1234, 2500, 4499]) {
      const s = await setup();
      const first = BigInt(s.expected.fromBlock);
      s.at(offset / 5);
      await expect(s.execute()).resolves.toBe(true);
      const block = (await s.chain.head()).number;
      s.at(1000);
      await expect(s.look()).resolves.toMatchObject({ status: 'SETTLED', blockNumber: block });
      if (block > first + 199n) expect(lastQuery(s)).toEqual([block, block]);
      await s.fake.close();
    }
  });
});

describe('the confirmation depth and the expiry boundary', () => {
  it('needs 25 blocks on top of the payment, early and late', async () => {
    for (const paid of [2, 450]) {
      const s = await setup();
      s.at(paid);
      await s.execute();
      s.at(paid + 24 * 0.2);
      await expect(s.look()).resolves.toEqual({ status: 'OPEN' });
      s.at(paid + 25 * 0.2);
      await expect(s.look()).resolves.toMatchObject({ status: 'SETTLED', confirmations: 25n });
      await s.fake.close();
    }
  });

  it('gives up on an unused authorization exactly when the confirmed block reaches expiry', async () => {
    const s = await setup();
    // The confirmed block is five seconds behind the head.
    s.at(904.8);
    await expect(s.look()).resolves.toEqual({ status: 'OPEN' });
    s.at(905);
    await expect(s.look()).resolves.toEqual({ status: 'UNUSABLE' });
    await expect(s.execute()).resolves.toBe(false);
  });
});

describe('an inconsistent endpoint', () => {
  /** A payment (or revocation) past the first range, read through an endpoint that answers wrongly. */
  async function late(kind: 'pay' | 'revoke') {
    const s = await setup();
    s.at(450);
    if (kind === 'pay') await s.execute();
    else s.fake.revoke(s.payer, s.nonce);
    s.at(1500);
    const through = (wrong: Partial<ChainReader>) => inspect({ ...s.chain, ...wrong }, s.expected);
    const receipts = (change: (r: Receipt) => Receipt | undefined): Partial<ChainReader> => ({
      receipt: async (hash) => change((await s.chain.receipt(hash)) as Receipt),
    });
    return { s, through, receipts };
  }

  for (const kind of ['pay', 'revoke'] as const)
    it(`concludes nothing about a ${kind} its receipt does not bear out`, async () => {
      const { through, receipts } = await late(kind);
      for (const change of [
        () => undefined,
        (r: Receipt) => ({ ...r, success: false }),
        (r: Receipt) => ({ ...r, blockNumber: r.blockNumber + 100_000n }),
        // A block that is no longer the one at that height, as after a reorganization.
        (r: Receipt) => ({ ...r, blockHash: `0x${'f'.repeat(64)}` }),
        (r: Receipt) => ({ ...r, logs: [] }),
        // The same event for another nonce.
        (r: Receipt) => ({
          ...r,
          logs: r.logs.map((l) =>
            l.topics[0] === USED_TOPIC || l.topics[0] === CANCELED_TOPIC
              ? { ...l, topics: [l.topics[0], l.topics[1] as string, `0x${'e'.repeat(64)}`] }
              : l,
          ),
        }),
      ])
        await expect(through(receipts(change))).resolves.toEqual({ status: 'UNKNOWN' });
    });

  it('does not take another payment of the same amount for this one', async () => {
    const { s, through } = await late('pay');
    // The endpoint ignores the topics and returns a log pointing at an unrelated transaction.
    const other: Log = { address: USDC_ADDRESS, topics: [], data: '0x', transactionHash: '0xabc' };
    const real = await s.chain.logs([TRANSFER_TOPIC], lastQuery0(s), lastQuery0(s));
    await expect(
      through({
        logs: async () => [other],
        receipt: async () => ({
          success: true,
          blockNumber: BigInt(s.expected.fromBlock),
          blockHash: (await s.chain.block(BigInt(s.expected.fromBlock))).hash,
          logs: real,
        }),
      }),
    ).resolves.toEqual({ status: 'UNKNOWN' });
  });

  it('does not call a used nonce unpaid when no transfer of the payer is shown', async () => {
    const { through, receipts } = await late('pay');
    const withoutTransfer = receipts((r) => ({
      ...r,
      logs: r.logs.filter((l) => l.topics[0] !== TRANSFER_TOPIC),
    }));
    await expect(through(withoutTransfer)).resolves.toEqual({ status: 'UNKNOWN' });
  });

  it('concludes nothing when historical state is wrong or missing', async () => {
    const { s, through } = await late('pay');
    const head = (await s.chain.head()).number - 25n;
    const historical = (answer: () => Promise<boolean>): Partial<ChainReader> => ({
      authorizationUsed: (payer, nonce, at) =>
        at === head ? s.chain.authorizationUsed(payer, nonce, at) : answer(),
    });
    for (const lie of [true, false])
      await expect(through(historical(async () => lie))).resolves.toEqual({ status: 'UNKNOWN' });
    await expect(through(historical(() => Promise.reject(new Error('pruned'))))).rejects.toThrow(
      'pruned',
    );
  });
});

/** The block of the only transfer on this fake chain. */
function lastQuery0(s: Awaited<ReturnType<typeof setup>>): bigint {
  return BigInt(s.expected.fromBlock) + 450n * 5n;
}
