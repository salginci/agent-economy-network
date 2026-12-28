// SPDX-License-Identifier: Apache-2.0
// The testnet preparation tools (T021). No key is generated and nothing is signed: the probe gets a stub
// signer, and the records are written by hand. Loopback only.
import { openPaymentStore } from '@aen/payments';
import { startFakeChain, type FakeChain } from '@aen/payments/fake/chainServer';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { keccak256 } from 'viem';
import { USDC_ADDRESS } from '@aen/payments';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { probe } from '../facilitatorProbe.js';
import { contract, records, rpcRange, wallet } from '../testnetCheck.js';

const PAYER = `0x${'a'.repeat(40)}`;
const PAYEE = `0x${'1'.repeat(40)}`;
/** Not a real signature: distinct parts, so that any leaked fragment can be recognised. */
const R = '1f8a3c6e9b2d4075'.repeat(4);
const S = 'c4e07a19d3b8526f'.repeat(4);
const SIGNATURE = `0x${R}${S}1b`;
const stub = { address: PAYER, sign: async () => SIGNATURE };
const paths: string[] = [];
let answer: unknown;
let server: Server;
let url: string;
let fake: FakeChain;

beforeAll(async () => {
  server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      paths.push(request.url ?? '');
      const { status, body } = answer as { status: number; body: string };
      response.writeHead(status).end(body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = await startFakeChain();
});
afterAll(async () => {
  server.close();
  await fake.close();
});

describe('facilitator probe', () => {
  const run = async (status: number, body: unknown) => {
    answer = { status, body: typeof body === 'string' ? body : JSON.stringify(body) };
    const lines: string[] = [];
    const say = (line: string) => lines.push(line);
    const accepted = await probe({
      facilitatorUrl: url,
      signer: stub,
      payTo: PAYEE,
      say,
      checkToken: async () => {},
    });
    return { accepted, lines };
  };
  const shown = (verdict: string, reason: string) => [
    `verdict: ${verdict}`,
    `reason: ${reason}`,
    `payer: ${PAYER}`,
  ];

  it('signs and sends nothing when the token check fails', async () => {
    const sign = vi.fn(async () => '0x');
    const checkToken = async () => {
      throw new Error('the USDC contract is not the reviewed one');
    };
    await expect(
      probe({
        facilitatorUrl: 'http://127.0.0.1:1',
        signer: { address: PAYEE, sign },
        payTo: PAYEE,
        say: () => undefined,
        checkToken,
      }),
    ).rejects.toThrow('not the reviewed one');
    expect(sign).not.toHaveBeenCalled();
  });

  it('calls verify only and prints a verdict, a reason code and the payer', async () => {
    await expect(run(200, { isValid: true })).resolves.toEqual({
      accepted: true,
      lines: shown('ACCEPTED', 'NONE'),
    });
    await expect(
      run(200, { isValid: false, invalidReason: 'invalid_exact_evm_signature' }),
    ).resolves.toEqual({
      accepted: false,
      lines: shown('NOT_ACCEPTED', 'invalid_exact_evm_signature'),
    });
    expect(paths).toEqual(['/verify', '/verify']);
  });

  it('prints nothing else the facilitator says, however the signature is cut up', async () => {
    const fragments = `r=0x${R} s=0x${S} v=27`;
    const spaced = (SIGNATURE.match(/.{1,8}/g) as string[]).join(' ');
    const dotted = [R.slice(0, 8), R.slice(8, 16), R.slice(16, 24)].join('.');
    for (const body of [
      { isValid: false, invalidReason: fragments },
      { isValid: false, invalidReason: spaced },
      { isValid: false, invalidReason: `sig_${R.slice(0, 16)}_${S.slice(0, 16)}` },
      {
        isValid: false,
        invalidReason: dotted,
      },
      { isValid: false, invalidReason: 'deadbeefcafe' },
      { isValid: false, invalidReason: { r: R, s: S } },
      { isValid: false, invalidMessage: `call failed with args (${fragments})`, payer: SIGNATURE },
      { isValid: false, error: 'PRIVATE: api key sk-test-123', echo: SIGNATURE },
      `<html>${fragments}</html>`,
      'null',
    ])
      for (const status of [200, 500]) {
        const { accepted, lines } = await run(status, body);
        expect(accepted).toBe(false);
        expect(lines).toEqual(shown('NOT_ACCEPTED', `HTTP_${status}`));
      }
  });

  it('does not accept a success claim on an error status', async () => {
    await expect(run(500, { isValid: true })).resolves.toMatchObject({ accepted: false });
  });

  it('refuses to sign without the approval flag', () => {
    const run = spawnSync(
      process.execPath,
      [
        '--import',
        createRequire(import.meta.url).resolve('tsx'),
        path.resolve(import.meta.dirname, '../facilitatorProbe.ts'),
        '--pay-to',
        PAYEE,
      ],
      { encoding: 'utf8' },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('get approval');
  });
});

describe('read-only check', () => {
  it('prints records without the signed authorization', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'aen-check-')), 'payments.sqlite');
    const store = openPaymentStore(file);
    const { orderId } = store.create({
      role: 'seller',
      orderId: 'o1',
      negotiationId: 'n1',
      contextId: 'c',
      negotiationTaskId: 't',
      productId: 'sticker-pack',
      orderPlacedAt: new Date().toISOString(),
      fromBlock: '0',
      buyerAgentId: 'b',
      sellerAgentId: 's',
      payTo: PAYEE,
      amountCents: 260,
      validBefore: 1_900_000_000,
      truthLabel: 'LIVE',
    });
    store.move('seller', orderId, 'SUBMITTED', {
      payer: PAYER,
      nonce: `0x${'b'.repeat(64)}`,
      authorization: { payload: { signature: SIGNATURE } } as never,
    });
    store.close();
    const lines: string[] = [];
    await records(fake.url, file, (l) => lines.push(l));
    const text = lines.join('\n');
    expect(text).toContain('seller order o1: SUBMITTED');
    expect(text).toContain('authorization not used');
    expect(text).toContain('PAYMENT_SUBMITTED');
    expect(text).not.toContain(SIGNATURE);
  });

  it('reports whether an endpoint serves the search range', async () => {
    await expect(rpcRange(fake.url, () => undefined)).resolves.toBe(true);
    const limited = createServer((request, response) => {
      let body = '';
      request.on('data', (c) => (body += c));
      request.on('end', () => {
        const { method } = JSON.parse(body) as { method: string };
        if (method === 'eth_getLogs') return void response.writeHead(413).end();
        const block = { number: '0x1000', timestamp: '0x1', hash: '0x0' };
        response.end(JSON.stringify({ result: method === 'eth_chainId' ? '0x14a34' : block }));
      });
    });
    await new Promise<void>((r) => limited.listen(0, '127.0.0.1', r));
    const limitedUrl = `http://127.0.0.1:${(limited.address() as AddressInfo).port}`;
    await expect(rpcRange(limitedUrl, () => undefined)).resolves.toBe(false);
    limited.close();
  });

  it('passes only when the token is the verified code', async () => {
    const code = '0x6001';
    const node = createServer((request, response) => {
      let body = '';
      request.on('data', (c) => (body += c));
      request.on('end', () => {
        const { method } = JSON.parse(body) as { method: string };
        const result = {
          eth_chainId: '0x14a34',
          eth_getCode: code,
          eth_getStorageAt: `0x${'0'.repeat(24)}${'2'.repeat(40)}`,
        }[method];
        response.end(JSON.stringify({ result }));
      });
    });
    await new Promise<void>((r) => node.listen(0, '127.0.0.1', r));
    const nodeUrl = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
    const same = {
      proxy: USDC_ADDRESS,
      implementation: `0x${'2'.repeat(40)}`,
      library: `0x${'3'.repeat(40)}`,
      implementationSlot: '0x1',
      proxyCodeHash: keccak256(code),
      implementationCodeHash: keccak256(code),
      libraryCodeHash: keccak256(code),
    };
    await expect(contract(nodeUrl, () => undefined, same)).resolves.toBe(true);
    for (const changed of [
      { implementation: `0x${'4'.repeat(40)}` },
      { proxyCodeHash: keccak256('0x00') },
      { implementationCodeHash: keccak256('0x00') },
      { libraryCodeHash: keccak256('0x00') },
    ])
      await expect(contract(nodeUrl, () => undefined, { ...same, ...changed })).resolves.toBe(
        false,
      );
    // Against the real pinned values this stand-in is refused.
    await expect(contract(nodeUrl, () => undefined)).resolves.toBe(false);
    node.close();
  });

  it('refuses another chain before reading anything', async () => {
    const lines: string[] = [];
    const server = createServer((_, response) =>
      response.end(JSON.stringify({ result: '0x2105' })),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const mainnet = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await expect(wallet(mainnet, PAYER, (l) => lines.push(l))).rejects.toThrow('not Base Sepolia');
    server.close();
    expect(lines).toHaveLength(0);
  });
});
