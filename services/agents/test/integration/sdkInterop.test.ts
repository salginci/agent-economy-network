// SPDX-License-Identifier: Apache-2.0
// The SDK against the existing Market Agent and a real Registry (Feature 006 SDK-05, SEL, LC): the same
// wire contract, then status and deactivation through the existing owner routes.
import { buildSellerCard } from '@aen/agent-sdk/card';
import { createBuyer, type BuyerError } from '@aen/agent-sdk/buyer';
import { agentStatus, deactivate } from '@aen/agent-sdk/identity';
import { signerFromKey } from '@aen/agent-sdk/keyStore';
import { selectSeller } from '@aen/agent-sdk/selection';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { exportEvents } from '../../src/shared/events.js';
import { Secret } from '../../src/shared/config.js';
import { createEgress } from '../../src/shared/egress.js';
import { RegistryClient } from '../../src/shared/registryClient.js';
import { putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
  await putProduct(h, 'sdk-item', { listPriceCents: 1000, floorPriceCents: 800, stockQuantity: 5 });
});
afterAll(async () => {
  await h?.close();
});

const network = { profile: 'test', localDevelopmentEnabled: true } as const;

function sdk() {
  const egress = createEgress(network);
  const registry = new RegistryClient({ baseUrl: h.registryUrl, egress });
  const { keyId, privateKey } = h.keys.get(h.personal.agentId) as NonNullable<
    ReturnType<Harness['keys']['get']>
  >;
  const signer = signerFromKey(privateKey);
  const deps = { ...network, egress, registry, agentId: h.personal.agentId, keyId, signer };
  return { egress, registry, deps, buyer: createBuyer(deps) };
}

const access = async (egress: ReturnType<typeof createEgress>, owner: string) => ({
  registryUrl: h.registryUrl,
  egress,
  ownerCredential: new Secret(await h.ownerCredential(owner)),
});

describe('SDK buyer and the Market Agent', () => {
  it('selects it, negotiates with a counteroffer, orders, queries and cancels', async () => {
    const { buyer, deps } = sdk();
    const selected = await selectSeller({ ...deps, selfAgentId: deps.agentId });
    expect(selected.ok && selected.seller.agentId).toBe(h.market.agentId);

    let session = await buyer.quote({
      sellerAgentId: h.market.agentId,
      productId: 'sdk-item',
      quantity: 2,
    });
    expect(session.offer?.unitPrice.amountCents).toBe(1000);
    session = await buyer.counter(session, 900);
    if (session.outcome === undefined) session = await buyer.accept(session);
    expect(session.outcome?.outcome).toBe('AGREED');
    expect((await buyer.getTask(session)).outcome?.outcome).toBe('AGREED');

    const placed = await buyer.placeOrder(session);
    expect(placed.result).toBe('PLACED');
    expect((await buyer.placeOrder(session)).result).toBe('ALREADY_ORDERED');
    expect((await buyer.orderStatus(session)).order?.status).toBe('PLACED');
    const canceled = await buyer.cancelOrder(session, placed.order?.orderId as string);
    expect(canceled.result).toBe('CANCELED');
    expect((await buyer.orderStatus(session)).order?.status).toBe('CANCELED');
  });

  it('declines one negotiation and cancels another', async () => {
    const { buyer } = sdk();
    const quote = { sellerAgentId: h.market.agentId, productId: 'sdk-item', quantity: 1 };
    const declined = await buyer.reject(await buyer.quote(quote));
    expect(declined.outcome).toMatchObject({ outcome: 'REJECTED', reason: 'BUYER_DECLINED' });
    const canceled = await buyer.cancel(await buyer.quote(quote));
    expect(canceled.outcome?.outcome).toBe('CANCELED');
    expect(() => buyer.placeOrder(canceled)).toThrow('INVALID_STATE');
  });

  it('refuses to send to an agent that is not available', async () => {
    const { buyer } = sdk();
    await expect(
      buyer.quote({
        sellerAgentId: '0193f4e0-0000-7000-8000-000000000999',
        productId: 'sdk-item',
        quantity: 1,
      }),
    ).rejects.toMatchObject({ failure: 'SELLER_NOT_AVAILABLE' });
  });
});

describe('a seller that limits its caller (SEC-12)', () => {
  it('is reported as unavailable to both buyers, and the same message can be resent', async () => {
    const { deps, egress } = sdk();
    const post = egress.request.bind(egress);
    // Discovery and the card check reach the real services; the A2A POST is answered with 429.
    const answering429: typeof egress = {
      ...egress,
      request: async (input) =>
        input.method === 'POST'
          ? { statusCode: 429, headers: {}, body: Buffer.from('') }
          : post(input),
    };
    const failure = await createBuyer({ ...deps, egress: answering429 })
      .quote({ sellerAgentId: h.market.agentId, productId: 'sdk-item', quantity: 1 })
      .catch((e: unknown) => e as BuyerError);
    expect(failure).toMatchObject({ failure: 'SELLER_UNAVAILABLE', unconfirmed: false });
    expect((failure as BuyerError).resend).toBeDefined();
  });
});

describe('a signer from a key store (D-067)', () => {
  const quote = () => ({ sellerAgentId: h.market.agentId, productId: 'sdk-item', quantity: 1 });

  it('may keep its key elsewhere: only its public key and signatures are used', async () => {
    const { deps } = sdk();
    let calls = 0;
    const remote = {
      publicKey: deps.signer.publicKey,
      sign: async (data: string) => (calls++, deps.signer.sign(data)),
    };
    const session = await createBuyer({ ...deps, signer: remote }).quote(quote());
    expect(session.offer).toBeDefined();
    expect(calls).toBe(1);
  });

  it('a signer that fails sends nothing and leaks nothing', async () => {
    const { deps, egress } = sdk();
    const posted: string[] = [];
    const watching: typeof egress = {
      ...egress,
      request: async (input) => {
        if (input.method === 'POST') posted.push(input.url);
        return egress.request(input);
      },
    };
    const broken = {
      publicKey: deps.signer.publicKey,
      sign: async () => {
        throw new Error('provider said: token=abc123');
      },
    };
    const failure = await createBuyer({ ...deps, egress: watching, signer: broken })
      .quote(quote())
      .catch((e: unknown) => e as BuyerError);
    expect(failure).toMatchObject({ failure: 'SIGNING_FAILED', unconfirmed: false });
    expect((failure as BuyerError).message).not.toContain('abc123');
    expect(posted).toEqual([]);
  });
});

describe('the Personal Agent with an explicit seller', () => {
  const negotiate = (sellerAgentId: string) =>
    createPersonalNegotiator({
      config: h.personal.config,
      store: h.personal.runtime.store,
    }).requestQuote({ productId: 'sdk-item', quantity: 1, sellerAgentId });

  it('a named seller whose live card is down fails; nothing is sent to anyone else', async () => {
    let origin = '';
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          buildSellerCard(
            { agentName: 'Gone', agentDescription: 'd', agentVersion: '1', agentOrigin: origin },
            { name: 'n', description: 'd', tags: ['grocery'] },
          ),
        ),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
    const gone = await h.activate(origin, 'gone-owner');
    await new Promise((r) => server.close(r));

    const result = await negotiate(gone);
    expect(result).toMatchObject({ ok: false });
    const events = exportEvents(h.personal.runtime.store, {
      negotiationId: result.negotiationId,
    });
    expect(events.map((e) => e.eventType)).not.toContain('MESSAGE_SENT');
    for (const e of events) expect(JSON.stringify(e.summary)).not.toContain(h.market.agentId);
  });

  it('uses the named seller, and substitutes nobody for an unavailable one', async () => {
    expect((await negotiate(h.market.agentId)).ok).toBe(true);
    const unavailable = await negotiate('0193f4e0-0000-7000-8000-000000000999');
    expect(unavailable).toMatchObject({ ok: false, reason: 'CHOSEN_SELLER_UNAVAILABLE' });
    const events = exportEvents(h.personal.runtime.store, {
      negotiationId: unavailable.negotiationId,
    });
    expect(events.map((e) => e.eventType)).toEqual([
      'COUNTERPART_REJECTED',
      'NO_COUNTERPART_FOUND',
    ]);
  });
});

describe('lifecycle', () => {
  it('reports a ready seller and a buyer that can send', async () => {
    const { egress } = sdk();
    const seller = await agentStatus(
      { ...network, ...(await access(egress, h.market.ownerSubject)) },
      h.market.agentId,
    );
    expect(seller).toMatchObject({
      registration: 'ACTIVE',
      discoverable: true,
      signingKey: 'ACTIVE',
      card: 'SELLER_READY',
      canSend: true,
      canReceive: true,
    });
    const buyer = await agentStatus(
      { ...network, ...(await access(egress, h.personal.ownerSubject)) },
      h.personal.agentId,
    );
    expect(buyer).toMatchObject({ card: 'REACHABLE', canSend: true, canReceive: false });
  });

  it('only the owner can deactivate, and deactivation ends the key and all communication', async () => {
    const { egress, buyer } = sdk();
    await expect(
      deactivate(await access(egress, 'somebody-else'), h.personal.agentId),
    ).rejects.toThrow('HTTP 404');
    const owner = await access(egress, h.personal.ownerSubject);
    await deactivate(owner, h.personal.agentId);
    expect(await agentStatus({ ...network, ...owner }, h.personal.agentId)).toMatchObject({
      registration: 'DEACTIVATED',
      discoverable: false,
      signingKey: 'NONE',
      canSend: false,
      canReceive: false,
    });
    await expect(
      buyer.quote({ sellerAgentId: h.market.agentId, productId: 'sdk-item', quantity: 1 }),
    ).rejects.toMatchObject({ failure: 'OWN_KEY_NOT_ACTIVE' });
  });
});
