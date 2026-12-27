// SPDX-License-Identifier: Apache-2.0
// T093: the Simulated DNS seeding channel exists only in enabled local or test profiles, is an
// owner-only Unix domain socket (directory 0700, socket 0600), has no TCP or HTTP endpoint, and
// accepts only well-formed requests (D-027, FR-022).
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config/config.js';
import { SimulatedDnsZone } from '../../src/dns/simulatedDns.js';
import {
  startSimulatedDnsSeedServer,
  type SeedServer,
} from '../../src/dns/simulatedDnsSeedServer.js';
import { seedSimulatedDns } from '../../tools/seedSimulatedDns.js';

const enabled = (profile: string) =>
  loadConfig({ AEN_ENVIRONMENT_PROFILE: profile, AEN_DNS_SIMULATED_ENABLED: 'true' });
const servers: SeedServer[] = [];
const dirs: string[] = [];
// Short base path: Unix socket paths are limited to ~104 bytes on macOS.
const tempDir = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'aen-seed-'));
  dirs.push(d);
  return path.join(d, 'sock');
};

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function start(zone = new SimulatedDnsZone(), profile = 'local', socketDir = tempDir()) {
  const server = await startSimulatedDnsSeedServer(enabled(profile), zone, { socketDir });
  servers.push(server);
  return { server, zone, socketDir };
}

describe('availability', () => {
  it('refuses production, staging, missing and unknown profiles, and local with Simulated DNS off', async () => {
    const zone = new SimulatedDnsZone();
    for (const config of [
      loadConfig({ AEN_ENVIRONMENT_PROFILE: 'production', AEN_DNS_SIMULATED_ENABLED: 'true' }),
      loadConfig({ AEN_ENVIRONMENT_PROFILE: 'staging', AEN_DNS_SIMULATED_ENABLED: 'true' }),
      loadConfig({ AEN_DNS_SIMULATED_ENABLED: 'true' }),
      loadConfig({ AEN_ENVIRONMENT_PROFILE: 'dev', AEN_DNS_SIMULATED_ENABLED: 'true' }),
      loadConfig({ AEN_ENVIRONMENT_PROFILE: 'local' }),
      loadConfig({ AEN_ENVIRONMENT_PROFILE: 'test', AEN_DNS_SIMULATED_ENABLED: 'false' }),
    ]) {
      const socketDir = tempDir();
      await expect(startSimulatedDnsSeedServer(config, zone, { socketDir })).rejects.toThrow(
        /only available in enabled local or test/,
      );
      expect(() => lstatSync(socketDir)).toThrow(); // nothing was created
    }
  });

  it('starts in the local and test profiles', async () => {
    for (const profile of ['local', 'test']) await start(undefined, profile);
  });
});

describe('owner-only Unix domain socket, no network endpoint', () => {
  it('creates the directory 0700 and the socket 0600, and never listens on TCP', async () => {
    const listen = vi.spyOn(net.Server.prototype, 'listen');
    const { server, socketDir } = await start();
    expect(lstatSync(socketDir).mode & 0o777).toBe(0o700);
    const stat = lstatSync(server.socketPath);
    expect(stat.isSocket()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o600);
    expect(path.dirname(server.socketPath)).toBe(socketDir);
    expect(listen).toHaveBeenCalledTimes(1);
    expect(listen.mock.calls[0]?.[0]).toBe(server.socketPath); // a path, not a port or host
  });

  it('tightens an existing directory to 0700 and replaces a stale socket', async () => {
    const socketDir = tempDir();
    mkdirSync(socketDir, { mode: 0o755 });
    const first = await start(undefined, 'local', socketDir);
    await first.server.close();
    servers.splice(servers.indexOf(first.server), 1);
    // Leave a stale socket file behind, as after a crash.
    const stale = net.createServer();
    await new Promise<void>((r) => stale.listen(first.server.socketPath, () => r()));
    await new Promise<void>((r) => {
      stale.close(() => r());
    });
    const { server } = await start(undefined, 'local', socketDir);
    expect(lstatSync(socketDir).mode & 0o777).toBe(0o700);
    expect(lstatSync(server.socketPath).isSocket()).toBe(true);
  });

  it('refuses when a regular file sits at the socket path', async () => {
    const socketDir = tempDir();
    mkdirSync(socketDir, { mode: 0o700 });
    writeFileSync(path.join(socketDir, 'simulated-dns.sock'), 'not a socket');
    await expect(
      startSimulatedDnsSeedServer(enabled('local'), new SimulatedDnsZone(), { socketDir }),
    ).rejects.toThrow(/not a socket/);
  });

  it('removes the socket on close', async () => {
    const { server } = await start();
    await server.close();
    servers.splice(servers.indexOf(server), 1);
    expect(() => lstatSync(server.socketPath)).toThrow();
  });
});

describe('protocol', () => {
  it('adds and clears TXT records through the CLI client', async () => {
    const { server, zone } = await start();
    const name = '_aen-verification.localhost';
    expect(
      await seedSimulatedDns(server.socketPath, { op: 'add', name, value: 'aen-verification=abc' }),
    ).toEqual({ ok: true });
    expect(
      await seedSimulatedDns(server.socketPath, { op: 'add', name, value: 'aen-verification=def' }),
    ).toEqual({ ok: true });
    expect(await zone.resolve(name)).toEqual([['aen-verification=abc'], ['aen-verification=def']]);
    expect(await seedSimulatedDns(server.socketPath, { op: 'clear', name })).toEqual({ ok: true });
    await expect(zone.resolve(name)).rejects.toBeDefined();
    await seedSimulatedDns(server.socketPath, { op: 'add', name, value: 'v' });
    expect(await seedSimulatedDns(server.socketPath, { op: 'clear' })).toEqual({ ok: true });
    await expect(zone.resolve(name)).rejects.toBeDefined();
  });

  it('rejects malformed requests without touching the zone', async () => {
    const { server, zone } = await start();
    const send = (line: string) =>
      new Promise<string>((resolve, reject) => {
        const c = net.connect({ path: server.socketPath });
        let out = '';
        c.setEncoding('utf8');
        c.on('connect', () => c.write(line));
        c.on('data', (d: string) => {
          out += d;
          if (out.includes('\n')) {
            c.end();
            resolve(out.trim());
          }
        });
        c.on('error', reject);
      });
    const invalid = JSON.stringify({ ok: false, error: 'INVALID_REQUEST' });
    for (const line of [
      'not json\n',
      '[]\n',
      '{"op":"delete","name":"a"}\n',
      '{"op":"add","name":"a"}\n',
      '{"op":"add","name":"a","value":"v","extra":1}\n',
      '{"op":"add","name":"bad name!","value":"v"}\n',
      '{"op":"add","name":"a","value":""}\n',
      `{"op":"add","name":"a","value":"${'x'.repeat(300)}"}\n`,
      '{"op":"add","name":"a","value":"line\\nbreak"}\n',
      `${'x'.repeat(5000)}\n`,
    ]) {
      expect(await send(line), line.slice(0, 40)).toBe(invalid);
    }
    await expect(zone.resolve('a')).rejects.toBeDefined();
  });
});
