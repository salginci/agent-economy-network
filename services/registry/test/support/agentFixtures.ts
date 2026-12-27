// SPDX-License-Identifier: Apache-2.0
// Local A2A fixture agents for tests: Agent Card builders and loopback HTTP/HTTPS servers with
// programmable responses, hit counters and peak-concurrency tracking. Nothing leaves loopback.
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { TestCertificate } from './tls.js';

export interface InterfaceSpec {
  readonly url: string;
  readonly protocolBinding?: string;
  readonly protocolVersion?: string;
}

export function buildCard(
  origin: string,
  overrides: Record<string, unknown> = {},
  interfaces?: InterfaceSpec[],
): Record<string, unknown> {
  return {
    name: 'Fixture Market Agent',
    description: 'Local fixture agent used by Registry tests.',
    version: '1.0.0',
    supportedInterfaces: (
      interfaces ?? [
        { url: `${origin}/a2a/v1`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
      ]
    ).map((i) => ({
      url: i.url,
      protocolBinding: i.protocolBinding ?? 'JSONRPC',
      protocolVersion: i.protocolVersion ?? '1.0',
    })),
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['application/json'],
    skills: [
      {
        id: 'grocery-search',
        name: 'Grocery search',
        description: 'Find groceries',
        tags: ['Groceries', 'search'],
      },
      { id: 'price-quote', name: 'Price quote', tags: ['pricing'] },
    ],
    ...overrides,
  };
}

export interface FixtureResponse {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body?: string | Buffer;
  /** Delay before sending headers (ms). */
  readonly delayMs?: number;
}

export type FixtureHandler = (
  req: http.IncomingMessage,
) => FixtureResponse | Promise<FixtureResponse>;

export interface FixtureServer {
  readonly port: number;
  readonly hits: { host: string; path: string }[];
  peakConcurrency: number;
  setHandler(handler: FixtureHandler): void;
  close(): Promise<void>;
}

export function jsonResponse(body: unknown, status = 200): FixtureResponse {
  return { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

async function startServer(
  server: http.Server | https.Server,
  state: { handler: FixtureHandler },
): Promise<FixtureServer> {
  const hits: { host: string; path: string }[] = [];
  let current = 0;
  const fixture: FixtureServer = {
    port: 0,
    hits,
    peakConcurrency: 0,
    setHandler(handler) {
      state.handler = handler;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  server.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
    current++;
    fixture.peakConcurrency = Math.max(fixture.peakConcurrency, current);
    hits.push({ host: String(req.headers.host ?? ''), path: req.url ?? '' });
    void Promise.resolve(state.handler(req)).then(async (r) => {
      if (r.delayMs) await new Promise((resolve) => setTimeout(resolve, r.delayMs));
      if (!res.destroyed) {
        res.writeHead(r.status ?? 200, r.headers ?? {});
        res.end(r.body ?? '');
      }
      current--;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  (fixture as { port: number }).port = (server.address() as AddressInfo).port;
  return fixture;
}

export function startHttpFixture(handler: FixtureHandler): Promise<FixtureServer> {
  const state = { handler };
  return startServer(http.createServer(), state);
}

export function startHttpsFixture(
  certificate: TestCertificate,
  handler: FixtureHandler,
): Promise<FixtureServer> {
  const state = { handler };
  return startServer(https.createServer({ key: certificate.key, cert: certificate.cert }), state);
}
