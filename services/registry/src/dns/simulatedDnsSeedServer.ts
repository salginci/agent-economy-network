// SPDX-License-Identifier: Apache-2.0
// Simulated DNS seeding channel (T093; D-027, FR-022, R-12).
// The worker's in-memory Simulated DNS zone can be seeded by local tooling over a Unix domain socket:
// - created only when the profile is `local` or `test` AND Simulated DNS is enabled (production and
//   staging already refuse to start with Simulated DNS, D-020);
// - its directory is owner-only (0700) and the socket itself owner-only (0600);
// - there is no TCP or HTTP endpoint.
// Protocol: one JSON request per line, one JSON response per line.
//   {"op":"add","name":"_aen-verification.localhost","value":"aen-verification=…"} → {"ok":true}
//   {"op":"clear"} or {"op":"clear","name":"…"}                                    → {"ok":true}
//   anything else                                                                    → {"ok":false,"error":"INVALID_REQUEST"}
// Record values are never logged.
import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isProductionLike, type RegistryConfig } from '../config/config.js';
import type { SimulatedDnsZone } from './simulatedDns.js';

export const SEED_SOCKET_FILE = 'simulated-dns.sock';
const MAX_LINE_BYTES = 4096;
const NAME =
  /^(?=.{1,253}$)[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62})(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62}))*\.?$/;
const VALUE = /^[\x20-\x7e]{1,255}$/;

/** Default socket directory: per-user, under the OS temp directory. */
export function defaultSeedSocketDir(): string {
  return path.join(os.tmpdir(), `aen-registry-${os.userInfo().uid}`);
}

export interface SeedServer {
  readonly socketPath: string;
  close(): Promise<void>;
}

type Request = { op: 'add'; name: string; value: string } | { op: 'clear'; name?: string };

function parseRequest(line: string): Request | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const r = parsed as Record<string, unknown>;
  const keys = Object.keys(r).sort().join(',');
  if (
    r['op'] === 'add' &&
    keys === 'name,op,value' &&
    typeof r['name'] === 'string' &&
    typeof r['value'] === 'string'
  ) {
    if (!NAME.test(r['name']) || !VALUE.test(r['value'])) return null;
    return { op: 'add', name: r['name'], value: r['value'] };
  }
  if (r['op'] === 'clear' && keys === 'op') return { op: 'clear' };
  if (
    r['op'] === 'clear' &&
    keys === 'name,op' &&
    typeof r['name'] === 'string' &&
    NAME.test(r['name'])
  ) {
    return { op: 'clear', name: r['name'] };
  }
  return null;
}

function prepareDirectory(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error('Simulated DNS socket directory is not a directory');
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error('Simulated DNS socket directory is owned by another user');
  }
  chmodSync(dir, 0o700);
}

export async function startSimulatedDnsSeedServer(
  config: RegistryConfig,
  zone: SimulatedDnsZone,
  options: { readonly socketDir?: string } = {},
): Promise<SeedServer> {
  if (isProductionLike(config.profile) || !config.simulatedDnsEnabled) {
    throw new Error(
      'The Simulated DNS seeding socket is only available in enabled local or test profiles',
    );
  }
  const dir = options.socketDir ?? defaultSeedSocketDir();
  prepareDirectory(dir);
  const socketPath = path.join(dir, SEED_SOCKET_FILE);
  // A stale socket from an earlier run is replaced; any other file type is refused.
  try {
    const existing = lstatSync(socketPath);
    if (!existing.isSocket())
      throw new Error('Simulated DNS socket path exists and is not a socket');
    rmSync(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const server = net.createServer((connection) => {
    let buffer = '';
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_LINE_BYTES) {
        connection.end(`${JSON.stringify({ ok: false, error: 'INVALID_REQUEST' })}\n`);
        return;
      }
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const request = parseRequest(line);
        if (request === null) {
          connection.write(`${JSON.stringify({ ok: false, error: 'INVALID_REQUEST' })}\n`);
        } else {
          if (request.op === 'add') zone.addTxt(request.name, request.value);
          else zone.clear(request.name);
          connection.write(`${JSON.stringify({ ok: true })}\n`);
        }
        newline = buffer.indexOf('\n');
      }
    });
    connection.on('error', () => connection.destroy());
  });
  server.maxConnections = 8;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // Create the socket with no group/other permissions from the start, then make it explicit.
    const previous = process.umask(0o177);
    try {
      server.listen(socketPath, () => resolve());
    } finally {
      process.umask(previous);
    }
  });
  chmodSync(socketPath, 0o600);
  return {
    socketPath,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          rmSync(socketPath, { force: true });
          resolve();
        });
      }),
  };
}
