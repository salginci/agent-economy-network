// SPDX-License-Identifier: Apache-2.0
// The testnet preparation tools (T021). No key is generated and nothing is signed: the probe gets a stub
// signer, and the records are written by hand. Loopback only.
import { openPaymentStore, rpcChain, type PaymentSigner } from '@aen/payments';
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
const NOW = 1_800_000_000_000;
const paths: string[] = [];
let answer: unknown;
/** Called when a request arrives, before it is answered. */
let onRequest: () => void = () => undefined;
let server: Server;
let url: string;
let fake: FakeChain;

beforeAll(async () => {
  server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      paths.push(request.url ?? '');
      onRequest();
      // A connection dropped without an answer.
      if (answer === 'drop') return void request.socket.destroy();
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
      now: () => NOW,
      readBalance: async () => 10_000_000n,
      checkToken: async () => {},
    });
    return { accepted, lines };
  };
  /** Every line the probe may print. Only the nonce differs from run to run. */
  const evidence = [
    `payer: ${PAYER}`,
    `recipient: ${PAYEE}`,
    'amount: 10000 (atomic units, 6 decimals)',
    expect.stringMatching(/^nonce: 0x[0-9a-f]{64}$/),
    'validAfter: 0',
    'validBefore: 1800000900 (2027-01-15T08:15:00.000Z)',
    expect.stringMatching(/^Signed\. .*usable until validBefore, whatever the facilitator answers/),
  ];
  const shown = (verdict: string, reason: string) => [
    ...evidence,
    `verdict: ${verdict}`,
    `reason: ${reason}`,
    ...(verdict === 'UNCERTAIN'
      ? [expect.stringMatching(/^Inconclusive: neither accepted nor rejected.*may have reached/)]
      : []),
  ];

  /** Runs the probe against a balance read and records, in order, what happened. */
  const attempt = async (readBalance: () => Promise<bigint>) => {
    const happened: string[] = [];
    const sign = vi.fn(async () => {
      happened.push('sign');
      return SIGNATURE;
    });
    answer = { status: 200, body: JSON.stringify({ isValid: true }) };
    paths.length = 0;
    const result = probe({
      facilitatorUrl: url,
      signer: { address: PAYER, sign },
      payTo: PAYEE,
      say: () => undefined,
      readBalance: async () => {
        happened.push('balance');
        return readBalance();
      },
      checkToken: async () => {
        happened.push('token');
      },
    });
    return { result, sign, happened };
  };

  it.each([
    ['below the cap', 19_999_999n],
    ['exactly at the cap', 20_000_000n],
  ])('signs with a balance %s, and only after reading it', async (_, balance) => {
    const { result, happened } = await attempt(async () => balance);
    await expect(result).resolves.toBe(true);
    expect(happened).toEqual(['balance', 'token', 'sign']);
    expect(paths).toEqual(['/verify']);
  });

  it.each([
    ['is above the cap', async () => 20_000_001n, 'more than 20 USDC'],
    [
      'cannot be read',
      // A real failed read, from the local stand-in's RPC.
      async () => {
        fake.control.rpcDown = true;
        try {
          return await rpcChain(fake.url, 1_000).balanceOf(PAYER);
        } finally {
          fake.control.rpcDown = false;
        }
      },
      'the wallet balance cannot be read',
    ],
  ])('signs and sends nothing when the balance %s', async (_, readBalance, said) => {
    const { result, sign } = await attempt(readBalance);
    await expect(result).rejects.toThrow(said);
    await expect(result).rejects.not.toThrow('127.0.0.1');
    expect(sign).not.toHaveBeenCalled();
    expect(paths).toEqual([]);
  });

  it('prints exactly what was signed, before anything is sent', async () => {
    let signed: Parameters<PaymentSigner['sign']>[0] | undefined;
    const lines: string[] = [];
    let printedAtRequest: string[] = [];
    answer = { status: 200, body: JSON.stringify({ isValid: true }) };
    onRequest = () => (printedAtRequest = [...lines]);
    try {
      await probe({
        facilitatorUrl: url,
        signer: {
          address: PAYER,
          sign: async (authorization) => {
            signed = { ...authorization };
            return SIGNATURE;
          },
        },
        payTo: PAYEE,
        say: (line) => lines.push(line),
        now: () => NOW,
        readBalance: async () => 0n,
        checkToken: async () => {},
      });
    } finally {
      onRequest = () => undefined;
    }
    expect(printedAtRequest).toEqual(evidence);
    expect(printedAtRequest.slice(0, 6)).toEqual([
      `payer: ${signed?.from}`,
      `recipient: ${signed?.to}`,
      `amount: ${signed?.value} (atomic units, 6 decimals)`,
      `nonce: ${signed?.nonce}`,
      `validAfter: ${signed?.validAfter}`,
      expect.stringContaining(`validBefore: ${signed?.validBefore} (`),
    ]);
  });

  it('reports a dropped connection as uncertain, with the evidence already printed', async () => {
    const lines: string[] = [];
    answer = 'drop';
    await expect(
      probe({
        facilitatorUrl: url,
        signer: stub,
        payTo: PAYEE,
        say: (line) => lines.push(line),
        now: () => NOW,
        readBalance: async () => 0n,
        checkToken: async () => {},
      }),
    ).resolves.toBe(false);
    expect(lines).toEqual(shown('UNCERTAIN', 'NO_ANSWER'));
    expect(lines.join('\n')).not.toContain(R.slice(0, 8));
  });

  it.each([
    ['a readable refusal', 200, { isValid: false }, 'NOT_ACCEPTED', 'HTTP_200'],
    ['a refusal sent as a client error', 400, { isValid: false }, 'NOT_ACCEPTED', 'HTTP_400'],
    ['a server error', 503, { isValid: false }, 'UNCERTAIN', 'HTTP_503'],
    [
      'a server error with a code',
      500,
      { isValid: false, invalidReason: 'invalid_exact_evm_signature' },
      'UNCERTAIN',
      'invalid_exact_evm_signature',
    ],
    ['a client error with no verdict', 429, { error: 'slow down' }, 'UNCERTAIN', 'HTTP_429'],
    ['an answer with no verdict', 200, {}, 'UNCERTAIN', 'HTTP_200'],
    ['an unreadable answer', 200, '<html>', 'UNCERTAIN', 'HTTP_200'],
  ])(
    'tells a refusal from an inconclusive answer: %s',
    async (_, status, body, verdict, reason) => {
      await expect(run(status, body)).resolves.toEqual({
        accepted: false,
        lines: shown(verdict, reason),
      });
    },
  );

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
        readBalance: async () => 0n,
        checkToken,
      }),
    ).rejects.toThrow('not the reviewed one');
    expect(sign).not.toHaveBeenCalled();
  });

  it('calls verify only and prints a verdict, a reason code and public values', async () => {
    paths.length = 0;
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
        const refusal = status === 200 && typeof body !== 'string';
        expect(lines).toEqual(shown(refusal ? 'NOT_ACCEPTED' : 'UNCERTAIN', `HTTP_${status}`));
        for (const secret of [R.slice(0, 8), S.slice(0, 8), 'sk-test'])
          expect(lines.join('\n')).not.toContain(secret);
      }
  });

  it('does not accept a success claim on an error status', async () => {
    await expect(run(500, { isValid: true })).resolves.toMatchObject({ accepted: false });
  });

  it('stops without the approval flag, before it reads any setting', () => {
    const run = spawnSync(
      process.execPath,
      [
        '--import',
        createRequire(import.meta.url).resolve('tsx'),
        path.resolve(import.meta.dirname, '../facilitatorProbe.ts'),
        '--pay-to',
        PAYEE,
      ],
      // A settings file that does not exist: reading it would give another error.
      { encoding: 'utf8', env: { ...process.env, AEN_AGENT_SETTINGS: '/nonexistent/.env' } },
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
