// SPDX-License-Identifier: Apache-2.0
// Local A2A fixture agent (T093; FR-022, quickstart §3). Serves an A2A v1.0.1 Agent Card at
// `/.well-known/agent-card.json` on the loopback interface only, for local walkthroughs and tests.
// Variants:
//   valid                         — a valid card with JSON-RPC, gRPC and HTTP+JSON interfaces
//   invalid-json                  — a body that is not JSON
//   missing-required              — JSON that lacks required card fields (schema violation)
//   unsupported-protocol-version  — an interface whose protocolVersion is not "1.0"
//   foreign-interface             — an interface URL on another host (AEN interface policy)
// Usage: node tools/fixtureAgent.ts [--port 4100] [--variant valid]
// Self-contained (Node built-ins only) so it runs directly with Node's TypeScript support.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';

export const FIXTURE_VARIANTS = [
  'valid',
  'invalid-json',
  'missing-required',
  'unsupported-protocol-version',
  'foreign-interface',
] as const;
export type FixtureVariant = (typeof FIXTURE_VARIANTS)[number];

export const CARD_PATH = '/.well-known/agent-card.json';

/** The card for `origin` (for example `http://localhost:4100`) in the given variant. */
export function fixtureCard(origin: string, variant: FixtureVariant): string {
  const card: Record<string, unknown> = {
    name: 'AEN Local Fixture Agent',
    description:
      'Local A2A fixture agent for Registry walkthroughs (Simulated, not a real service).',
    version: '1.0.0',
    supportedInterfaces: [
      { url: `${origin}/a2a/jsonrpc`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
      { url: `${origin}/a2a/grpc`, protocolBinding: 'GRPC', protocolVersion: '1.0' },
      { url: `${origin}/a2a/rest`, protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' },
    ],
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
      { id: 'price-quote', name: 'Price quote', description: 'Quote a price', tags: ['pricing'] },
    ],
  };
  switch (variant) {
    case 'valid':
      return JSON.stringify(card);
    case 'invalid-json':
      return '{"name": "broken card",';
    case 'missing-required': {
      const rest = { ...card };
      delete rest['name'];
      delete rest['supportedInterfaces'];
      return JSON.stringify(rest);
    }
    case 'unsupported-protocol-version':
      return JSON.stringify({
        ...card,
        supportedInterfaces: [
          { url: `${origin}/a2a/jsonrpc`, protocolBinding: 'JSONRPC', protocolVersion: '0.3' },
        ],
      });
    case 'foreign-interface':
      return JSON.stringify({
        ...card,
        supportedInterfaces: [
          {
            url: 'http://other-host.invalid/a2a/jsonrpc',
            protocolBinding: 'JSONRPC',
            protocolVersion: '1.0',
          },
        ],
      });
  }
}

export interface FixtureAgent {
  readonly port: number;
  readonly origin: string;
  close(): Promise<void>;
}

function listen(server: http.Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

/**
 * Starts the fixture agent on the loopback interface only: 127.0.0.1 and, where IPv6 is available,
 * ::1 on the same port. `localhost` may resolve to either address first, and the Registry pins the
 * first address it resolves, so the agent answers on both (port 0 picks a free port).
 */
export async function startFixtureAgent(
  options: { port?: number; variant?: FixtureVariant } = {},
): Promise<FixtureAgent> {
  const variant = options.variant ?? 'valid';
  let port = options.port ?? 0;
  const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    if (req.method !== 'GET' || req.url !== CARD_PATH) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    // The card names the origin the client used, so interfaces match the registered origin.
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(fixtureCard(`http://localhost:${port}`, variant));
  };
  for (let attempt = 0; ; attempt++) {
    const v4 = http.createServer(handler);
    await listen(v4, port, '127.0.0.1');
    port = (v4.address() as AddressInfo).port;
    const v6 = http.createServer(handler);
    try {
      await listen(v6, port, '::1');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT') {
        return handle([v4], port); // no IPv6 loopback on this machine
      }
      await closeAll([v4]);
      // A random port can be taken on ::1 only; pick another one (a fixed port is reported as is).
      if (code === 'EADDRINUSE' && options.port === undefined && attempt < 5) {
        port = 0;
        continue;
      }
      throw error;
    }
    return handle([v4, v6], port);
  }
}

function closeAll(servers: readonly http.Server[]): Promise<void> {
  return Promise.all(
    servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  ).then(() => undefined);
}

function handle(servers: readonly http.Server[], port: number): FixtureAgent {
  return { port, origin: `http://localhost:${port}`, close: () => closeAll(servers) };
}

function parseArgs(argv: readonly string[]): { port: number; variant: FixtureVariant } {
  let port = 4100;
  let variant: FixtureVariant = 'valid';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === '--port' && value !== undefined) {
      port = Number(value);
      i++;
    } else if (
      arg === '--variant' &&
      value !== undefined &&
      (FIXTURE_VARIANTS as readonly string[]).includes(value)
    ) {
      variant = value as FixtureVariant;
      i++;
    } else {
      throw new Error(
        `Usage: node tools/fixtureAgent.ts [--port <1-65535>] [--variant ${FIXTURE_VARIANTS.join('|')}]`,
      );
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('--port must be 1-65535');
  return { port, variant };
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const { port, variant } = parseArgs(process.argv.slice(2));
  void startFixtureAgent({ port, variant }).then((agent) => {
    process.stdout.write(`Fixture agent (${variant}) serving ${agent.origin}${CARD_PATH}\n`);
    const stop = (): void => void agent.close().then(() => process.exit(0));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}
