// SPDX-License-Identifier: Apache-2.0
// Simulated DNS seeding CLI (T093; D-027, FR-022, quickstart §3). Sends one request to the worker's
// owner-only Unix domain socket. There is no TCP or HTTP endpoint; the socket exists only when the
// worker runs in an enabled local or test profile with Simulated DNS on.
// Usage:
//   node tools/seedSimulatedDns.ts add <recordName> <recordValue> [--socket <path>]
//   node tools/seedSimulatedDns.ts clear [<recordName>] [--socket <path>]
// The default socket is <os tmpdir>/aen-registry-<uid>/simulated-dns.sock, or
// $AEN_DNS_SIMULATED_SOCKET_DIR/simulated-dns.sock when that variable is set.
// Self-contained (Node built-ins only) so it runs directly with Node's TypeScript support.
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type SeedRequest =
  { op: 'add'; name: string; value: string } | { op: 'clear'; name?: string };
export interface SeedResponse {
  readonly ok: boolean;
  readonly error?: string;
}

export function defaultSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  const dir =
    env['AEN_DNS_SIMULATED_SOCKET_DIR']?.trim() ||
    path.join(os.tmpdir(), `aen-registry-${os.userInfo().uid}`);
  return path.join(dir, 'simulated-dns.sock');
}

/** Sends one request and resolves with the worker's response. */
export function seedSimulatedDns(
  socketPath: string,
  request: SeedRequest,
  timeoutMs = 5_000,
): Promise<SeedResponse> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ path: socketPath });
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Timed out waiting for the Simulated DNS socket'));
    }, timeoutMs);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      clearTimeout(timer);
      socket.end();
      try {
        resolve(JSON.parse(buffer.slice(0, newline)) as SeedResponse);
      } catch {
        reject(new Error('Unexpected response from the Simulated DNS socket'));
      }
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function parseArgs(argv: readonly string[]): { socketPath: string; request: SeedRequest } {
  const args = [...argv];
  let socketPath = defaultSocketPath();
  const socketFlag = args.indexOf('--socket');
  if (socketFlag !== -1) {
    const value = args[socketFlag + 1];
    if (value === undefined) throw new Error('--socket needs a path');
    socketPath = value;
    args.splice(socketFlag, 2);
  }
  const [op, name, value] = args;
  if (op === 'add' && name !== undefined && value !== undefined && args.length === 3)
    return { socketPath, request: { op, name, value } };
  if (op === 'clear' && args.length <= 2)
    return { socketPath, request: name === undefined ? { op } : { op, name } };
  throw new Error(
    'Usage: node tools/seedSimulatedDns.ts add <recordName> <recordValue> | clear [<recordName>] [--socket <path>]',
  );
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  try {
    const { socketPath, request } = parseArgs(process.argv.slice(2));
    seedSimulatedDns(socketPath, request).then(
      (response) => {
        // The record value is never echoed.
        process.stdout.write(
          response.ok ? `ok: ${request.op}\n` : `refused: ${response.error ?? 'unknown'}\n`,
        );
        process.exitCode = response.ok ? 0 : 1;
      },
      (error: unknown) => {
        process.stderr.write(`${error instanceof Error ? error.message : 'seeding failed'}\n`);
        process.exitCode = 1;
      },
    );
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 2;
  }
}
