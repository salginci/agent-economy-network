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
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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

/** The assistant program as separate processes, the way an owner runs it (contracts/cli.md). */
describe('the personal assistant', () => {
  const program = path.resolve(import.meta.dirname, '../../personal-assistant');
  const tsx = createRequire(import.meta.url).resolve('tsx');
  type Name = 'assistant' | 'shop' | 'ann' | 'bob';
  const names: readonly Name[] = ['assistant', 'shop', 'ann', 'bob'];
  const items: Record<Name, string> = {
    assistant: 'items.json',
    shop: 'items.shop.json',
    ann: 'items.purchaser.json',
    bob: 'items.purchaser.json',
  };
  const ports = new Map<Name, number>();
  const serving = new Map<Name, { child: ChildProcess; output: () => string }>();

  const file = (name: Name, ...rest: string[]) => path.join(dir, `p-${name}`, ...rest);
  const json = (name: Name, ...rest: string[]) =>
    JSON.parse(readFileSync(file(name, ...rest), 'utf8')) as Record<string, never>;
  const registration = (name: Name) =>
    json(name, 'data', 'registration.json') as unknown as {
      agentId: string;
      keyId: string;
      recordName: string;
      recordValue: string;
    };
  const identityBytes = (name: Name) =>
    createHash('sha256')
      .update(readFileSync(file(name, 'data', 'keys', 'signing-key.pem')))
      .update(readFileSync(file(name, 'data', 'registration.json')))
      .digest('hex');

  function start(name: Name, args: string[]) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AEN_')),
    );
    const child = spawn(
      process.execPath,
      ['--import', tsx, path.join(program, 'agent.ts'), ...args],
      { env: { ...env, AEN_AGENT_SETTINGS: file(name, '.env') } },
    );
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    return { child, output: () => out };
  }

  async function run(name: Name, ...args: string[]) {
    const p = start(name, args);
    const code = await new Promise<number | null>((r) => p.child.on('close', r));
    return { code, output: p.output() };
  }

  async function serve(name: Name): Promise<void> {
    const p = start(name, ['serve']);
    serving.set(name, p);
    for (let i = 0; !p.output().includes('serving at'); i++) {
      if (i > 400 || p.child.exitCode !== null) throw new Error(p.output());
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async function stop(name: Name): Promise<void> {
    const p = serving.get(name);
    serving.delete(name);
    if (p === undefined || p.child.exitCode !== null) return;
    const closed = new Promise((r) => p.child.on('close', r));
    p.child.kill('SIGTERM');
    await closed;
  }

  const served = (name: Name) => serving.get(name)?.output() ?? '';
  const ordersPlaced = (name: Name) => served(name).split('order PLACED').length - 1;

  /** Changes one limit in an agent's own copy of its items file. */
  function setLimit(name: Name, maxCents: number) {
    const value = JSON.parse(readFileSync(file(name, 'items.json'), 'utf8')) as {
      wanted: { targetCents: number; maxCents: number }[];
    };
    Object.assign(value.wanted[0] as object, { targetCents: maxCents - 100, maxCents });
    writeFileSync(file(name, 'items.json'), JSON.stringify(value));
  }

  beforeAll(async () => {
    for (const name of names) {
      ports.set(name, await freePort());
      mkdirSync(file(name), { recursive: true });
      writeFileSync(file(name, 'items.json'), readFileSync(path.join(program, items[name])));
      const credential = await registry.api.issuer.sign({
        subject: `p-${name}-owner`,
        expiresInSeconds: 3600,
      });
      writeFileSync(
        file(name, '.env'),
        [
          'AEN_ENVIRONMENT_PROFILE=test',
          'AEN_LOCAL_DEVELOPMENT_ENABLED=true',
          `AEN_REGISTRY_URL=${registryUrl}`,
          `AEN_AGENT_ORIGIN=http://localhost:${ports.get(name)}`,
          `AEN_HTTP_PORT=${ports.get(name)}`,
          `AEN_AGENT_NAME=Demo ${name}`,
          `AEN_AGENT_DESCRIPTION=Demo ${name} under test`,
          `AEN_OWNER_CREDENTIAL=${credential}`,
          'AEN_ASSISTANT_ITEMS=items.json',
        ].join('\n'),
      );
      chmodSync(file(name, '.env'), 0o600);
      expect(await run(name, 'register')).toMatchObject({ code: 0 });
      await serve(name);
      const { recordName, recordValue } = registration(name);
      registry.zone.clear();
      registry.zone.addTxt(recordName, recordValue);
      expect((await run(name, 'verify')).output).toContain('ACTIVE');
    }
  }, 180_000);

  afterAll(async () => {
    for (const name of [...serving.keys()]) await stop(name);
  });

  it('advertises exactly four capabilities', async () => {
    const card = (await (
      await fetch(`http://localhost:${ports.get('assistant')}/.well-known/agent-card.json`)
    ).json()) as { skills: { id: string }[] };
    expect(card.skills.map((s) => s.id).sort()).toEqual([
      'buy',
      'commerce-negotiation',
      'manage-orders',
      'sell',
    ]);
  });

  it('buys within its maximum while it is serving, and can cancel', async () => {
    const before = identityBytes('assistant');
    const result = await run('assistant', 'buy', '--product', 'laptop-new', '--cancel');
    expect(result.code, result.output).toBe(0);
    const { agentId, keyId } = registration('assistant');
    expect(result.output).toContain(`Agent ${agentId} key ${keyId}`);
    expect(served('assistant')).toContain(`Agent ${agentId} key ${keyId} serving`);
    expect(result.output).toContain(`seller ${registration('shop').agentId} selected`);
    const price = /order PLACED \S+: laptop-new at ([\d.]+) USD/.exec(result.output)?.[1];
    expect(Number(price)).toBeLessThanOrEqual(1300);
    for (const line of ['order status PLACED', 'cancel CANCELED', 'order status CANCELED'])
      expect(result.output).toContain(`SIMULATED as buyer: ${line}`);
    expect(identityBytes('assistant')).toBe(before);
  });

  it('runs two purchases and two sales at once on one data directory, selling one item once', async () => {
    const before = identityBytes('assistant');
    const [first, second, ann, bob] = await Promise.all([
      run('assistant', 'buy', '--product', 'laptop-new'),
      run('assistant', 'buy', '--product', 'laptop-new'),
      run('ann', 'buy', '--product', 'laptop-old'),
      run('bob', 'buy', '--product', 'laptop-old'),
    ]);
    for (const r of [first, second]) expect(r.output).toContain('order PLACED');
    for (const r of [ann, bob]) expect(r.code, r.output).toBe(0);
    const winners = [ann, bob].filter((r) => r.output.includes('order PLACED'));
    expect(winners).toHaveLength(1);
    const loser = [ann, bob].find((r) => r !== winners[0]);
    expect(loser?.output).toMatch(/INSUFFICIENT_STOCK|PRODUCT_NOT_AVAILABLE/);
    expect(ordersPlaced('assistant')).toBe(1);
    const price = /order PLACED \S+: laptop-old at ([\d.]+) USD/.exec(served('assistant'))?.[1];
    expect(Number(price)).toBeGreaterThanOrEqual(350);
    expect(served('assistant')).toContain('SIMULATED as seller: order PLACED');
    expect(identityBytes('assistant')).toBe(before);
    expect((await run('assistant', 'register')).output).toContain('Already registered');
  });

  it('keeps its identity and registration over a restart', async () => {
    const before = identityBytes('assistant');
    const { agentId, keyId } = registration('assistant');
    await stop('assistant');
    await serve('assistant');
    expect(served('assistant')).toContain(`Agent ${agentId} key ${keyId} serving`);
    expect(identityBytes('assistant')).toBe(before);
    expect((await run('assistant', 'status')).output).toContain('"canReceive": true');
    const found = await fetch(`${registryUrl}/v1/agents?skillId=sell&tag=laptops-used`);
    expect(JSON.stringify(await found.json()).split(agentId).length - 1).toBeGreaterThan(0);
    // Stock and orders are in memory, so the item is on sale again.
    const result = await run('ann', 'buy', '--product', 'laptop-old');
    expect(result.output).toContain('order PLACED');
  });

  it('buys nothing over the maximum and says why', async () => {
    const before = ordersPlaced('shop');
    setLimit('assistant', 100_000);
    const result = await run('assistant', 'buy', '--product', 'laptop-new');
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(
      /laptop-new: price [\d.]+ USD is over your maximum 1000\.00 USD; nothing was bought/,
    );
    expect(result.output).not.toContain('order PLACED');
    expect(ordersPlaced('shop')).toBe(before);
  });

  it('sells nothing below the minimum and says why', async () => {
    await stop('assistant');
    await serve('assistant');
    setLimit('bob', 30_000);
    const result = await run('bob', 'buy', '--product', 'laptop-old');
    expect(result.output).toContain('nothing was bought');
    expect(served('assistant')).toMatch(
      /is below your minimum 350\.00 USD for laptop-old; not agreed/,
    );
    expect(ordersPlaced('assistant')).toBe(0);
  });

  it('trades nothing without a readable limit', async () => {
    const shopOrders = ordersPlaced('shop');
    const unknown = await run('assistant', 'buy', '--product', 'gold');
    expect(unknown).toMatchObject({ code: 1 });
    expect(unknown.output).toContain('No limit is configured');
    rmSync(file('assistant', 'items.json'));
    const missing = await run('assistant', 'buy', '--product', 'laptop-new');
    expect(missing).toMatchObject({ code: 1 });
    expect(missing.output).toContain('nothing will be traded');
    expect(ordersPlaced('shop')).toBe(shopOrders);
  });
});
