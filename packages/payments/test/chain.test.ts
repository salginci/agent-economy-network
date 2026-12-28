// SPDX-License-Identifier: Apache-2.0
// T009 to T011: the real RPC and facilitator adapters against the loopback fake. SIMULATED throughout.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PaymentPayload, PaymentRequirements } from '@aen/agent-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { orderNonce } from '../src/authorization.js';
import { rpcChain } from '../src/chain.js';
import { checkEndpoint } from '../src/endpoint.js';
import { x402Facilitator } from '../src/facilitator.js';
import { startFakeChain, type FakeChain } from '../src/fake/chainServer.js';
import { NETWORK, USDC_ADDRESS } from '../src/network.js';
import { ephemeralSigner } from '../src/signer.js';
import { inspect, revertedAtDepth, type Expected } from '../src/verify.js';
import { BUYER, PAYEE, SELLER, address } from './helpers.js';

let fake: FakeChain | undefined;
afterEach(() => fake?.close());

async function setup(validFor = 900) {
  const clock = { ms: Date.parse('2027-01-01T00:00:00Z') };
  fake = await startFakeChain({ now: () => clock.ms });
  const chain = rpcChain(fake.url);
  const facilitator = x402Facilitator(fake.url, 300);
  const signer = ephemeralSigner();
  const nonce = orderNonce({
    payer: signer.address,
    buyerAgentId: BUYER,
    sellerAgentId: SELLER,
    orderId: 'order-1',
  });
  const validBefore = clock.ms / 1000 + validFor;
  const requirements: PaymentRequirements = {
    scheme: 'exact',
    network: NETWORK,
    amount: '2000000',
    asset: USDC_ADDRESS,
    payTo: PAYEE,
    maxTimeoutSeconds: 900,
    extra: { name: 'USDC', version: '2' },
  };
  const authorization = {
    from: signer.address,
    to: PAYEE,
    value: '2000000',
    validAfter: '0',
    validBefore: String(validBefore),
    nonce,
  };
  const payload: PaymentPayload = {
    x402Version: 2,
    resource: { url: 'urn:aen:order:x' },
    accepted: requirements,
    payload: { signature: await signer.sign(authorization), authorization },
  };
  const expected: Expected = {
    payer: signer.address,
    payTo: PAYEE,
    amountAtomic: 2_000_000n,
    nonce,
    validBefore,
    fromBlock: String((await chain.head()).number),
  };
  const submit = () => facilitator.submit(payload, requirements);
  const look = (change: Partial<Expected> = {}) => inspect(chain, { ...expected, ...change });
  /** Advances the fake chain; a block is 200 ms. */
  const blocks = (n: number) => void (clock.ms += n * 200);
  return { clock, chain, fake, signer, payload, requirements, submit, look, blocks, expected };
}

describe('verification', () => {
  it('is settled only with 25 L2 blocks on top', async () => {
    const s = await setup();
    await expect(s.submit()).resolves.toMatchObject({ kind: 'ACCEPTED' });
    s.blocks(24);
    await expect(s.look()).resolves.toEqual({ status: 'OPEN' });
    s.blocks(1);
    await expect(s.look()).resolves.toMatchObject({ status: 'SETTLED', confirmations: 25n });
  });

  it('never accepts another payee or amount, and expires such an order', async () => {
    const s = await setup();
    await s.submit();
    s.blocks(30);
    await expect(s.look({ payTo: address('9') })).resolves.toEqual({ status: 'OPEN' });
    await expect(s.look({ amountAtomic: 1n })).resolves.toEqual({ status: 'OPEN' });
    s.blocks(5000);
    await expect(s.look({ amountAtomic: 1n })).resolves.toEqual({ status: 'UNUSABLE' });
  });

  it('says unusable only from a confirmed block at or past expiry', async () => {
    const s = await setup();
    s.blocks(900 * 5 + 24);
    await expect(s.look()).resolves.toEqual({ status: 'OPEN' });
    s.blocks(1);
    await expect(s.look()).resolves.toEqual({ status: 'UNUSABLE' });
  });

  it('finds a transfer across search chunks', async () => {
    const s = await setup(1800);
    s.blocks(4100);
    await s.submit();
    s.blocks(4000);
    await expect(s.look()).resolves.toMatchObject({ status: 'SETTLED' });
  });

  it('recognizes a revocation made outside AEN, which then blocks the transfer', async () => {
    const s = await setup();
    expect(s.fake.revoke(s.expected.payer, s.expected.nonce)).toBe(true);
    await expect(s.fake.execute(s.payload)).resolves.toBe(false);
    s.blocks(30);
    await expect(s.look()).resolves.toEqual({ status: 'OPEN' });
    s.blocks(5000);
    await expect(s.look()).resolves.toEqual({ status: 'UNUSABLE', reason: 'CANCELED_ON_CHAIN' });
  });

  it('cannot revoke after the transfer: whichever is first wins', async () => {
    const s = await setup();
    await expect(s.fake.execute(s.payload)).resolves.toBe(true);
    expect(s.fake.revoke(s.expected.payer, s.expected.nonce)).toBe(false);
  });

  it('enforces the strict time window', async () => {
    const s = await setup(60);
    s.blocks(60 * 5);
    await expect(s.submit()).resolves.toEqual({ kind: 'NOT_SUBMITTED', reason: 'invalid_time' });
  });

  it('proves a revert only at depth', async () => {
    const s = await setup();
    s.fake.control.settleFaults.push('revert');
    const result = await s.submit();
    expect(result.kind).toBe('UNKNOWN');
    const hash = (result as { transaction: string }).transaction;
    await expect(revertedAtDepth(s.chain, hash)).resolves.toBe(false);
    s.blocks(25);
    await expect(revertedAtDepth(s.chain, hash)).resolves.toBe(true);
  });

  it('throws, never answers "no", when the chain cannot be read or is the wrong one', async () => {
    const s = await setup();
    s.fake.control.rpcDown = true;
    await expect(s.look()).rejects.toThrow();
    s.fake.control.rpcDown = false;
    s.fake.control.chainId = 8453;
    await expect(rpcChain(s.fake.url).head()).rejects.toThrow('not Base Sepolia');
  });
});

describe('facilitator client', () => {
  it('knows nothing was submitted only when settle was never called', async () => {
    const s = await setup();
    s.fake.control.verifyInvalid = true;
    await expect(s.submit()).resolves.toEqual({ kind: 'NOT_SUBMITTED', reason: 'refused' });
    s.fake.control.facilitatorDown = true;
    await expect(s.submit()).resolves.toEqual({ kind: 'NOT_SUBMITTED', reason: 'HTTP_503' });
    expect(s.fake.control.submissions).toHaveLength(0);
  });

  it('treats every unclear settle answer as unknown', async () => {
    for (const fault of ['timeout-before', 'timeout-after', 'error', 'pending'] as const) {
      const s = await setup();
      s.fake.control.settleFaults.push(fault);
      await expect(s.submit()).resolves.toMatchObject({ kind: 'UNKNOWN' });
      await s.fake.close();
    }
  });
});

describe('endpoints', () => {
  it('keeps simulated and testnet modes apart', () => {
    expect(checkEndpoint('http://127.0.0.1:1', 'SIMULATED')).toBe('http://127.0.0.1:1');
    expect(() => checkEndpoint('https://sepolia.base.org', 'SIMULATED')).toThrow('fake chain');
    expect(() => checkEndpoint('http://127.0.0.1:1', 'LIVE')).toThrow('https');
    expect(() => checkEndpoint('http://sepolia.base.org', 'LIVE')).toThrow('https');
    expect(checkEndpoint('https://sepolia.base.org/', 'LIVE')).toBe('https://sepolia.base.org');
  });
});

describe('facilitator request', () => {
  it('sends the x402 v2 fields to verify, then to settle', async () => {
    const s = await setup();
    const seen: { path: string; body: Record<string, Record<string, unknown>> }[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (c: Buffer) => chunks.push(c));
      request.on('end', () => {
        seen.push({ path: request.url ?? '', body: JSON.parse(Buffer.concat(chunks).toString()) });
        response.end(JSON.stringify({ isValid: true, success: false }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    await x402Facilitator(`http://127.0.0.1:${port}`).submit(s.payload, s.requirements);
    server.close();
    expect(seen.map((r) => r.path)).toEqual(['/verify', '/settle']);
    for (const { body } of seen) {
      expect(Object.keys(body)).toEqual(['x402Version', 'paymentPayload', 'paymentRequirements']);
      expect(Object.keys(body['paymentPayload'] ?? {}).sort()).toEqual([
        'accepted',
        'payload',
        'resource',
        'x402Version',
      ]);
      expect(Object.keys(body['paymentRequirements'] ?? {}).sort()).toEqual([
        'amount',
        'asset',
        'extra',
        'maxTimeoutSeconds',
        'network',
        'payTo',
        'scheme',
      ]);
    }
  });
});

describe('facilitator reason', () => {
  it('keeps a short code and nothing that could carry the signed payload', async () => {
    const s = await setup();
    s.fake.control.verifyInvalid = true;
    for (const [sent, kept] of [
      ['invalid_exact_evm_signature', 'invalid_exact_evm_signature'],
      [s.payload.payload.signature, 'NO_REASON_GIVEN'],
      [s.payload.payload.signature.slice(2, 70), 'NO_REASON_GIVEN'],
      [JSON.stringify(s.payload), 'NO_REASON_GIVEN'],
    ] as const) {
      s.fake.control.verifyReason = sent;
      await expect(s.submit()).resolves.toEqual({ kind: 'NOT_SUBMITTED', reason: kept });
    }
  });

  it('reads the reason from an HTTP error answer, at verify and at settle', async () => {
    const s = await setup();
    let failing = '/verify';
    const server = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        if (request.url !== failing) return void response.end('{"isValid":true}');
        response
          .writeHead(400)
          .end(JSON.stringify({ invalidReason: 'bad_nonce', errorReason: 'settle_broke' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = x402Facilitator(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await expect(client.submit(s.payload, s.requirements)).resolves.toEqual({
      kind: 'NOT_SUBMITTED',
      reason: 'bad_nonce',
    });
    failing = '/settle';
    await expect(client.submit(s.payload, s.requirements)).resolves.toEqual({
      kind: 'UNKNOWN',
      reason: 'settle_broke',
    });
    server.close();
  });
});
