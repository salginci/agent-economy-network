// SPDX-License-Identifier: Apache-2.0
// A consumer of the SDK with no access to this repository (D-066, IND-03). It runs a signed exchange
// between a seller and a buyer over loopback, against a stand-in Registry that answers the three public
// HTTP reads the SDK makes.
import {
  buildSellerCard,
  createBuyer,
  createEgress,
  createSeller,
  fileKeyStore,
  openNonceStore,
  OFFER_VALIDITY_MS,
  OUTCOME_NOTICE,
  RegistryClient,
  selectSeller,
  serveAgent,
  usd,
  type SellerHandlers,
  type SellerPayload,
} from '@aen/agent-sdk';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const network = { profile: 'local', localDevelopmentEnabled: true } as const;
const ids = {
  buyer: '01900000-0000-7000-8000-00000000000a',
  seller: '01900000-0000-7000-8000-00000000000b',
};
const signers = {
  buyer: await fileKeyStore('buyer-keys').createIfAbsent(),
  seller: await fileKeyStore('seller-keys').createIfAbsent(),
};
const keyId = '01900000-0000-7000-8000-00000000000c';

const free = createServer();
await new Promise<void>((r) => free.listen(0, '127.0.0.1', r));
const port = (free.address() as AddressInfo).port;
free.close();
const origin = `http://localhost:${port}`;
const card = buildSellerCard(
  { agentName: 'Seller', agentDescription: 'Consumer seller', agentVersion: '1', agentOrigin: origin },
  { name: 'Prices', description: 'Negotiates prices.', tags: ['negotiation'] },
);

const registryServer = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://registry');
  const profile = {
    agentId: ids.seller,
    origin,
    agentCardUrl: `${origin}/.well-known/agent-card.json`,
    lastVerifiedAt: new Date().toISOString(),
    ownershipTruthLabel: 'SIMULATED',
    card,
  };
  const key = /^\/v1\/agents\/([^/]+)\/signing-key$/.exec(url.pathname)?.[1];
  const role = key === ids.buyer ? 'buyer' : key === ids.seller ? 'seller' : undefined;
  const body =
    role !== undefined
      ? {
          agentId: ids[role],
          keyId,
          algorithm: 'ecdsa-p256-sha256',
          status: 'ACTIVE',
          publicKey: signers[role].publicKey,
        }
      : url.pathname === '/v1/agents'
        ? { data: [profile] }
        : url.pathname === `/v1/agents/${ids.seller}`
          ? profile
          : undefined;
  response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body ?? {}));
});
await new Promise<void>((r) => registryServer.listen(0, '127.0.0.1', r));
const egress = createEgress(network);
const registry = new RegistryClient({
  baseUrl: `http://localhost:${(registryServer.address() as AddressInfo).port}`,
  egress,
});

const taskId = randomUUID();
const contextId = randomUUID();
const envelope = (negotiationId: string) =>
  ({ contract: 'aen.negotiation', version: '1.0', negotiationId, truthLabel: 'LIVE' }) as const;
const handlers: SellerHandlers = {
  negotiate(_context, { payload }) {
    const reply = (p: SellerPayload) => ({ taskId, contextId, payload: p });
    if (payload.type === 'QUOTE_REQUEST')
      return reply({
        ...envelope(payload.negotiationId),
        type: 'OFFER',
        offerId: randomUUID(),
        round: 0,
        isFinal: false,
        productId: payload.productId,
        productName: 'Thing',
        unit: 'each',
        quantity: payload.quantity,
        unitPrice: usd(100),
        totalPrice: usd(100 * payload.quantity),
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + OFFER_VALIDITY_MS).toISOString(),
      });
    return reply({
      ...envelope(payload.negotiationId),
      type: 'OUTCOME',
      outcome: 'REJECTED',
      reason: 'BUYER_DECLINED',
      decidedAt: new Date().toISOString(),
      notice: OUTCOME_NOTICE,
    });
  },
  getTask: () => undefined,
  cancel: () => {
    throw new Error('not used');
  },
  order: () => {
    throw new Error('not used');
  },
};
const answers = new Map<string, { digest: string; result: unknown }>();
const nonces = openNonceStore('nonces.sqlite');
const seller = createSeller({
  agentId: ids.seller,
  agentOrigin: origin,
  registry,
  nonces,
  handlers,
  messages: {
    get: (caller, id) => answers.get(`${caller} ${id}`),
    put: (caller, id, entry) => void answers.set(`${caller} ${id}`, entry),
  },
  receiverLimits: { maxCachedCallers: 5 },
});
const server = await serveAgent({ port, card, seller });

try {
  const deps = { ...network, egress, registry, agentId: ids.buyer, keyId, signer: signers.buyer };
  const selected = await selectSeller({ ...deps, selfAgentId: ids.buyer });
  assert.ok(selected.ok, 'selection failed');
  const buyer = createBuyer(deps);
  const quoted = await buyer.quote({
    sellerAgentId: selected.seller.agentId,
    productId: 'thing',
    quantity: 2,
  });
  assert.equal(quoted.offer?.totalPrice.amountCents, 200);
  const declined = await buyer.reject(quoted);
  assert.equal(declined.outcome?.outcome, 'REJECTED');
  console.log('consumer: signed quote and decline succeeded');
} finally {
  await server.close();
  seller.close();
  nonces.close();
  registryServer.close();
}
