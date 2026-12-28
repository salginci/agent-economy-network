// SPDX-License-Identifier: Apache-2.0
import { randomUUID, randomUUIDv7 } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NETWORK, USDC_ADDRESS } from '../src/network.js';
import type { NewPayment } from '../src/store.js';

export const tempDir = () => mkdtempSync(path.join(tmpdir(), 'aen-pay-'));
export const address = (digit: string) => `0x${digit.repeat(40)}`;
export const PAYEE = address('1');
export const SELLER = randomUUIDv7();
export const BUYER = randomUUIDv7();

export function writePolicy(dir: string, overrides: Record<string, unknown> = {}): string {
  const file = path.join(dir, `policy-${randomUUID()}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      network: NETWORK,
      asset: USDC_ADDRESS,
      maxPerPaymentCents: 500,
      maxPer24hCents: 1000,
      payees: [{ agentId: SELLER, address: PAYEE, label: 'shop' }],
      ...overrides,
    }),
  );
  return file;
}

export function newPayment(overrides: Partial<NewPayment> = {}): NewPayment {
  return {
    role: 'buyer',
    orderId: randomUUID(),
    negotiationId: randomUUID(),
    contextId: randomUUID(),
    negotiationTaskId: randomUUID(),
    productId: 'apples',
    orderPlacedAt: new Date().toISOString(),
    fromBlock: '0',
    buyerAgentId: BUYER,
    sellerAgentId: SELLER,
    payTo: PAYEE,
    amountCents: 200,
    validBefore: Math.floor(Date.now() / 1000) + 900,
    truthLabel: 'SIMULATED',
    ...overrides,
  };
}
