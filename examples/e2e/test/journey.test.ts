// SPDX-License-Identifier: Apache-2.0
// The example agents as separate processes against a real Registry (EXT-01): every step a developer
// takes, and the failures. Only the Registry's test support is used besides the examples' own commands.
import { startPostgres, type TestDatabase } from '@aen/registry/test-support/postgres';
import { createHarness, type Harness } from '@aen/registry/test-support/verificationHarness';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const examples = path.resolve(import.meta.dirname, '../..');
const tsx = createRequire(import.meta.url).resolve('tsx');
type Role = 'seller' | 'buyer';

let db: TestDatabase;
let registry: Harness;
let registryUrl: string;
let worker: ReturnType<Harness['createWorker']>;
const dir = mkdtempSync(path.join(tmpdir(), 'aen-examples-'));
const servers = new Map<Role, { child: ChildProcess; output: () => string }>();
const ports = { seller: 0, buyer: 0 };

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
}

function start(role: Role, args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('AEN_')),
  );
  const child = spawn(
    process.execPath,
    ['--import', tsx, path.join(examples, `${role}-agent/agent.ts`), ...args],
    { env: { ...env, AEN_AGENT_SETTINGS: path.join(dir, role, '.env') } },
  );
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  return { child, output: () => out };
}

async function run(role: Role, ...args: string[]) {
  const p = start(role, args);
  const code = await new Promise<number | null>((r) => p.child.on('close', r));
  return { code, output: p.output() };
}

async function serve(role: Role): Promise<void> {
  const p = start(role, ['serve']);
  servers.set(role, p);
  for (let i = 0; !/serving at|served at/.test(p.output()); i++) {
    if (i > 400 || p.child.exitCode !== null) throw new Error(p.output());
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function stop(role: Role): Promise<void> {
  const p = servers.get(role);
  servers.delete(role);
  if (p === undefined || p.child.exitCode !== null) return;
  const closed = new Promise((r) => p.child.on('close', r));
  p.child.kill('SIGTERM');
  await closed;
}

const registration = (role: Role) =>
  JSON.parse(readFileSync(path.join(dir, role, 'data/registration.json'), 'utf8')) as {
    agentId: string;
    recordName: string;
    recordValue: string;
  };
const get = async (url: string) => {
  const response = await fetch(url);
  return { status: response.status, body: (await response.json()) as never };
};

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
  for (const role of ['seller', 'buyer'] as const) {
    ports[role] = await freePort();
    mkdirSync(path.join(dir, role));
    const file = path.join(dir, role, '.env');
    const credential = await registry.api.issuer.sign({
      subject: `${role}-owner`,
      expiresInSeconds: 3600,
    });
    writeFileSync(
      file,
      [
        'AEN_ENVIRONMENT_PROFILE=test',
        'AEN_LOCAL_DEVELOPMENT_ENABLED=true',
        `AEN_REGISTRY_URL=${registryUrl}`,
        `AEN_AGENT_ORIGIN=http://localhost:${ports[role]}`,
        `AEN_HTTP_PORT=${ports[role]}`,
        `AEN_AGENT_NAME=Example ${role}`,
        `AEN_AGENT_DESCRIPTION=Example ${role} under test`,
        `AEN_OWNER_CREDENTIAL=${credential}`,
      ].join('\n'),
    );
    chmodSync(file, 0o600);
  }
}, 180_000);

afterAll(async () => {
  for (const role of [...servers.keys()]) await stop(role);
  await worker?.stop();
  await registry?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('the example agents', () => {
  it('cannot act before registering', async () => {
    const result = await run('buyer', 'buy');
    expect(result).toMatchObject({ code: 1 });
    expect(result.output).toContain('Register this agent first');
  });

  it('register, with an owner-only key, only once', async () => {
    for (const role of ['seller', 'buyer'] as const) {
      expect(await run(role, 'register')).toMatchObject({ code: 0 });
      expect(statSync(path.join(dir, role, 'data/keys/signing-key.pem')).mode & 0o077).toBe(0);
      expect((await run(role, 'register')).output).toContain('Already registered');
    }
  });

  it('are not verified while nothing serves their card', async () => {
    const { recordName, recordValue } = registration('seller');
    registry.zone.addTxt(recordName, recordValue);
    const result = await run('seller', 'verify');
    expect(result).toMatchObject({ code: 1 });
    expect(result.output).toContain('Verification FAILED');
  });

  it('publish their cards and become ACTIVE', async () => {
    for (const role of ['seller', 'buyer'] as const) {
      await serve(role);
      const { recordName, recordValue } = registration(role);
      registry.zone.clear();
      registry.zone.addTxt(recordName, recordValue);
      const verified = await run(role, 'verify');
      expect(verified.output).toContain('ACTIVE');
    }
    const card = await get(`http://localhost:${ports.seller}/.well-known/agent-card.json`);
    expect(JSON.stringify(card.body)).toContain('AEN-Signature');
    expect(servers.get('seller')?.output()).toContain('kept in memory');
  });

  it('can be discovered', async () => {
    const found = await get(`${registryUrl}/v1/agents?skillId=grocery-price-negotiation&tag=oats`);
    expect(JSON.stringify(found.body)).toContain(registration('seller').agentId);
    expect((await run('seller', 'status')).output).toContain('"canReceive": true');
    expect((await run('buyer', 'status')).output).toContain('"canSend": true');
  });

  it('refuse an unsigned request', async () => {
    const response = await fetch(`http://localhost:${ports.seller}/a2a/jsonrpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'a2a-version': '1.0' },
      body: '{"jsonrpc":"2.0","id":"1","method":"GetTask","params":{"id":"x"}}',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ error: { code: -32008 } });
  });

  it('negotiate over signed A2A, order, query and cancel', async () => {
    const result = await run('buyer', 'buy');
    expect(result.code, result.output).toBe(0);
    for (const line of [
      'outcome AGREED',
      'order PLACED',
      'status PLACED',
      'cancel CANCELED',
      'status CANCELED',
    ])
      expect(result.output).toContain(line);
  });

  it('report a product that is not sold', async () => {
    const result = await run('buyer', 'buy', '--product', 'gold');
    expect(result.output).toContain('outcome REJECTED PRODUCT_NOT_AVAILABLE');
  });

  it('substitute nobody for a named seller that does not exist', async () => {
    const result = await run('buyer', 'buy', '--seller', '01900000-0000-7000-8000-000000000999');
    expect(result).toMatchObject({ code: 1 });
    expect(result.output).toContain('CHOSEN_SELLER_UNAVAILABLE');
  });

  it('fail clearly when the seller is not running', async () => {
    await stop('seller');
    const result = await run('buyer', 'buy');
    expect(result).toMatchObject({ code: 1 });
    expect(result.output).toContain('no seller:');
    await serve('seller');
  });

  it('deactivate only with confirmation, after which the seller cannot be reached', async () => {
    expect((await run('seller', 'deactivate')).output).toContain('Confirm with');
    expect(await run('seller', 'deactivate', '--yes')).toMatchObject({ code: 0 });
    expect((await run('seller', 'status')).output).toContain('"signingKey": "NONE"');
    const result = await run('buyer', 'buy', '--seller', registration('seller').agentId);
    expect(result.output).toContain('CHOSEN_SELLER_UNAVAILABLE');
  });

  it('stop a deactivated buyer from acting', async () => {
    expect(await run('buyer', 'deactivate', '--yes')).toMatchObject({ code: 0 });
    expect((await run('buyer', 'status')).output).toContain('"canSend": false');
    expect(await run('buyer', 'buy')).toMatchObject({ code: 1 });
  });

  it('are built on the SDK alone', () => {
    for (const role of ['seller', 'buyer']) {
      const root = path.join(examples, `${role}-agent`);
      for (const file of readdirSync(root).filter(
        (f) => f.endsWith('.ts') && !f.includes('config'),
      )) {
        const imports = [
          ...readFileSync(path.join(root, file), 'utf8').matchAll(/from '([^']+)'/g),
        ];
        for (const [, spec] of imports)
          expect(spec, `${role}/${file}`).toMatch(/^(@aen\/agent-sdk|node:|\.\/)/);
      }
    }
  });
});
