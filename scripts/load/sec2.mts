// SPDX-License-Identifier: Apache-2.0
// Controlled load test of one seller's receiver (SEC-2). LOCAL ONLY: it starts its own local network and
// the example seller on loopback, drives them, measures, and removes what it created. Every target is a
// fixed loopback address; nothing can be pointed elsewhere.
//
// Usage: npm run loadtest:sec2 -- [--seconds 60] [--only A,B1] [--out results.json]
// Needs Node 26.13.1, Docker, `npm ci`, free ports 8080, 8091, 8300-8399 and 55432, and no local state.
//
// Source addresses are simulated: the seller trusts 127.0.0.1 as a proxy, and each caller names its own
// address in X-Forwarded-For. This exercises the receiver's per-source accounting, not a real network.
import {
  buildBuyerCard,
  createBuyer,
  createEgress,
  register,
  requestVerification,
  Secret,
  serveAgent,
  signRequest,
  signerFromKey,
  RegistryClient,
  type Egress,
} from '@aen/agent-sdk';
import { seedSimulatedDns } from '@aen/registry/tools/seedSimulatedDns';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '../..');
const REGISTRY_URL = 'http://localhost:8080';
const SELLER_PORT = 8091;
const SELLER_ORIGIN = `http://localhost:${SELLER_PORT}`;
const TARGET = `${SELLER_ORIGIN}/a2a/jsonrpc`;
const DNS_SOCKET = path.join(os.tmpdir(), `aen-local-${os.userInfo().uid}`, 'simulated-dns.sock');
const network = { profile: 'local', localDevelopmentEnabled: true } as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (line: string) => process.stdout.write(`${line}\n`);

const { values: options } = parseArgs({
  options: {
    seconds: { type: 'string', default: '60' },
    only: { type: 'string' },
    out: { type: 'string' },
  },
});
const SECONDS = Number(options.seconds);

// ---------------------------------------------------------------------------------------------------
// Processes

const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('AEN_') && k !== 'DATABASE_URL'),
);
interface Proc {
  readonly child: ChildProcess;
  output: string;
}
function start(args: string[], env: Record<string, string> = {}): Proc {
  const child = spawn(args[0] as string, args.slice(1), {
    cwd: ROOT,
    env: { ...cleanEnv, ...env },
    detached: true,
  });
  const proc: Proc = { child, output: '' };
  child.stdout?.on('data', (c) => (proc.output += c));
  child.stderr?.on('data', (c) => (proc.output += c));
  return proc;
}
async function waitFor(proc: Proc, text: string, seconds = 120): Promise<void> {
  for (let i = 0; !proc.output.includes(text); i++) {
    if (i > seconds * 10 || proc.child.exitCode !== null)
      throw new Error(`Did not see '${text}':\n${proc.output.slice(-2000)}`);
    await sleep(100);
  }
}
async function stop(proc: Proc | undefined): Promise<void> {
  if (proc === undefined || proc.child.exitCode !== null) return;
  const closed = new Promise((r) => proc.child.once('close', r));
  process.kill(-(proc.child.pid as number), 'SIGINT');
  await closed;
}

// ---------------------------------------------------------------------------------------------------
// Agents

interface Agent {
  readonly owner: string;
  readonly agentId: string;
  readonly keyId: string;
  readonly privateKey: KeyObject;
  readonly source: string;
}

const ownerCredential = (owner: string) =>
  new Secret(
    `mock.${Buffer.from(JSON.stringify({ iss: 'https://local-dev.invalid', sub: owner })).toString('base64url')}`,
  );

async function publishDns(name: string, value: string): Promise<void> {
  await seedSimulatedDns(DNS_SOCKET, { op: 'clear', name });
  const added = await seedSimulatedDns(DNS_SOCKET, { op: 'add', name, value });
  if (!added.ok) throw new Error('The Simulated DNS record was refused');
}

let nextPort = 8300;
let nextSource = 1;
async function createAgent(owner: string): Promise<Agent> {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const port = nextPort++;
  const origin = `http://localhost:${port}`;
  const access = {
    registryUrl: REGISTRY_URL,
    egress: createEgress(network),
    ownerCredential: ownerCredential(owner),
  };
  const card = buildBuyerCard({
    agentName: `load ${owner}`,
    agentDescription: 'Load test caller',
    agentVersion: '1',
    agentOrigin: origin,
  });
  const server = await serveAgent({ port, card });
  try {
    const r = await register(access, { origin, signer: signerFromKey(privateKey) });
    await publishDns(r.recordName, r.recordValue);
    const verified = await requestVerification(access, r.agentId, {
      intervalMs: 250,
      attempts: 80,
    });
    if (verified.result !== 'ACTIVE') throw new Error(`verification: ${verified.code}`);
    const n = nextSource++;
    return {
      owner,
      agentId: r.agentId,
      keyId: r.keyId,
      privateKey,
      source: `10.1.${Math.floor(n / 250)}.${(n % 250) + 1}`,
    };
  } finally {
    await server.close();
  }
}

async function createAgents(prefix: string, owners: number, each: number): Promise<Agent[]> {
  const agents: Agent[] = [];
  for (let o = 0; o < owners; o++)
    for (let a = 0; a < each; a++) agents.push(await createAgent(`${prefix}-${o}`));
  return agents;
}

// ---------------------------------------------------------------------------------------------------
// Sending

type Counts = Record<string, number>;
const count = (counts: Counts, key: string) => void (counts[key] = (counts[key] ?? 0) + 1);

/** A signed quote through the SDK's buyer. Resolves to the HTTP status, or a transport error. */
function caller(agent: Agent, sellerId: string, profile: unknown, card: unknown) {
  const real = createEgress(network);
  let status = 'ERR';
  const egress: Egress = {
    async request(input) {
      if (input.method === 'GET') return card as never;
      const response = await real.request({
        ...input,
        headers: { ...input.headers, 'x-forwarded-for': agent.source },
      });
      status = String(response.statusCode);
      return response;
    },
  };
  // The sender's own lookups are answered locally, so every Registry lookup counted is the seller's.
  const registry = {
    getSigningKey: async () => ({ ok: true, value: { keyId: agent.keyId } }),
    getActiveProfile: async () => profile,
  } as unknown as RegistryClient;
  const buyer = createBuyer({
    ...network,
    agentId: agent.agentId,
    keyId: agent.keyId,
    signer: signerFromKey(agent.privateKey),
    registry,
    egress,
  });
  return async (): Promise<{ status: string; ms: number }> => {
    status = 'ERR';
    const started = performance.now();
    try {
      await buyer.quote({ sellerAgentId: sellerId, productId: 'oat-milk', quantity: 1 });
    } catch {
      // The HTTP status, recorded above, says why.
      if (status === '200') status = '200-unusable';
    }
    return { status, ms: performance.now() - started };
  };
}
type Send = ReturnType<typeof caller>;

const floodAgent = new http.Agent({ keepAlive: true, maxSockets: 128 });
const attackerKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;

/** One request that no registered agent signed: unknown ID, a real ID with a wrong key, or garbage. */
function flood(
  sellerId: string,
  source: string,
  kind: number,
  victim: string,
  counts: Counts,
): Promise<void> {
  const body = '{"jsonrpc":"2.0","id":1,"method":"GetTask","params":{"id":"x"}}';
  const headers: Record<string, string> = signRequest({
    method: 'POST',
    url: TARGET,
    body,
    a2aExtensions: '',
    agentId: kind === 1 ? victim : randomUUID(),
    targetAgentId: sellerId,
    keyId: randomUUID(),
    privateKey: attackerKey,
    now: Math.floor(Date.now() / 1000),
  });
  if (kind === 2) headers['signature'] = 'aen=:not-a-signature:';
  return new Promise((resolve) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: SELLER_PORT,
        method: 'POST',
        path: '/a2a/jsonrpc',
        agent: floodAgent,
        headers: { ...headers, host: `localhost:${SELLER_PORT}`, 'x-forwarded-for': source },
        timeout: 10_000,
      },
      (response) => {
        count(counts, String(response.statusCode));
        response.resume();
        response.on('end', resolve);
      },
    );
    request.on('timeout', () => request.destroy());
    request.on('error', () => {
      count(counts, 'ERR');
      resolve();
    });
    request.end(body);
  });
}

/** Calls `send` `perSecond` times a second until `until`, without waiting for answers. */
async function paced(perSecond: number, until: number, send: (i: number) => Promise<unknown>) {
  const pending = new Set<Promise<unknown>>();
  const started = performance.now();
  let sent = 0;
  while (performance.now() < until) {
    const due = Math.floor(((performance.now() - started) / 1000) * perSecond);
    while (sent < due) {
      if (pending.size >= 1000) break; // the target is not keeping up: do not queue without end
      const p = send(sent++).finally(() => pending.delete(p));
      pending.add(p);
    }
    await sleep(10);
  }
  await Promise.allSettled(pending);
  return sent;
}

// ---------------------------------------------------------------------------------------------------
// Measurement

const psql = (query: string): string =>
  execFileSync(
    'docker',
    [
      'compose',
      '-p',
      'aen-local',
      '-f',
      'services/registry/docker-compose.local.yml',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'aen_dev',
      '-d',
      'aen_registry_dev',
      '-Atc',
      query,
    ],
    { cwd: ROOT, encoding: 'utf8' },
  ).trim();

/** Every lookup the Registry counted, and the busiest 10-second window (its limit is 300). */
function lookups(): { total: number; windows: Map<string, number> } {
  const rows = psql(
    "select window_start, sum(count) from rate_limit_bucket where scope_key like 'key_resolution_ip:10:%' group by 1",
  );
  const windows = new Map(
    rows
      .split('\n')
      .filter(Boolean)
      .map((r) => r.split('|') as [string, string])
      .map(([w, n]) => [w, Number(n)]),
  );
  return { total: [...windows.values()].reduce((a, b) => a + b, 0), windows };
}

function processStats(pid: number): { cpuSeconds: number; rssMb: number } {
  const [rss, time] = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(pid)], {
    encoding: 'utf8',
  })
    .trim()
    .split(/\s+/) as [string, string];
  const cpuSeconds = time.split(/[:-]/).reduce((total, part) => total * 60 + Number(part), 0);
  return { cpuSeconds, rssMb: Math.round(Number(rss) / 1024) };
}

const registryPid = () =>
  Number(
    execFileSync('pgrep', ['-f', 'services/registry/src/main.ts$'], { encoding: 'utf8' }).split(
      '\n',
    )[0],
  );

const dirBytes = (dir: string): number =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .reduce((n, e) => n + statSync(path.join(e.parentPath, e.name)).size, 0);

const quantile = (sorted: number[], q: number) =>
  sorted.length === 0
    ? null
    : Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] as number);

// ---------------------------------------------------------------------------------------------------
// Scenarios

interface Cohorts {
  readonly quiet: Agent[];
  readonly busy: Agent[];
  readonly fresh: Agent[];
  readonly grouped: Agent[];
  readonly single: Agent[];
}
interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly unregistered?: { perSecond: number; sources: number; burstEverySeconds?: number };
  readonly registered?: { agents: (c: Cohorts) => Agent[]; perSecond: number };
  readonly heldConnections?: number;
}

const SCENARIOS: readonly Scenario[] = [
  { id: 'A', title: 'Normal traffic, no attack' },
  { id: 'B1', title: 'Unregistered flood, 1 source', unregistered: { perSecond: 200, sources: 1 } },
  {
    id: 'B2',
    title: 'Unregistered flood, 2 sources',
    unregistered: { perSecond: 200, sources: 2 },
  },
  {
    id: 'B3',
    title: 'Unregistered flood, 1000 sources',
    unregistered: { perSecond: 500, sources: 1000 },
  },
  {
    id: 'B4',
    title: 'Unregistered bursts, 1000 sources',
    unregistered: { perSecond: 1000, sources: 1000, burstEverySeconds: 10 },
  },
  {
    id: 'C1',
    title: 'Registered flood: 3 owners, 5 agents each',
    registered: { agents: (c) => c.grouped, perSecond: 100 },
  },
  {
    id: 'C2',
    title: 'Registered flood: 15 owners, 1 agent each',
    registered: { agents: (c) => c.single.slice(0, 15), perSecond: 100 },
  },
  {
    id: 'C3',
    title: 'Registered flood: 30 owners, 1 agent each',
    registered: { agents: (c) => c.single, perSecond: 100 },
  },
  { id: 'D', title: '300 connections held open without a request', heldConnections: 300 },
];

interface Tally {
  attempts: number;
  statuses: Counts;
  latencies: number[];
}
const tally = (): Tally => ({ attempts: 0, statuses: {}, latencies: [] });

async function attempt(t: Tally, send: Send): Promise<string> {
  const { status, ms } = await send();
  t.attempts++;
  count(t.statuses, status);
  if (status === '200') t.latencies.push(ms);
  return status;
}

const summary = (t: Tally) => {
  const sorted = [...t.latencies].sort((a, b) => a - b);
  return {
    attempts: t.attempts,
    accepted: sorted.length,
    successPercent: t.attempts === 0 ? null : Math.round((sorted.length / t.attempts) * 1000) / 10,
    statuses: t.statuses,
    latencyMs: {
      p50: quantile(sorted, 0.5),
      p95: quantile(sorted, 0.95),
      max: quantile(sorted, 1),
    },
  };
};

async function main(): Promise<void> {
  if (existsSync(path.join(ROOT, '.aen-local')))
    throw new Error(
      '.aen-local exists. This test only runs from a clean state (npm run local:reset).',
    );
  const work = mkdtempSync(path.join(os.tmpdir(), 'aen-load-'));
  let registryNetwork: Proc | undefined;
  let seller: Proc | undefined;
  try {
    registryNetwork = start(['npm', 'run', '-s', 'local:up']);
    await waitFor(registryNetwork, 'AEN local network is ready', 300);

    // The unmodified example seller, with its own settings and data directory.
    const settings = path.join(work, '.env');
    writeFileSync(
      settings,
      `${readFileSync(path.join(ROOT, 'examples/seller-agent/.env.example'), 'utf8')}
AEN_OWNER_CREDENTIAL=${ownerCredential('load-seller').reveal()}
AEN_TRUSTED_PROXIES=127.0.0.1
`,
    );
    chmodSync(settings, 0o600);
    const agentScript = [process.execPath, '--import', 'tsx', 'examples/seller-agent/agent.ts'];
    const env = { AEN_AGENT_SETTINGS: settings };
    const run = async (verb: string) => {
      const p = start([...agentScript, verb], env);
      const code = await new Promise((r) => p.child.once('close', r));
      if (code !== 0) throw new Error(p.output);
      return p.output;
    };
    const serve = async () => {
      const p = start([...agentScript, 'serve'], env);
      await waitFor(p, 'serving at');
      return p;
    };
    await run('register');
    seller = await serve();
    const registration = JSON.parse(
      readFileSync(path.join(work, 'data/registration.json'), 'utf8'),
    );
    await publishDns(registration.recordName, registration.recordValue);
    await run('verify');
    const sellerId = registration.agentId as string;

    say('Registering the callers (about a minute)…');
    const cohorts: Cohorts = {
      quiet: await createAgents('quiet', 3, 1),
      busy: await createAgents('busy', 1, 2),
      fresh: await createAgents('fresh', 10, 2),
      grouped: await createAgents('grouped', 3, 5),
      single: await createAgents('single', 30, 1),
    };
    const profile = await new RegistryClient({
      baseUrl: REGISTRY_URL,
      egress: createEgress(network),
    }).getActiveProfile(sellerId);
    if (!profile.ok) throw new Error(`seller profile: ${profile.code}`);
    const card = await createEgress(network).request({
      method: 'GET',
      url: `${SELLER_ORIGIN}/.well-known/agent-card.json`,
    });
    const sender = (a: Agent) => caller(a, sellerId, profile, card);

    const chosen = options.only?.split(',');
    const results = [];
    for (const scenario of SCENARIOS.filter((s) => chosen?.includes(s.id) ?? true)) {
      // A restarted seller holds no keys: the "fresh" callers are first contacts again.
      await stop(seller);
      seller = await serve();

      // Warm-up: callers that must be known make one accepted request, gently.
      const attackers = scenario.registered?.agents(cohorts) ?? [];
      for (const agent of [...cohorts.quiet, ...cohorts.busy, ...attackers]) {
        for (let i = 0; i < 10; i++) {
          if ((await sender(agent)()).status === '200') break;
          await sleep(1000);
        }
        await sleep(300);
      }
      await sleep(5000);

      const quiet = tally();
      const busy = tally();
      const first = tally();
      let firstContactOk = 0;
      let firstContactOkAfterRetries = 0;
      const attack: Counts = {};
      let attackSent = 0;

      const before = lookups();
      const sellerPid = seller.child.pid as number;
      const apiPid = registryPid();
      const sellerBefore = processStats(sellerPid);
      const apiBefore = processStats(apiPid);
      let sellerPeakMb = sellerBefore.rssMb;
      let apiPeakMb = apiBefore.rssMb;
      const sampler = setInterval(() => {
        sellerPeakMb = Math.max(sellerPeakMb, processStats(sellerPid).rssMb);
        apiPeakMb = Math.max(apiPeakMb, processStats(apiPid).rssMb);
      }, 2000);
      const logFile = path.join(ROOT, '.aen-local/registry-api.log');
      const logBefore = statSync(logFile).size;
      const sellerOutBefore = seller.output.length;
      const dbBefore = Number(psql("select pg_database_size('aen_registry_dev')"));
      const storeBefore = dirBytes(path.join(work, 'data'));
      const generatorBefore = process.cpuUsage();

      const started = performance.now();
      const until = started + SECONDS * 1000;
      const sockets: net.Socket[] = [];
      const hold = () => {
        const s = net.connect({ host: '127.0.0.1', port: SELLER_PORT });
        s.on('error', () => undefined);
        s.on('connect', () => s.write('POST /a2a/jsonrpc HTTP/1.1\r\n'));
        // The server closes a request that never completes; the attacker opens another.
        s.on('close', () => {
          if (performance.now() < until) setTimeout(hold, 100);
        });
        sockets.push(s);
      };
      for (let i = 0; i < (scenario.heldConnections ?? 0); i++) hold();

      const quietSenders = cohorts.quiet.map(sender);
      const busySenders = cohorts.busy.map(sender);
      const load: Promise<unknown>[] = [
        // Within the guarantee: each owner asks once every 6 seconds.
        paced(quietSenders.length / 6, until, (i) =>
          attempt(quiet, quietSenders[i % quietSenders.length] as Send),
        ),
        // Above the guarantee, below the owner's limit: one owner, one request a second.
        paced(1, until, (i) => attempt(busy, busySenders[i % busySenders.length] as Send)),
        // First contacts: one new caller every 2.5 s, up to three attempts 2 s apart.
        (async () => {
          await sleep(5000);
          for (const agent of cohorts.fresh) {
            if (performance.now() >= until) break;
            const send = sender(agent);
            const next = sleep(2500);
            void (async () => {
              for (let i = 0; i < 3; i++) {
                const t = i === 0 ? first : tally();
                if ((await attempt(t, send)) === '200') {
                  if (i === 0) firstContactOk++;
                  firstContactOkAfterRetries++;
                  return;
                }
                await sleep(2000);
              }
            })();
            await next;
          }
          await sleep(6000);
        })(),
      ];
      if (scenario.unregistered !== undefined) {
        const { perSecond, sources, burstEverySeconds } = scenario.unregistered;
        const one = (i: number) =>
          flood(
            sellerId,
            `203.${Math.floor((i % sources) / 250)}.0.${((i % sources) % 250) + 1}`,
            i % 3,
            (cohorts.fresh[i % cohorts.fresh.length] as Agent).agentId,
            attack,
          );
        load.push(
          (async () => {
            if (burstEverySeconds === undefined) attackSent = await paced(perSecond, until, one);
            else
              while (performance.now() < until) {
                const size = perSecond;
                await Promise.all(Array.from({ length: size }, (_, i) => one(attackSent + i)));
                attackSent += size;
                await sleep(burstEverySeconds * 1000);
              }
          })(),
        );
      }
      if (scenario.registered !== undefined) {
        const senders = attackers.map(sender);
        const hits = tally();
        load.push(
          paced(scenario.registered.perSecond, until, (i) =>
            attempt(hits, senders[i % senders.length] as Send),
          ).then((sent) => {
            attackSent = sent;
            Object.assign(attack, hits.statuses);
          }),
        );
      }
      await Promise.all(load);
      clearInterval(sampler);
      for (const s of sockets) s.destroy();

      const seconds = (performance.now() - started) / 1000;
      const after = lookups();
      const sellerAfter = processStats(sellerPid);
      const apiAfter = processStats(apiPid);
      const generator = process.cpuUsage(generatorBefore);
      const busiest = Math.max(
        0,
        ...[...after.windows].filter(([w, n]) => n !== before.windows.get(w)).map(([, n]) => n),
      );
      const result = {
        id: scenario.id,
        title: scenario.title,
        seconds: Math.round(seconds),
        attack: {
          sent: attackSent,
          achievedPerSecond: Math.round(attackSent / SECONDS),
          agents: attackers.length,
          owners: new Set(attackers.map((a) => a.owner)).size,
          sources: scenario.unregistered?.sources,
          statuses: attack,
        },
        quietKnown: summary(quiet),
        busyKnown: summary(busy),
        firstContact: {
          callers: first.attempts,
          firstAttemptOk: firstContactOk,
          okWithinThreeAttempts: firstContactOkAfterRetries,
          firstAttemptStatuses: first.statuses,
        },
        registryLookups: { total: after.total - before.total, busiest10s: busiest },
        resources: {
          sellerCpuPercent: Math.round(
            ((sellerAfter.cpuSeconds - sellerBefore.cpuSeconds) / seconds) * 100,
          ),
          sellerPeakRssMb: sellerPeakMb,
          registryCpuPercent: Math.round(
            ((apiAfter.cpuSeconds - apiBefore.cpuSeconds) / seconds) * 100,
          ),
          registryPeakRssMb: apiPeakMb,
          generatorCpuPercent: Math.round(
            ((generator.user + generator.system) / 1e6 / seconds) * 100,
          ),
        },
        growth: {
          registryLogKb: Math.round((statSync(logFile).size - logBefore) / 1024),
          sellerOutputKb: Math.round((seller.output.length - sellerOutBefore) / 1024),
          sellerDataKb: Math.round((dirBytes(path.join(work, 'data')) - storeBefore) / 1024),
          registryDbKb: Math.round(
            (Number(psql("select pg_database_size('aen_registry_dev')")) - dbBefore) / 1024,
          ),
        },
      };
      results.push(result);
      say(JSON.stringify(result));
    }
    const report = {
      at: new Date().toISOString(),
      host: {
        platform: `${os.platform()} ${os.arch()}`,
        cpus: os.cpus().length,
        node: process.version,
      },
      secondsPerScenario: SECONDS,
      results,
    };
    if (options.out !== undefined)
      writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
  } finally {
    floodAgent.destroy();
    await stop(seller);
    await stop(registryNetwork);
    if (registryNetwork !== undefined)
      execFileSync('npm', ['run', '-s', 'local:reset'], {
        cwd: ROOT,
        env: cleanEnv,
        stdio: 'inherit',
      });
    rmSync(path.join(ROOT, '.aen-local'), { recursive: true, force: true }); // created by this run
    rmSync(work, { recursive: true, force: true });
  }
}

await main();
