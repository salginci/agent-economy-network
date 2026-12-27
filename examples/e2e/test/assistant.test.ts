// SPDX-License-Identifier: Apache-2.0
// One Agent that both buys and sells (Feature 008), against a real Registry with signed requests.
import {
  buildBuyerCard,
  buildSellerCard,
  COMMERCE_NEGOTIATION_SKILL_ID,
  createBuyer,
  createSeller,
  agentStatus,
  fileKeyStore,
  openNonceStore,
  register,
  requestVerification,
  selectSeller,
  serveAgent,
  createEgress,
  RegistryClient,
  Secret,
  type Buyer,
  type SellerHandlers,
  type Session,
} from '@aen/agent-sdk';
import { startPostgres, type TestDatabase } from '@aen/registry/test-support/postgres';
import { createHarness, type Harness } from '@aen/registry/test-support/verificationHarness';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoryMessageStore } from '../../seller-agent/messages.js';

let db: TestDatabase;
let registry: Harness;
let registryUrl: string;
let worker: ReturnType<Harness['createWorker']>;
const dir = mkdtempSync(path.join(tmpdir(), 'aen-dual-role-'));
const servers: Awaited<ReturnType<typeof serveAgent>>[] = [];
const network = { profile: 'test', localDevelopmentEnabled: true } as const;
const egress = createEgress(network);

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
}

/** The example seller's handlers, with their own memory for each agent. */
async function shop(): Promise<{ handlers: SellerHandlers; setSellerId(id: string): void }> {
  vi.resetModules();
  return import('../../seller-agent/shop.js');
}

interface Running {
  readonly agentId: string;
  readonly keyId: string;
  readonly buyer: Buyer;
}

/** Registers, serves and verifies one agent. With handlers it sells; it can always buy. */
async function agent(name: string, seller?: Awaited<ReturnType<typeof shop>>): Promise<Running> {
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const signer = await fileKeyStore(path.join(dir, name, 'keys')).createIfAbsent();
  const ownerCredential = new Secret(
    await registry.api.issuer.sign({ subject: `${name}-owner`, expiresInSeconds: 3600 }),
  );
  const access = { registryUrl, egress, ownerCredential };
  const registration = await register(access, { origin, signer });
  const { agentId, keyId } = registration;
  const identity = {
    agentName: name,
    agentDescription: name,
    agentVersion: '1',
    agentOrigin: origin,
  };
  let card = buildBuyerCard(identity);
  if (seller !== undefined) {
    seller.setSellerId(agentId);
    card = buildSellerCard(identity, {
      id: COMMERCE_NEGOTIATION_SKILL_ID,
      name: 'Price negotiation',
      description: 'Negotiates USD prices.',
      tags: [name],
    });
    const extra = ['buy', 'sell', 'manage-orders'].map((id) => ({
      id,
      name: id,
      description: id,
      tags: [name],
    }));
    card = { ...card, skills: [...(card['skills'] as unknown[]), ...extra] };
  }
  const registryClient = new RegistryClient({ baseUrl: registryUrl, egress });
  servers.push(
    await serveAgent({
      port,
      host: '127.0.0.1',
      card,
      ...(seller === undefined
        ? {}
        : {
            seller: createSeller({
              agentId,
              agentOrigin: origin,
              registry: registryClient,
              nonces: openNonceStore(path.join(dir, name, 'nonces.sqlite')),
              handlers: seller.handlers,
              messages: memoryMessageStore(),
            }),
          }),
    }),
  );
  registry.zone.clear();
  registry.zone.addTxt(registration.recordName, registration.recordValue);
  expect(await requestVerification(access, agentId)).toEqual({ result: 'ACTIVE' });
  const buyer = createBuyer({
    agentId,
    keyId,
    signer,
    registry: registryClient,
    egress,
    ...network,
  });
  return { agentId, keyId, buyer };
}

async function purchase(from: Running, sellerAgentId: string) {
  let session: Session = await from.buyer.quote({
    sellerAgentId,
    productId: 'oat-milk',
    quantity: 1,
  });
  session = await from.buyer.accept(session);
  const placed = await from.buyer.placeOrder(session);
  return { session, placed };
}

beforeAll(async () => {
  db = await startPostgres();
  const port = await freePort();
  registryUrl = `http://localhost:${port}`;
  const unlimited = [{ limit: 1_000_000, windowSeconds: 10 }];
  registry = await createHarness(db, {
    appOptions: {
      signingKeys: 'required',
      registryOrigin: registryUrl,
      ratePolicies: {
        public_read_ip: unlimited,
        key_resolution_ip: unlimited,
        key_challenge_owner: unlimited,
      },
    },
  });
  await registry.api.app.listen({ host: '127.0.0.1', port });
  worker = registry.createWorker();
  worker.run();
}, 180_000);

afterAll(async () => {
  for (const server of servers) await server.close();
  await worker?.stop();
  await registry?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('one agent, both roles', () => {
  let assistant: Running;
  let other: Running;

  beforeAll(async () => {
    assistant = await agent('assistant', await shop());
    other = await agent('other', await shop());
  });

  it('is one registration, found by each of its capabilities', async () => {
    for (const skill of ['buy', 'sell', 'manage-orders', COMMERCE_NEGOTIATION_SKILL_ID]) {
      const found = await fetch(`${registryUrl}/v1/agents?skillId=${skill}&tag=assistant`);
      const body = JSON.stringify(await found.json());
      expect(body, skill).toContain(assistant.agentId);
      expect(body, skill).not.toContain(other.agentId);
    }
    const status = await agentStatus({ registryUrl, egress, ...network }, assistant.agentId);
    expect(status).toMatchObject({ canSend: true, canReceive: true, keyId: assistant.keyId });
  });

  it('buys and sells with the same identity, at the same time too', async () => {
    const [bought, sold] = await Promise.all([
      purchase(assistant, other.agentId),
      purchase(other, assistant.agentId),
    ]);
    expect(bought.placed.order).toMatchObject({
      buyerAgentId: assistant.agentId,
      sellerAgentId: other.agentId,
    });
    expect(sold.placed.order).toMatchObject({
      buyerAgentId: other.agentId,
      sellerAgentId: assistant.agentId,
    });
    const id = bought.placed.order?.orderId as string;
    expect((await assistant.buyer.cancelOrder(bought.session, id)).result).toBe('CANCELED');
  });

  it('never selects itself', async () => {
    const deps = {
      registry: new RegistryClient({ baseUrl: registryUrl, egress }),
      egress,
      selfAgentId: assistant.agentId,
      ...network,
    };
    const skillId = COMMERCE_NEGOTIATION_SKILL_ID;
    const searched = await selectSeller(deps, { skillId });
    expect(searched.ok && searched.seller.agentId).toBe(other.agentId);
    expect(searched.rejected).toContainEqual({
      agentId: assistant.agentId,
      reason: 'SELF_NEGOTIATION_REFUSED',
    });
    const chosen = await selectSeller(deps, { skillId, agentId: assistant.agentId });
    expect(chosen.ok).toBe(false);
  });
});
