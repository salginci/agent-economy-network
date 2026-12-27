// SPDX-License-Identifier: Apache-2.0
// Local buyer-to-seller demonstration with direct signed A2A requests (D-064).
//   npm run demo:local -- --product <id> --name <text> --unit <text> --list-price <usd>
//     --floor-price <usd> --stock <n> --target <usd> --max <usd> --quantity <n>
// Needs Docker, for a throwaway PostgreSQL. Nothing is preset: the seller's product and the buyer's
// limits are the owners' own entries (C-011). Choose a target at or above the floor price so that the
// negotiation can end in an agreement, and a stock of at least the quantity.
// Real processes over loopback HTTP: Registry API, Registry worker, Market Agent, Personal Agent and
// every command. SIMULATED for the demonstration only: owner sign-in (a test OIDC issuer started by
// this script) and DNS ownership proof (the worker's Simulated DNS zone). Nothing is paid or delivered.
// Everything, including keys and data, is created in a temporary directory and removed at the end.
import { generateKeyPairSync, randomBytes, randomUUIDv7 } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createTestIssuer } from '@aen/registry/test-support/auth';
import { startPostgres, type TestDatabase } from '@aen/registry/test-support/postgres';
import { NEGOTIATION_EXTENSION_URI } from '../src/shared/negotiation/contract.js';
import { loadKeyFile } from '../src/shared/signatures/keyFile.js';
import { signRequest } from '../src/shared/signatures/httpSignature.js';
import {
  cleanEnv,
  freePort,
  runToCompletion,
  startProcess,
  waitForOutput,
  type RunningProcess,
} from '../test/support/processes.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-demo-'));
const children: RunningProcess[] = [];
let db: TestDatabase | undefined;
let jwks: http.Server | undefined;

const say = (text: string) => process.stdout.write(`${text}\n`);
const step = (text: string) => say(`\n=== ${text}`);

function fail(what: string, output = ''): never {
  throw new Error(`${what}\n${output}`);
}

function writeConfig(name: string, entries: Record<string, string>): string {
  const file = path.join(dir, name);
  const text = Object.entries(entries).map(([k, v]) => `${k}=${v}`);
  writeFileSync(file, `${text.join('\n')}\n`, { mode: 0o600 });
  return file;
}

async function command(script: string, args: string[], expectedCode = 0): Promise<string> {
  const r = await runToCompletion(`src/cli/${script}.ts`, args);
  const shown = r.output.trim();
  if (shown !== '') say(shown.replace(/^/gm, '    '));
  if (r.code !== expectedCode) fail(`${script} exited ${String(r.code)}`, r.output);
  return r.output;
}

function start(script: string, args: string[], env: Record<string, string> = {}): RunningProcess {
  const p = startProcess(script, args, cleanEnv(env));
  children.push(p);
  return p;
}

function seedDns(socketPath: string, name: string, value: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath, () => {
      socket.write(`${JSON.stringify({ op: 'add', name, value })}\n`);
    });
    socket.once('data', (d) => {
      socket.end();
      if (d.toString().includes('"ok":true')) resolve();
      else reject(new Error('the Simulated DNS record was refused'));
    });
    socket.once('error', reject);
  });
}

/**
 * The Registry limits public reads to 20 per 10 s and 60 per 60 s from one address (D-022). The demo
 * keeps that default and waits between its stages instead.
 */
async function pace(): Promise<void> {
  say('    (waiting 11 s: Registry public read limit)');
  await new Promise((r) => setTimeout(r, 11_000));
}

const OPTIONS = [
  'product',
  'name',
  'unit',
  'list-price',
  'floor-price',
  'stock',
  'target',
  'max',
  'quantity',
] as const;

function ownerEntries(): Record<(typeof OPTIONS)[number], string> {
  const { values } = parseArgs({
    options: Object.fromEntries(OPTIONS.map((o) => [o, { type: 'string' as const }])),
  });
  const missing = OPTIONS.filter((o) => typeof values[o] !== 'string');
  if (missing.length > 0) fail(`missing: ${missing.map((o) => `--${o}`).join(' ')}`);
  return values as Record<(typeof OPTIONS)[number], string>;
}

async function main(): Promise<void> {
  const entry = ownerEntries();
  step('Registry: PostgreSQL, API and worker (keys required)');
  db = await startPostgres();
  const issuer = await createTestIssuer();
  jwks = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(issuer.jwks));
  });
  await new Promise<void>((r) => jwks?.listen(0, '127.0.0.1', r));
  const registryPort = await freePort();
  const registryUrl = `http://localhost:${registryPort}`;
  const socketDir = path.join(dir, 'dns');
  const registryEnv = {
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_DNS_SIMULATED_ENABLED: 'true',
    AEN_DNS_SIMULATED_SOCKET_DIR: socketDir,
    AEN_HTTP_PORT: String(registryPort),
    DATABASE_URL: db.connectionUri,
    AEN_AUTH_ISSUER_ALLOWLIST: issuer.issuer,
    AEN_AUTH_AUDIENCE: issuer.audience,
    AEN_AUTH_JWKS_URL: `http://127.0.0.1:${(jwks.address() as AddressInfo).port}/jwks`,
    AEN_REPLAY_SECRET_ACTIVE_KEY_ID: 'demo',
    AEN_REPLAY_SECRET_KEYS: `demo:${randomBytes(32).toString('base64')}`,
    AEN_CURSOR_SIGNING_KEY: randomBytes(32).toString('base64'),
    AEN_AGENT_SIGNING_KEYS: 'required',
    AEN_REGISTRY_PUBLIC_URL: registryUrl,
  };
  start('../registry/src/main.ts', [], registryEnv);
  const worker = start('../registry/src/worker/main.ts', [], registryEnv);
  await waitForOutput(worker, 'Simulated DNS seeding socket ready', 60_000);
  const socketPath = /"socketPath":"([^"]+)"/.exec(worker.output())?.[1] ?? fail('no seed socket');
  for (let i = 0; ; i++) {
    const up = await fetch(`${registryUrl}/v1/agents`).then(
      (r) => r.status < 500,
      () => false,
    );
    if (up) break;
    if (i > 30) fail('the Registry did not start');
    await new Promise((r) => setTimeout(r, 1000));
  }
  say(`Registry at ${registryUrl}`);

  const bearer = async (subject: string) =>
    `Bearer ${await issuer.sign({ subject, expiresInSeconds: 3600 })}`;
  const owner = async (subject: string, method: string, route: string) => {
    const res = await fetch(`${registryUrl}${route}`, {
      method,
      headers: { authorization: await bearer(subject) },
    });
    if (res.status >= 300) fail(`${method} ${route}: HTTP ${res.status}`, await res.text());
  };

  step('Register both agents with their own signing keys (proof of possession)');
  const agents: Record<string, { id: string; keyId: string; keyPath: string; origin: string }> = {};
  const configs: Record<string, string> = {};
  const shared = {
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_REGISTRY_URL: registryUrl,
  };
  for (const kind of ['market', 'personal'] as const) {
    const port = await freePort();
    const origin = `http://localhost:${port}`;
    const keyPath = path.join(dir, `${kind}-signing-key.pem`);
    const output = await command('register', [
      '--config',
      writeConfig(`register-${kind}.env`, {
        ...shared,
        AEN_AGENT_ORIGIN: origin,
        AEN_AGENT_SIGNING_KEY_PATH: keyPath,
        AEN_OWNER_CREDENTIAL: await bearer(`${kind}-owner`),
      }),
    ]);
    const id = /AEN_AGENT_ID=(\S+)/.exec(output)?.[1] ?? fail('no Agent ID');
    const keyId = /AEN_AGENT_SIGNING_KEY_ID=(\S+)/.exec(output)?.[1] ?? fail('no key ID');
    const record = /^(\S+) TXT "([^"]+)"/m.exec(output) ?? fail('no DNS record');
    agents[kind] = { id, keyId, keyPath, origin };
    configs[kind] = writeConfig(`${kind}.env`, {
      ...shared,
      AEN_HTTP_PORT: String(port),
      AEN_AGENT_ID: id,
      AEN_AGENT_ORIGIN: origin,
      AEN_AGENT_STORE_PATH: path.join(dir, `${kind}.sqlite`),
      AEN_AGENT_NAME: `Demo ${kind} agent`,
      AEN_AGENT_DESCRIPTION: 'Local demonstration agent',
      AEN_AGENT_VERSION: '0.1.0',
      ...(kind === 'personal'
        ? {
            AEN_OWNER_CREDENTIAL: await bearer('personal-owner'),
            AEN_AGENT_SIGNING_KEY_PATH: keyPath,
            AEN_AGENT_SIGNING_KEY_ID: keyId,
          }
        : {}),
    });
    const agent = start(`src/${kind}/main.ts`, ['--config', configs[kind] as string]);
    await waitForOutput(agent, `${kind} agent listening`);
    await seedDns(socketPath, record[1] as string, record[2] as string); // SIMULATED DNS
    await owner(`${kind}-owner`, 'POST', `/v1/agents/${id}/verification-attempts`);
    for (let i = 0; (await fetch(`${registryUrl}/v1/agents/${id}`)).status !== 200; i++) {
      if (i > 15) fail(`${kind} did not become ACTIVE`, worker.output());
      await new Promise((r) => setTimeout(r, 2000));
    }
    say(`${kind} agent ${id} is ACTIVE at ${origin}`);
  }
  const market = agents['market'] as (typeof agents)[string];
  const buyer = agents['personal'] as (typeof agents)[string];
  const marketOwner = writeConfig('catalog.env', {
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_MARKET_AGENT_URL: market.origin,
    AEN_OWNER_CREDENTIAL: await bearer('market-owner'),
  });
  const personal = ['--config', configs['personal'] as string];

  step('Seller adds a product (owner sign-in, not an agent signature)');
  await command('catalog', [
    ...['--config', marketOwner, 'put', entry.product, '--name', entry.name, '--unit', entry.unit],
    ...['--list-price', entry['list-price'], '--floor-price', entry['floor-price']],
    ...['--stock', entry.stock],
  ]);

  await pace();
  step('Buyer negotiates: discovery, live card check, signed requests');
  await command('limits', [
    ...personal,
    ...['set', entry.product, '--target', entry.target, '--max', entry.max],
  ]);
  const negotiated = await command('negotiate', [
    ...personal,
    ...['--product', entry.product, '--quantity', entry.quantity],
  ]);
  const nid =
    /negotiation ([0-9a-f-]{36})/.exec(negotiated)?.[1] ?? fail('no negotiation', negotiated);
  if (!/outcome AGREED/.test(negotiated)) fail('no agreement', negotiated);

  await pace();
  step('Order: place, query status, cancel, query again');
  await command('order', [...personal, 'place', nid]);
  await command('order', [...personal, 'status', nid]);
  await command('order', [...personal, 'cancel', nid]);
  await command('order', [...personal, 'status', nid]);

  step('Negative checks against the Market Agent (no business state may change)');
  const sellerOrders = async () =>
    (await runToCompletion('src/cli/orders.ts', ['--config', marketOwner, 'list'])).output;
  const before = await sellerOrders();
  const url = `${market.origin}/a2a/jsonrpc`;
  const sign = (body: string, privateKey = loadKeyFile(buyer.keyPath)) =>
    signRequest({
      method: 'POST',
      url,
      body,
      a2aExtensions: NEGOTIATION_EXTENSION_URI,
      agentId: buyer.id,
      targetAgentId: market.id,
      keyId: buyer.keyId,
      privateKey,
      now: Math.floor(Date.now() / 1000),
    });
  const check = async (
    label: string,
    headers: Record<string, string>,
    body: string,
    expected: string,
  ) => {
    const res = await fetch(url, { method: 'POST', headers, body });
    const json = (await res.json()) as { error?: { code?: number } | string };
    const got =
      typeof json.error === 'object'
        ? `HTTP ${res.status}, JSON-RPC ${String(json.error.code)}`
        : `HTTP ${res.status}`;
    say(`    ${label}: ${got}`);
    if (got !== expected) fail(`${label}: expected ${expected}`);
  };
  const probe = () =>
    JSON.stringify({
      jsonrpc: '2.0',
      id: randomUUIDv7(),
      method: 'GetTask',
      params: { id: randomUUIDv7() },
    });
  const body = probe();
  const captured = sign(body);
  await check('a valid signed request (unknown task)', captured, body, 'HTTP 200, JSON-RPC -32001');
  await check('the same request replayed', captured, body, 'HTTP 401');
  await check('a changed body', sign(body), `${body} `, 'HTTP 401');
  const otherKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  await check('signed with another key', sign(body, otherKey), body, 'HTTP 401');
  await check(
    'an old-style Bearer request',
    {
      'content-type': 'application/json',
      authorization: 'Bearer demo.old.token',
      'a2a-version': '1.0',
      'a2a-extensions': NEGOTIATION_EXTENSION_URI,
    },
    body,
    'HTTP 200, JSON-RPC -32008',
  );
  if ((await sellerOrders()) !== before) fail('the seller’s orders changed');
  say('    the seller’s orders are unchanged');

  await pace();
  step('The buyer is deactivated: it can no longer act');
  await owner('personal-owner', 'DELETE', `/v1/agents/${buyer.id}`);
  const refused = await command(
    'negotiate',
    [...personal, '--product', entry.product, '--quantity', entry.quantity],
    1,
  );
  if (!/SIGNING_KEY_NOT_ACTIVE/.test(refused)) fail('expected SIGNING_KEY_NOT_ACTIVE', refused);
  const late = probe();
  await check('a request signed with the revoked key', sign(late), late, 'HTTP 401');

  step('Demonstration complete');
}

try {
  await main();
} catch (error) {
  process.stderr.write(`\nDEMO FAILED: ${error instanceof Error ? error.message : 'unknown'}\n`);
  process.exitCode = 1;
} finally {
  await Promise.all(children.map((c) => c.stop()));
  jwks?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
}
