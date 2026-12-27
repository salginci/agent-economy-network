// SPDX-License-Identifier: Apache-2.0
// T046: production egress security (FR-006, R-05, D-014). Uses a local TLS fixture, a scripted
// resolver and the test-only policy/port/CA seams to stand in for public hosts. The strict default
// policy is exercised by the "forbidden destination" cases.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLoopbackOnlyPolicy } from '../../src/egress/addressPolicy.js';
import { EgressError } from '../../src/egress/errors.js';
import { createProductionFetcher } from '../../src/egress/productionFetcher.js';
import { createTestHttpsFetcher } from '../support/testFetchers.js';
import {
  buildCard,
  jsonResponse,
  startHttpsFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { generateCertificate, type TestCertificate } from '../support/tls.js';
import { TestResolver } from '../support/testResolver.js';

const HOST = 'agent-a.shop-demo.net';
const ORIGIN = `https://${HOST}`;
let cert: TestCertificate;
let server: FixtureServer;
let redirectTarget: FixtureServer;

beforeAll(async () => {
  cert = generateCertificate([HOST, 'agent-b.shop-demo.net']);
  server = await startHttpsFixture(cert, () => jsonResponse(buildCard(ORIGIN)));
  redirectTarget = await startHttpsFixture(cert, () => jsonResponse(buildCard(ORIGIN)));
});

afterAll(async () => {
  await server?.close();
  await redirectTarget?.close();
});

/** A fetcher that may reach the loopback fixture (test seam), with the given resolver. */
function fixtureFetcher(resolver: TestResolver, limits = {}) {
  return createTestHttpsFetcher({
    resolve: (h) => resolver.lookupAll(h),
    addressPolicy: createLoopbackOnlyPolicy(),
    ca: cert.cert,
    connectPortOverride: server.port,
    limits,
  });
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof EgressError))
    throw new Error(`expected EgressError, got ${String(error)}`);
  return error.code;
}

const loopback = [{ address: '127.0.0.1', family: 4 as const }];

describe('production egress', () => {
  it('fetches the Agent Card over verified TLS from the pinned address', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback);
    const card = await fixtureFetcher(r).fetch({ canonicalOrigin: ORIGIN, host: HOST });
    expect(JSON.parse(card.body.toString())).toMatchObject({ name: 'Fixture Market Agent' });
    expect(server.hits.at(-1)).toEqual({ host: HOST, path: '/.well-known/agent-card.json' });
  });

  it.each([
    ['private 10/8', '10.1.2.3'],
    ['cloud metadata', '169.254.169.254'],
    ['loopback', '127.0.0.1'],
    ['IPv6 unique local', 'fd00:ec2::254'],
    ['IPv4-mapped IPv6', '::ffff:10.0.0.1'],
    ['NAT64', '64:ff9b::a00:1'],
    ['6to4', '2002:a00:1::1'],
    ['Teredo', '2001::a00:1'],
    ['multicast', '224.0.0.1'],
  ])(
    'refuses %s with DESTINATION_FORBIDDEN under the strict default policy, before connecting',
    async (_label, address) => {
      const hitsBefore = server.hits.length;
      const r = new TestResolver().setAddresses(HOST, [
        { address, family: address.includes(':') ? 6 : 4 },
      ]);
      const fetcher = createProductionFetcher({ resolve: (h) => r.lookupAll(h) });
      expect(await codeOf(fetcher.fetch({ canonicalOrigin: ORIGIN, host: HOST }))).toBe(
        'DESTINATION_FORBIDDEN',
      );
      expect(server.hits.length).toBe(hitsBefore);
    },
  );

  it('fails closed on a mixed public/private answer', async () => {
    const r = new TestResolver().setAddresses(HOST, [
      { address: '93.184.215.14', family: 4 },
      { address: '10.0.0.7', family: 4 },
    ]);
    const fetcher = createProductionFetcher({ resolve: (h) => r.lookupAll(h) });
    expect(await codeOf(fetcher.fetch({ canonicalOrigin: ORIGIN, host: HOST }))).toBe(
      'DESTINATION_FORBIDDEN',
    );
  });

  it('resolves exactly once and stays pinned when a later lookup would rebind', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback, [
      { address: '10.0.0.66', family: 4 },
    ]);
    await fixtureFetcher(r).fetch({ canonicalOrigin: ORIGIN, host: HOST });
    expect(r.lookupCount(HOST)).toBe(1);
  });

  it.each([[301], [302], [307], [308]])(
    'refuses a %s redirect without contacting the target',
    async (status) => {
      server.setHandler(() => ({
        status,
        headers: { location: `https://agent-b.shop-demo.net:${redirectTarget.port}/card` },
      }));
      try {
        const targetHits = redirectTarget.hits.length;
        const r = new TestResolver()
          .setAddresses(HOST, loopback)
          .setAddresses('agent-b.shop-demo.net', loopback);
        expect(await codeOf(fixtureFetcher(r).fetch({ canonicalOrigin: ORIGIN, host: HOST }))).toBe(
          'REDIRECT_NOT_ALLOWED',
        );
        expect(redirectTarget.hits.length).toBe(targetHits);
      } finally {
        server.setHandler(() => jsonResponse(buildCard(ORIGIN)));
      }
    },
  );

  it('maps non-200 statuses, wrong content types, oversized bodies and slow servers to bounded codes', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback);
    const cases: [() => unknown, string, object?][] = [
      [() => jsonResponse({ error: 'x' }, 500), 'HTTP_STATUS_NOT_OK'],
      [() => jsonResponse({}, 404), 'HTTP_STATUS_NOT_OK'],
      [
        () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: '<html></html>' }),
        'CONTENT_TYPE_INVALID',
      ],
      [
        () => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.alloc(256 * 1024 + 1, 0x20),
        }),
        'RESPONSE_TOO_LARGE',
      ],
      [
        () => ({ ...jsonResponse(buildCard(ORIGIN)), delayMs: 1000 }),
        'TIMEOUT',
        { headersTimeoutMs: 200, totalTimeoutMs: 400 },
      ],
    ];
    try {
      for (const [handler, expected, limits] of cases) {
        server.setHandler(handler as never);
        expect(
          await codeOf(fixtureFetcher(r, limits).fetch({ canonicalOrigin: ORIGIN, host: HOST })),
          expected,
        ).toBe(expected);
      }
    } finally {
      server.setHandler(() => jsonResponse(buildCard(ORIGIN)));
    }
  });

  it('accepts +json media types', async () => {
    server.setHandler(() => ({
      status: 200,
      headers: { 'content-type': 'application/a2a+json; charset=utf-8' },
      body: JSON.stringify(buildCard(ORIGIN)),
    }));
    try {
      const r = new TestResolver().setAddresses(HOST, loopback);
      await expect(
        fixtureFetcher(r).fetch({ canonicalOrigin: ORIGIN, host: HOST }),
      ).resolves.toBeDefined();
    } finally {
      server.setHandler(() => jsonResponse(buildCard(ORIGIN)));
    }
  });

  it('fails TLS for a certificate that does not match the host, or an untrusted certificate', async () => {
    const other = 'wrong-host.shop-demo.net';
    const r = new TestResolver().setAddresses(other, loopback).setAddresses(HOST, loopback);
    expect(
      await codeOf(fixtureFetcher(r).fetch({ canonicalOrigin: `https://${other}`, host: other })),
    ).toBe('TLS_FAILED');
    const untrusted = createTestHttpsFetcher({
      resolve: (h) => r.lookupAll(h),
      addressPolicy: createLoopbackOnlyPolicy(),
      connectPortOverride: server.port,
    });
    expect(await codeOf(untrusted.fetch({ canonicalOrigin: ORIGIN, host: HOST }))).toBe(
      'TLS_FAILED',
    );
  });

  it('ignores proxy environment variables', async () => {
    const saved = {
      HTTPS_PROXY: process.env['HTTPS_PROXY'],
      HTTP_PROXY: process.env['HTTP_PROXY'],
    };
    process.env['HTTPS_PROXY'] = 'http://127.0.0.1:9';
    process.env['HTTP_PROXY'] = 'http://127.0.0.1:9';
    try {
      const r = new TestResolver().setAddresses(HOST, loopback);
      await expect(
        fixtureFetcher(r).fetch({ canonicalOrigin: ORIGIN, host: HOST }),
      ).resolves.toBeDefined();
    } finally {
      if (saved.HTTPS_PROXY === undefined) delete process.env['HTTPS_PROXY'];
      else process.env['HTTPS_PROXY'] = saved.HTTPS_PROXY;
      if (saved.HTTP_PROXY === undefined) delete process.env['HTTP_PROXY'];
      else process.env['HTTP_PROXY'] = saved.HTTP_PROXY;
    }
  });

  it('reports CONNECT_FAILED when the host does not resolve or nothing listens', async () => {
    const r = new TestResolver();
    expect(await codeOf(fixtureFetcher(r).fetch({ canonicalOrigin: ORIGIN, host: HOST }))).toBe(
      'CONNECT_FAILED',
    );
    const closed = createTestHttpsFetcher({
      resolve: () => Promise.resolve(loopback),
      addressPolicy: createLoopbackOnlyPolicy(),
      ca: cert.cert,
      connectPortOverride: 1,
    });
    expect(await codeOf(closed.fetch({ canonicalOrigin: ORIGIN, host: HOST }))).toBe(
      'CONNECT_FAILED',
    );
  });

  it('the production factory ignores override-like options and keeps the strict policy (D-026)', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback);
    const sneaky = {
      resolve: (h: string) => r.lookupAll(h),
      addressPolicy: createLoopbackOnlyPolicy(),
      ca: cert.cert,
      connectPortOverride: server.port,
    };
    const fetcher = createProductionFetcher(sneaky as never);
    const hits = server.hits.length;
    expect(await codeOf(fetcher.fetch({ canonicalOrigin: ORIGIN, host: HOST }))).toBe(
      'DESTINATION_FORBIDDEN',
    );
    expect(server.hits.length).toBe(hits);
  });

  it('refuses http origins', async () => {
    const fetcher = createTestHttpsFetcher({
      resolve: () => Promise.resolve(loopback),
      addressPolicy: createLoopbackOnlyPolicy(),
    });
    expect(await codeOf(fetcher.fetch({ canonicalOrigin: `http://${HOST}`, host: HOST }))).toBe(
      'DESTINATION_FORBIDDEN',
    );
  });
});
