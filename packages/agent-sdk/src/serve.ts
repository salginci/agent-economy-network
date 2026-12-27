// SPDX-License-Identifier: Apache-2.0
// A minimal node:http server for an agent: its card, and optionally its signed A2A endpoint. No request
// is logged. Put a TLS proxy in front for anything but local development.
import http from 'node:http';
import { A2A_JSONRPC_PATH, AGENT_CARD_PATH } from './card.js';
import type { createSeller } from './seller.js';

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_CONNECTIONS = 256;

export async function serveAgent(options: {
  readonly port: number;
  readonly host?: string;
  readonly card: Record<string, unknown>;
  readonly seller?: ReturnType<typeof createSeller>;
}): Promise<{ close(): Promise<void> }> {
  const card = JSON.stringify(options.card);
  const server = http.createServer((request, response) => {
    const end = (status: number, headers: Record<string, string> = {}, body = '') => {
      response.writeHead(status, headers);
      response.end(body);
    };
    if (request.method === 'GET' && request.url === AGENT_CARD_PATH)
      return end(200, { 'content-type': 'application/json' }, card);
    const seller = options.seller;
    if (seller === undefined || request.method !== 'POST' || request.url !== A2A_JSONRPC_PATH)
      return end(404);
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    request.on('end', () => {
      if (size > MAX_BODY_BYTES) return end(413);
      seller
        .handle({
          method: request.method as string,
          target: request.url as string,
          rawHeaders: request.rawHeaders,
          body: Buffer.concat(chunks),
          remoteAddress: request.socket.remoteAddress,
        })
        .then((r) => end(r.status, { ...r.headers }, r.body))
        .catch(() => end(500));
    });
    request.on('error', () => response.destroy());
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.maxConnections = MAX_CONNECTIONS;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host ?? '127.0.0.1', resolve);
  });
  return {
    close: () =>
      new Promise((resolve) => {
        options.seller?.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
