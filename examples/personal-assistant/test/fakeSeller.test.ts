// SPDX-License-Identifier: Apache-2.0
// The assistant's purchase against a fake seller over loopback, with the SDK's real buyer and receiver:
// a confirmation that is lost, and a seller that will not let a negotiation end.
import {
  buildSellerCard,
  COMMERCE_NEGOTIATION_SKILL_ID,
  createBuyer,
  createEgress,
  createSeller,
  fileKeyStore,
  openNonceStore,
  serveAgent,
  usd,
  type Egress,
  type RegistryClient,
  type SellerHandlers,
} from '@aen/agent-sdk';
import { randomUUID, randomUUIDv7 } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { purchase } from '../buy.js';
import { memoryMessageStore } from '../messages.js';
import { createShop } from '../shop.js';

const item = {
  productId: 'laptop-new',
  tag: 'laptops-new',
  quantity: 1 as const,
  targetCents: 110000,
  maxCents: 130000,
};
const network = { profile: 'test', localDevelopmentEnabled: true } as const;
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
}

/** A served seller with these handlers, and a buyer that reaches it through `lose`. */
async function setup(
  handlers: (sellerAgentId: string) => SellerHandlers,
  lose: (body: string) => boolean = () => false,
) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aen-fake-seller-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const [buyerId, keyId, sellerId] = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()];
  const signer = await fileKeyStore(path.join(dir, 'keys')).createIfAbsent();
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const card = buildSellerCard(
    { agentName: 'fake', agentDescription: 'd', agentVersion: '1', agentOrigin: origin },
    { id: COMMERCE_NEGOTIATION_SKILL_ID, name: 'n', description: 'd', tags: [item.tag] },
  );
  const registry = {
    getSigningKey: async (agentId: string) => ({
      ok: true,
      value: {
        agentId,
        keyId,
        algorithm: 'ecdsa-p256-sha256',
        status: 'ACTIVE',
        publicKey: signer.publicKey,
      },
    }),
    getActiveProfile: async (agentId: string) => ({
      ok: true,
      value: { agentId, origin, card, ownershipTruthLabel: 'SIMULATED' },
    }),
  } as unknown as RegistryClient;
  const server = await serveAgent({
    port,
    host: '127.0.0.1',
    card,
    seller: createSeller({
      agentId: sellerId,
      agentOrigin: origin,
      registry,
      nonces: openNonceStore(path.join(dir, 'nonces.sqlite')),
      handlers: handlers(sellerId),
      messages: memoryMessageStore(),
    }),
  });
  cleanup.push(() => server.close());
  const real = createEgress(network);
  const egress: Egress = {
    async request(options) {
      const response = await real.request(options);
      // The seller has done its work; only the answer goes missing.
      if (options.body !== undefined && lose(String(options.body))) throw new Error('lost');
      return response;
    },
  };
  const buyer = createBuyer({ agentId: buyerId, keyId, signer, registry, egress, ...network });
  const lines: string[] = [];
  const run = () =>
    purchase({
      buyer,
      sellerAgentId: sellerId,
      item,
      cancel: false,
      say: (line) => lines.push(line),
      pause: () => new Promise((r) => setTimeout(r, 1100)),
    });
  return { run, lines, sellerId };
}

describe('an order whose confirmation is lost', () => {
  it('is reported as possibly existing, with what identifies it', async () => {
    const sold: string[] = [];
    const { run, lines, sellerId } = await setup(
      (sellerAgentId) =>
        createShop({
          sellerAgentId,
          say: (line) => sold.push(line),
          forSale: [
            {
              productId: item.productId,
              name: 'New laptop',
              unit: 'item',
              tag: item.tag,
              listCents: 120000,
              floorCents: 100000,
              stock: 5,
            },
          ],
        }),
      (body) => body.includes('PLACE_ORDER'),
    );

    await expect(run()).rejects.toThrow('SELLER_UNREACHABLE');

    // The seller really has the order, once, however often the message was sent.
    expect(sold.filter((line) => line.includes('order PLACED'))).toHaveLength(1);
    const output = lines.join('\n');
    expect(output).toContain('ORDER OUTCOME UNKNOWN');
    expect(output).toContain('may already exist');
    expect(output).toContain(item.productId);
    expect(output).toContain(sellerId);
    expect(output).toMatch(/negotiation [0-9a-f-]{36}/);
    expect(output).toContain('Do not run this purchase again');
  }, 20_000);
});

describe('a seller that answers a decline with another offer', () => {
  it('gets one decline, then the purchase ends with nothing bought', async () => {
    const received: string[] = [];
    const taskId = randomUUID();
    const contextId = randomUUID();
    const { run, lines } = await setup(() => ({
      negotiate(_, { payload }) {
        received.push(payload.type);
        const round = payload.type === 'QUOTE_REQUEST' ? 0 : 1;
        // Stop a looping buyer, so that a regression fails this test instead of hanging it.
        if (received.length > 6) throw new Error('the buyer did not stop');
        return {
          taskId,
          contextId,
          payload: {
            contract: 'aen.negotiation',
            version: '1.0',
            negotiationId: payload.negotiationId,
            truthLabel: 'LIVE',
            type: 'OFFER',
            offerId: randomUUID(),
            round,
            isFinal: round === 1,
            productId: item.productId,
            productName: 'New laptop',
            unit: 'item',
            quantity: 1,
            unitPrice: usd(200000),
            totalPrice: usd(200000),
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
          },
        };
      },
      getTask: () => undefined,
      cancel: () => {
        throw new Error('not used');
      },
      order: () => {
        throw new Error('no order may be placed');
      },
    }));

    await run();

    expect(received).toEqual(['QUOTE_REQUEST', 'COUNTER_OFFER', 'DECLINE']);
    const output = lines.join('\n');
    expect(output).toContain('over your maximum 1300.00 USD; nothing was bought');
    expect(output).toContain('did not end the negotiation');
  }, 30_000);
});
