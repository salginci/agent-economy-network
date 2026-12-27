// SPDX-License-Identifier: Apache-2.0
// Registration across real processes (D-067, KEY-06): two at once, and one interrupted. The Registry is a
// local stand-in that can hold a request open, so that the overlap is certain and not a matter of timing.
import { thumbprintOf, type PublicJwk } from '@aen/protocol/agentKeys';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRegistrationFile } from '../src/registrationFile.js';

const AGENT_ID = '01900000-0000-7000-8000-00000000000a';
const KEY_ID = '01900000-0000-7000-8000-00000000000c';

let dir: string;
let server: Server;
let registryUrl: string;
let requests: string[];
let hold: boolean;
let held: (() => void)[];
let children: ChildProcess[];

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aen-register-'));
  [requests, held, children, hold] = [[], [], [], true];
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (c) => (body += c));
    request.on('end', () => {
      requests.push(request.url ?? '');
      const answer = () => reply(response, request.url ?? '', JSON.parse(body));
      if (hold) held.push(answer);
      else answer();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  registryUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  const settings = path.join(dir, '.env');
  writeFileSync(
    settings,
    [
      'AEN_ENVIRONMENT_PROFILE=local',
      'AEN_LOCAL_DEVELOPMENT_ENABLED=true',
      `AEN_REGISTRY_URL=${registryUrl}`,
      'AEN_AGENT_ORIGIN=http://localhost:2',
      'AEN_HTTP_PORT=2',
      'AEN_AGENT_NAME=n',
      'AEN_AGENT_DESCRIPTION=d',
      'AEN_OWNER_CREDENTIAL=test-credential',
    ].join('\n'),
  );
  chmodSync(settings, 0o600);
});
afterEach(async () => {
  for (const child of children) child.kill('SIGKILL');
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

function reply(response: ServerResponse, url: string, body: { publicKey: PublicJwk }): void {
  const answer =
    url === '/v1/agents/registration-challenges'
      ? {
          registry: registryUrl,
          ownerIssuer: 'issuer',
          ownerSubject: 'subject',
          origin: 'http://localhost:2',
          challengeId: 'challenge-id',
          challenge: 'challenge',
          thumbprint: thumbprintOf(body.publicKey),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }
      : {
          agent: { agentId: AGENT_ID },
          signingKey: { keyId: KEY_ID },
          challenge: { recordName: '_aen.localhost', recordValue: 'value' },
        };
  response.writeHead(201, { 'content-type': 'application/json' });
  response.end(JSON.stringify(answer));
}

/** A separate process that registers when told to. */
function registrant() {
  const module = path.resolve(import.meta.dirname, '../src');
  const script = `
    import { loadAgentHome, runLifecycleCommand } from ${JSON.stringify(`${module}/agentHome.ts`)};
    import { fileKeyStore } from ${JSON.stringify(`${module}/keyStore.ts`)};
    const home = loadAgentHome(${JSON.stringify(path.join(dir, '.env'))}, { keyStore: fileKeyStore });
    process.stdout.write('ready\\n');
    process.stdin.once('data', async () => {
      try {
        await runLifecycleCommand(home, ['register'], (line) => console.log(line));
        process.exit(0);
      } catch (error) {
        console.log(error.message);
        process.exit(1);
      }
    });`;
  const child = spawn(
    process.execPath,
    [
      '--import',
      createRequire(import.meta.url).resolve('tsx'),
      '--input-type=module-typescript',
      '-e',
      script,
    ],
    { cwd: path.resolve(import.meta.dirname, '..') },
  );
  children.push(child);
  let output = '';
  child.stdout.on('data', (c) => (output += c));
  child.stderr.on('data', (c) => (output += c));
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.on('data', () => output.includes('ready') && resolve());
    child.on('close', () => reject(new Error(output)));
  });
  const done = new Promise<{ code: number | null; output: string }>((resolve) =>
    child.on('close', (code) => resolve({ code, output })),
  );
  return { child, ready, done, start: () => child.stdin.write('go\n') };
}

const until = async (condition: () => boolean) => {
  while (!condition()) await new Promise((r) => setTimeout(r, 10));
};
const release = () => {
  hold = false;
  for (const answer of held.splice(0)) answer();
};
const data = (name: string) => path.join(dir, 'data', name);

describe('registration from separate processes', () => {
  it('two at once: one registers, the other is refused and sends nothing', async () => {
    const both = [registrant(), registrant()];
    await Promise.all(both.map((p) => p.ready));
    for (const p of both) p.start();

    // The winner is now waiting for the Registry, so the other one can only finish by being refused.
    const loser = await Promise.race(both.map((p) => p.done.then((r) => ({ ...r, process: p }))));
    expect(loser.code).toBe(1);
    expect(loser.output).toContain('Another registration is running');
    await until(() => held.length === 1);
    release();
    const winner = await (both.find((p) => p !== loser.process) as (typeof both)[number]).done;

    expect(winner.code).toBe(0);
    expect(winner.output).toContain(`Registered: Agent ID ${AGENT_ID}`);
    expect(requests).toEqual(['/v1/agents/registration-challenges', '/v1/agents']);
    expect(readRegistrationFile(data('registration.json'))?.agentId).toBe(AGENT_ID);
    expect(readdirSync(data('keys'))).toEqual(['signing-key.pem']);
    expect(existsSync(data('register.lock'))).toBe(false);
  });

  it.each(['SIGINT', 'SIGKILL'] as const)(
    'interrupted by %s: the lock stays until it is deleted by hand',
    async (signal) => {
      const first = registrant();
      await first.ready;
      first.start();
      await until(() => held.length === 1);
      first.child.kill(signal);
      await first.done;
      expect(existsSync(data('register.lock'))).toBe(true);
      expect(existsSync(data('registration.json'))).toBe(false);

      release();
      const blocked = registrant();
      await blocked.ready;
      blocked.start();
      const refused = await blocked.done;
      expect(refused.code).toBe(1);
      expect(refused.output).toContain(data('register.lock'));
      expect(requests).toHaveLength(1); // only the interrupted attempt

      rmSync(data('register.lock'));
      const again = registrant();
      await again.ready;
      again.start();
      expect((await again.done).code).toBe(0);
    },
  );
});
