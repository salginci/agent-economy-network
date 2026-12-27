// SPDX-License-Identifier: Apache-2.0
// A persistent local AEN network for development (M1). See QUICKSTART.md.
//   npm run local:up                        PostgreSQL, Registry API and worker; runs until Ctrl+C
//   npm run local:register -- seller|buyer  create a key, register, write that agent's config
//   npm run local:verify -- seller|buyer    prove the origin and wait until the agent is ACTIVE
//   npm run local:reset                     delete the local database and configs (keys are kept)
//   npm run local:owner -- <name>           print a SIMULATED owner credential for your own agent
//   npm run local:dns -- <file.json>        publish an agent's record in the Simulated DNS
//   npm run local:status -- seller|buyer
//   npm run local:deactivate -- seller|buyer --yes
//
// DEVELOPMENT ONLY. Owner sign-in (mock principal) and DNS ownership proof (Simulated DNS) are
// SIMULATED. Everything listens on loopback. State is in .aen-local/ (git-ignored, owner-only).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { createEgress } from '@aen/agent-sdk/egress';
import { Secret } from '@aen/agent-sdk/errors';
import { agentStatus, deactivate } from '@aen/agent-sdk/identity';
import { seedSimulatedDns } from '@aen/registry/tools/seedSimulatedDns';
import { processIo, runCli } from '../src/cli/io.js';
import { registerWithKey } from '../src/cli/registerCommand.js';
import { CommandFailure, UsageError } from '../src/shared/process.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const STATE = path.join(ROOT, '.aen-local');
const REGISTRY_PORT = 8080;
const REGISTRY_URL = `http://localhost:${REGISTRY_PORT}`;
const DATABASE_URL = 'postgres://aen_dev:aen_dev_local_only@127.0.0.1:55432/aen_registry_dev';
const SOCKET_DIR = path.join(os.tmpdir(), `aen-local-${os.userInfo().uid}`);
const ROLES = {
  seller: { port: 8081, name: 'Local seller agent' },
  buyer: { port: 8082, name: 'Local buyer agent' },
} as const;
type Role = keyof typeof ROLES;

const say = (text: string) => processIo.stdout(text);
const state = (name: string) => path.join(STATE, name);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The mock principal's token: unsigned, accepted only by a local or test Registry. SIMULATED. */
const ownerToken = (role: string) =>
  `mock.${Buffer.from(JSON.stringify({ iss: 'https://local-dev.invalid', sub: `${role}-owner` })).toString('base64url')}`;

function writeSecretFile(name: string, entries: Record<string, string>): void {
  const text = Object.entries(entries).map(([k, v]) => `${k}=${v}`);
  writeFileSync(state(name), `${text.join('\n')}\n`, { mode: 0o600 });
}

const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: 'localhost', port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

/** The shell environment without any AEN setting, so that none can change what is started. */
const cleanShell = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('AEN_') && k !== 'DATABASE_URL'),
  );

function compose(...args: string[]): void {
  const file = path.join(ROOT, 'services/registry/docker-compose.local.yml');
  const r = spawnSync('docker', ['compose', '-p', 'aen-local', '-f', file, ...args], {
    stdio: ['ignore', 'ignore', 'pipe'],
    encoding: 'utf8',
  });
  if (r.error !== undefined)
    throw new CommandFailure('Docker was not found. Install Docker with Compose and start it');
  if (r.status !== 0)
    throw new CommandFailure(
      `docker compose failed. Is Docker running, and is port 55432 free?\n${r.stderr.trim()}`,
    );
}

async function up(): Promise<void> {
  if (await listening(REGISTRY_PORT))
    throw new CommandFailure(
      `Port ${REGISTRY_PORT} is already in use. Stop whatever uses it (another local:up?) and retry`,
    );
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  if (!existsSync(state('registry.env'))) {
    writeSecretFile('registry.env', {
      AEN_REPLAY_SECRET_ACTIVE_KEY_ID: 'local1',
      AEN_REPLAY_SECRET_KEYS: `local1:${randomBytes(32).toString('base64')}`,
      AEN_CURSOR_SIGNING_KEY: randomBytes(32).toString('base64'),
    });
  }
  const env = {
    ...cleanShell(),
    ...(parseEnv(readFileSync(state('registry.env'), 'utf8')) as Record<string, string>),
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_AUTH_MOCK_PRINCIPAL_ENABLED: 'true',
    AEN_DNS_SIMULATED_ENABLED: 'true',
    AEN_DNS_SIMULATED_SOCKET_DIR: SOCKET_DIR,
    AEN_AGENT_SIGNING_KEYS: 'required',
    AEN_REGISTRY_PUBLIC_URL: REGISTRY_URL,
    AEN_HTTP_HOST: 'localhost',
    AEN_HTTP_PORT: String(REGISTRY_PORT),
    DATABASE_URL,
  };

  say('Starting PostgreSQL (Docker; the first run downloads the image)…');
  compose('up', '-d', '--wait');
  say('Applying database migrations…');
  const migrate = spawnSync('npm', ['run', 'db:migrate', '-w', 'services/registry'], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
  });
  if (migrate.status !== 0)
    throw new CommandFailure(`Database migration failed:\n${migrate.stdout}${migrate.stderr}`);

  const children: ChildProcess[] = [];
  const start = (entry: string, log: string): ChildProcess => {
    const fd = openSync(state(log), 'w', 0o600);
    const child = spawn(process.execPath, ['--import', 'tsx', entry], {
      cwd: ROOT,
      env,
      stdio: ['ignore', fd, fd],
    });
    closeSync(fd);
    children.push(child);
    return child;
  };
  let stopping = false;
  const stop = () => {
    stopping = true;
    for (const child of children) child.kill('SIGTERM');
  };
  // `on`, not `once`: npm forwards the signal a second time, which must not cut the shutdown short.
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const api = start('services/registry/src/main.ts', 'registry-api.log');
  const worker = start('services/registry/src/worker/main.ts', 'registry-worker.log');
  const exited = Promise.race(
    [api, worker].map((c) => new Promise<void>((r) => c.once('exit', () => r()))),
  );
  const failed = () => api.exitCode !== null || worker.exitCode !== null;
  const ready = async () =>
    (await listening(REGISTRY_PORT)) &&
    readFileSync(state('registry-worker.log'), 'utf8').includes('seeding socket ready');
  for (let i = 0; !(await ready()); i++) {
    if (stopping) return;
    if (failed() || i > 60) {
      stop();
      throw new CommandFailure(
        'The Registry did not start. See .aen-local/registry-api.log and registry-worker.log',
      );
    }
    await sleep(500);
  }
  say(`
AEN local network is ready: Registry at ${REGISTRY_URL}

  DEVELOPMENT ONLY
  Owner sign-in: SIMULATED (mock principal). Any local caller can claim any owner.
  DNS proof:     SIMULATED. It does not show control of a domain.

Logs: .aen-local/registry-api.log, .aen-local/registry-worker.log
Leave this running and continue in another terminal. Ctrl+C stops it; data is kept.`);

  await exited;
  const unexpected = !stopping;
  stop();
  compose('stop');
  if (unexpected)
    throw new CommandFailure('A Registry process stopped. See the logs in .aen-local/');
  say('Stopped. Data is kept; `npm run local:up` starts it again.');
}

function roleArgument(args: readonly string[]): Role {
  const [role] = args;
  if (args.length !== 1 || (role !== 'seller' && role !== 'buyer'))
    throw new UsageError('give one role: seller or buyer');
  return role;
}

async function requireNetwork(): Promise<void> {
  if (!existsSync(state('registry.env')) || !(await listening(REGISTRY_PORT)))
    throw new CommandFailure('The local network is not running. Start it with: npm run local:up');
}

async function register(role: Role): Promise<void> {
  await requireNetwork();
  if (existsSync(state(`${role}.env`)))
    throw new CommandFailure(
      `The ${role} is already registered (.aen-local/${role}.env). To start over: npm run local:reset`,
    );
  const origin = `http://localhost:${ROLES[role].port}`;
  const shared = {
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
  };
  const keyPath = `keys/${role}-signing-key.pem`;
  writeSecretFile(`register-${role}.env`, {
    ...shared,
    AEN_REGISTRY_URL: REGISTRY_URL,
    AEN_AGENT_ORIGIN: origin,
    AEN_AGENT_SIGNING_KEY_PATH: keyPath,
    AEN_OWNER_CREDENTIAL: ownerToken(role),
  });
  const registered = await registerWithKey(['--config', state(`register-${role}.env`)], {
    ...processIo,
    shellEnv: {},
  });
  writeSecretFile(`${role}.env`, {
    ...shared,
    AEN_REGISTRY_URL: REGISTRY_URL,
    AEN_HTTP_HOST: 'localhost',
    AEN_HTTP_PORT: String(ROLES[role].port),
    AEN_AGENT_ID: registered.agentId,
    AEN_AGENT_ORIGIN: origin,
    AEN_AGENT_STORE_PATH: `./${role}.sqlite`,
    AEN_AGENT_NAME: ROLES[role].name,
    AEN_AGENT_DESCRIPTION: 'Local development agent',
    AEN_AGENT_VERSION: '0.1.0',
    ...(role === 'buyer'
      ? {
          AEN_OWNER_CREDENTIAL: ownerToken(role),
          AEN_AGENT_SIGNING_KEY_PATH: keyPath,
          AEN_AGENT_SIGNING_KEY_ID: registered.keyId,
        }
      : {}),
  });
  if (role === 'seller') {
    writeSecretFile('catalog.env', {
      ...shared,
      AEN_MARKET_AGENT_URL: origin,
      AEN_OWNER_CREDENTIAL: ownerToken(role),
    });
  }
  writeFileSync(state(`${role}.registration.json`), JSON.stringify(registered), { mode: 0o600 });
  say(`Registered the ${role}: Agent ID ${registered.agentId}, state PENDING
Private key: .aen-local/${keyPath} (owner-only, git-ignored; never share or commit it)
Next, in its own terminal: npm run agent:${role}
Then:                      npm run local:verify -- ${role}`);
}

async function verify(role: Role): Promise<void> {
  await requireNetwork();
  if (!existsSync(state(`${role}.registration.json`)))
    throw new CommandFailure(`Register first: npm run local:register -- ${role}`);
  const { agentId, recordName, recordValue } = JSON.parse(
    readFileSync(state(`${role}.registration.json`), 'utf8'),
  ) as { agentId: string; recordName: string; recordValue: string };
  if (!(await listening(ROLES[role].port)))
    throw new CommandFailure(
      `The ${role} agent is not running. Start it in its own terminal: npm run agent:${role}`,
    );
  const seeded = await seedSimulatedDns(path.join(SOCKET_DIR, 'simulated-dns.sock'), {
    op: 'add',
    name: recordName,
    value: recordValue,
  });
  if (!seeded.ok) throw new CommandFailure('The Simulated DNS record was refused');
  say(`SIMULATED DNS: published ${recordName}`);

  const url = `${REGISTRY_URL}/v1/agents/${agentId}/verification-attempts`;
  const headers = { authorization: `Bearer ${ownerToken(role)}` };
  const requested = await fetch(url, { method: 'POST', headers });
  const body = (await requested.json()) as { attemptId?: string; code?: string };
  if (body.code === 'AGENT_NOT_PENDING') return say(`The ${role} is already ACTIVE`);
  if (!requested.ok || body.attemptId === undefined)
    throw new CommandFailure(
      `Verification request refused: HTTP ${requested.status} ${body.code ?? ''}`,
    );
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    const attempt = (await (await fetch(`${url}/${body.attemptId}`, { headers })).json()) as {
      status: string;
      resultCode: string | null;
    };
    if (attempt.status === 'SUCCEEDED') {
      return say(`The ${role} is ACTIVE (ownership proof: SIMULATED). Agent ID ${agentId}`);
    }
    if (attempt.status === 'FAILED')
      throw new CommandFailure(
        `Verification failed: ${attempt.resultCode ?? 'unknown'}. See QUICKSTART.md, Troubleshooting`,
      );
  }
  throw new CommandFailure('Verification timed out. See .aen-local/registry-worker.log');
}

async function reset(): Promise<void> {
  for (const [what, port] of [
    ['the local network (Ctrl+C in its terminal)', REGISTRY_PORT],
    ['the seller agent', ROLES.seller.port],
    ['the buyer agent', ROLES.buyer.port],
  ] as const) {
    if (await listening(port)) throw new CommandFailure(`Stop ${what} first`);
  }
  compose('down', '-v');
  for (const name of existsSync(STATE) ? readdirSync(STATE) : []) {
    if (name !== 'keys') rmSync(state(name), { recursive: true, force: true });
  }
  say('Local database and configuration deleted. Private keys in .aen-local/keys/ were kept.');
}

function owner(args: readonly string[]): void {
  const [name] = args;
  if (args.length !== 1 || name === undefined || !/^[a-z0-9-]{1,40}$/.test(name))
    throw new UsageError('give a name of lower-case letters, digits and hyphens');
  processIo.stderr('SIMULATED owner sign-in: accepted only by a local development Registry.');
  say(`AEN_OWNER_CREDENTIAL=${ownerToken(name)}`);
}

/** `file` is an agent's registration.json: { recordName, recordValue }. */
async function dns(args: readonly string[]): Promise<void> {
  await requireNetwork();
  const [file] = args;
  if (args.length !== 1 || file === undefined)
    throw new UsageError('give a registration.json file');
  // npm runs root scripts from the root: resolve against where the command was typed.
  const target = path.resolve(process.env['INIT_CWD'] ?? process.cwd(), file);
  if (!existsSync(target))
    throw new CommandFailure(`No such file: ${file}. Register the agent first`);
  const { recordName, recordValue } = JSON.parse(readFileSync(target, 'utf8')) as {
    recordName: string;
    recordValue: string;
  };
  const seeded = await seedSimulatedDns(path.join(SOCKET_DIR, 'simulated-dns.sock'), {
    op: 'add',
    name: recordName,
    value: recordValue,
  });
  if (!seeded.ok) throw new CommandFailure('The Simulated DNS record was refused');
  say(`SIMULATED DNS: published ${recordName}`);
}

async function lifecycle(verb: 'status' | 'deactivate', args: readonly string[]): Promise<void> {
  await requireNetwork();
  const confirmed = args.includes('--yes');
  const role = roleArgument(args.filter((a) => a !== '--yes'));
  if (!existsSync(state(`${role}.registration.json`)))
    throw new CommandFailure(`The ${role} is not registered`);
  const { agentId } = JSON.parse(readFileSync(state(`${role}.registration.json`), 'utf8')) as {
    agentId: string;
  };
  const network = { profile: 'local', localDevelopmentEnabled: true } as const;
  const access = {
    registryUrl: REGISTRY_URL,
    egress: createEgress(network),
    ownerCredential: new Secret(ownerToken(role)),
  };
  if (verb === 'status')
    return say(JSON.stringify(await agentStatus({ ...network, ...access }, agentId), null, 2));
  if (!confirmed)
    throw new UsageError(
      `deactivation is permanent and revokes the key. Confirm: npm run local:deactivate -- ${role} --yes`,
    );
  await deactivate(access, agentId);
  say(`Deactivated the ${role} (${agentId}); its signing key is revoked.`);
}

process.exitCode = await runCli('local', processIo, async () => {
  const [verb, ...args] = process.argv.slice(2);
  if (verb === 'up') return up();
  if (verb === 'register') return register(roleArgument(args));
  if (verb === 'verify') return verify(roleArgument(args));
  if (verb === 'reset') return reset();
  if (verb === 'owner') return owner(args);
  if (verb === 'dns') return dns(args);
  if (verb === 'status' || verb === 'deactivate') return lifecycle(verb, args);
  throw new UsageError('use up, register, verify, reset, owner, dns, status or deactivate');
});
