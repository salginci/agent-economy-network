// SPDX-License-Identifier: Apache-2.0
// Shared setup for the payment tests (Feature 009): a real Registry, the assistant program as separate
// processes, and the SIMULATED chain on loopback. No public network, wallet or funds.
import { openPaymentStore, NETWORK, USDC_ADDRESS } from '@aen/payments';
import { startFakeChain, type FakeChain } from '@aen/payments/fake/chainServer';
import { startPostgres, type TestDatabase } from '@aen/registry/test-support/postgres';
import { createHarness, type Harness } from '@aen/registry/test-support/verificationHarness';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const program = path.resolve(import.meta.dirname, '../../personal-assistant');
const tsx = createRequire(import.meta.url).resolve('tsx');
export const PAY_TO = '0x000000000000000000000000000000000000dEaD';

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
}

export async function paymentWorld(buyers: readonly string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aen-payment-e2e-'));
  const db: TestDatabase = await startPostgres();
  const registryPort = await freePort();
  const registryUrl = `http://localhost:${registryPort}`;
  const unlimited = [{ limit: 1_000_000, windowSeconds: 10 }];
  const registry: Harness = await createHarness(db, {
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
  await registry.api.app.listen({ host: '127.0.0.1', port: registryPort });
  const worker = registry.createWorker();
  worker.run();
  const chain: FakeChain = await startFakeChain();
  /** Everything any agent process printed, for the leak scan. */
  const printed: string[] = [];
  const children = new Set<ChildProcess>();
  const file = (name: string, ...rest: string[]) => path.join(dir, name, ...rest);

  function start(name: string, args: string[]) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AEN_')),
    );
    const child = spawn(
      process.execPath,
      ['--import', tsx, path.join(program, 'agent.ts'), ...args],
      { env: { ...env, AEN_AGENT_SETTINGS: file(name, '.env') } },
    );
    children.add(child);
    let out = '';
    const collect = (c: Buffer) => {
      out += c;
      printed.push(String(c));
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const closed = new Promise<number | null>((r) =>
      child.on('close', (code) => {
        children.delete(child);
        r(code);
      }),
    );
    return { child, closed, output: () => out };
  }

  async function run(name: string, ...args: string[]) {
    const p = start(name, args);
    const code = await p.closed;
    return { code, output: p.output() };
  }

  async function add(name: string, items: string, settings: readonly string[]): Promise<string> {
    const port = await freePort();
    mkdirSync(file(name), { recursive: true });
    writeFileSync(file(name, 'items.json'), readFileSync(path.join(program, items)));
    const credential = await registry.api.issuer.sign({
      subject: `${name}-owner`,
      expiresInSeconds: 3600,
    });
    writeFileSync(
      file(name, '.env'),
      [
        'AEN_ENVIRONMENT_PROFILE=test',
        'AEN_LOCAL_DEVELOPMENT_ENABLED=true',
        `AEN_REGISTRY_URL=${registryUrl}`,
        `AEN_AGENT_ORIGIN=http://localhost:${port}`,
        `AEN_HTTP_PORT=${port}`,
        `AEN_AGENT_NAME=${name}`,
        `AEN_AGENT_DESCRIPTION=${name} under test`,
        `AEN_OWNER_CREDENTIAL=${credential}`,
        'AEN_ASSISTANT_ITEMS=items.json',
        ...settings,
      ].join('\n'),
    );
    chmodSync(file(name, '.env'), 0o600);
    const registered = await run(name, 'register');
    if (registered.code !== 0) throw new Error(registered.output);
    const server = start(name, ['serve']);
    for (let i = 0; !server.output().includes('serving at'); i++) {
      if (i > 400 || server.child.exitCode !== null) throw new Error(server.output());
      await new Promise((r) => setTimeout(r, 50));
    }
    const registration = JSON.parse(
      readFileSync(file(name, 'data', 'registration.json'), 'utf8'),
    ) as { agentId: string; recordName: string; recordValue: string };
    registry.zone.clear();
    registry.zone.addTxt(registration.recordName, registration.recordValue);
    const verified = await run(name, 'verify');
    if (!verified.output.includes('ACTIVE')) throw new Error(verified.output);
    return registration.agentId;
  }

  const paymentSettings = ['AEN_PAYMENT_MODE=simulated', `AEN_PAYMENT_RPC_URL=${chain.url}`];
  const sellerId = await add('shop', 'items.pay-shop.json', [
    ...paymentSettings,
    `AEN_PAYMENT_ADDRESS=${PAY_TO}`,
    `AEN_PAYMENT_FACILITATOR_URL=${chain.url}`,
  ]);

  const policy = (name: string, change: Record<string, unknown> = {}) =>
    writeFileSync(
      file(name, 'policy.json'),
      JSON.stringify({
        network: NETWORK,
        asset: USDC_ADDRESS,
        maxPerPaymentCents: 500,
        maxPer24hCents: 1000,
        payees: [{ agentId: sellerId, address: PAY_TO, label: 'shop' }],
        ...change,
      }),
    );
  for (const name of buyers) {
    await add(name, 'items.pay-buyer.json', [...paymentSettings, 'AEN_PAYMENT_POLICY=policy.json']);
    policy(name);
  }

  const store = (name: string) => openPaymentStore(file(name, 'data', 'payments-simulated.sqlite'));

  return {
    dir,
    file,
    chain,
    sellerId,
    printed,
    policy,
    store,
    start,
    run,
    buy: (name: string, ...args: string[]) =>
      run(name, 'buy', '--product', 'sticker-pack', ...args),
    async until(condition: () => boolean, what: string): Promise<void> {
      for (let i = 0; !condition(); i++) {
        if (i > 400) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    async close(): Promise<void> {
      for (const child of children) child.kill('SIGTERM');
      await chain.close();
      await worker.stop();
      await registry.close();
      await db.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export type PaymentWorld = Awaited<ReturnType<typeof paymentWorld>>;
