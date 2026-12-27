// SPDX-License-Identifier: Apache-2.0
// Feature 002 T009: additive JSON request through the reviewed pinned connector (FR-013, D-014, D-025,
// D-038). The same SSRF controls as the Agent Card fetch: resolve once and pin, verify the connected
// peer, no redirects, strict address policy, loopback-only plain HTTP, bounded time and size. Unlike the
// card fetch, non-redirect HTTP statuses are returned to the caller (an A2A server answers 401/403).
import type http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLoopbackOnlyPolicy,
  createProductionAddressPolicy,
} from '../../src/egress/addressPolicy.js';
import { EgressError } from '../../src/egress/errors.js';
import { DEFAULT_FETCH_LIMITS } from '../../src/egress/fetchAgentCard.js';
import { pinnedRequest, type PinnedRequestOptions } from '../../src/egress/pinnedRequest.js';
import {
  jsonResponse,
  startHttpFixture,
  startHttpsFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { generateCertificate, type TestCertificate } from '../support/tls.js';
import { TestResolver } from '../support/testResolver.js';

const HOST = 'market.shop-demo.net';
const loopback = [{ address: '127.0.0.1', family: 4 as const }];
let cert: TestCertificate;
let tls: FixtureServer;
let plain: FixtureServer;
const received: { method: string; path: string; body: string; auth: string | undefined }[] = [];

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

beforeAll(async () => {
  cert = generateCertificate([HOST]);
  const handler = async (req: http.IncomingMessage) => {
    const body = await readBody(req);
    received.push({
      method: req.method ?? '',
      path: req.url ?? '',
      body,
      auth: req.headers.authorization,
    });
    if (req.url === '/redirect') return { status: 302, headers: { location: 'http://127.0.0.1/' } };
    if (req.url === '/unauthorized') {
      return {
        status: 401,
        headers: { 'content-type': 'application/problem+json', 'www-authenticate': 'Bearer' },
        body: JSON.stringify({ title: 'Unauthorized', status: 401 }),
      };
    }
    if (req.url === '/big') return jsonResponse({ pad: 'x'.repeat(4096) });
    if (req.url === '/slow') return { ...jsonResponse({ ok: true }), delayMs: 1_500 };
    if (req.url === '/html')
      return { status: 200, headers: { 'content-type': 'text/html' }, body: '<p>' };
    return jsonResponse({
      echo: body === '' ? null : (JSON.parse(body) as unknown),
      method: req.method,
    });
  };
  tls = await startHttpsFixture(cert, handler);
  plain = await startHttpFixture(handler);
});

afterAll(async () => {
  await tls?.close();
  await plain?.close();
});

function httpsOptions(resolver: TestResolver, limits = {}): PinnedRequestOptions {
  return {
    scheme: 'https',
    resolve: (h) => resolver.lookupAll(h),
    policy: createLoopbackOnlyPolicy(), // test seam: lets the loopback fixture stand in for a host
    forbiddenCode: 'DESTINATION_FORBIDDEN',
    limits: { ...DEFAULT_FETCH_LIMITS, ...limits },
    ca: cert.cert,
    connectPortOverride: tls.port,
  };
}

function loopbackHttpOptions(resolver: TestResolver): PinnedRequestOptions {
  return {
    scheme: 'http',
    resolve: (h) => resolver.lookupAll(h),
    policy: createLoopbackOnlyPolicy(),
    forbiddenCode: 'LOCALHOST_NOT_LOOPBACK',
    limits: DEFAULT_FETCH_LIMITS,
  };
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

describe('pinnedRequest (additive JSON request)', () => {
  it('POSTs JSON over verified TLS to the pinned address and returns status and body', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback);
    const res = await pinnedRequest(
      {
        url: `https://${HOST}/a2a/jsonrpc`,
        method: 'POST',
        headers: { authorization: 'Bearer test-token', 'a2a-version': '1.0' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage' }),
      },
      httpsOptions(r),
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body.toString('utf8'))).toEqual({
      echo: { jsonrpc: '2.0', id: 1, method: 'SendMessage' },
      method: 'POST',
    });
    const last = received.at(-1);
    expect(last).toMatchObject({ method: 'POST', path: '/a2a/jsonrpc', auth: 'Bearer test-token' });
    expect(r.calls.filter((c) => c.name === HOST)).toHaveLength(1); // resolved exactly once
  });

  it('supports GET for JSON resources (Registry API, JWKS)', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback);
    const res = await pinnedRequest(
      { url: `https://${HOST}/.well-known/jwks.json`, method: 'GET' },
      httpsOptions(r),
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body.toString('utf8'))).toMatchObject({ method: 'GET' });
  });

  it('returns non-redirect error statuses to the caller instead of throwing', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback);
    const res = await pinnedRequest(
      { url: `https://${HOST}/unauthorized`, method: 'POST', body: '{}' },
      httpsOptions(r),
    );
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
  });

  it('never follows redirects', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback);
    expect(
      await codeOf(
        pinnedRequest({ url: `https://${HOST}/redirect`, method: 'GET' }, httpsOptions(r)),
      ),
    ).toBe('REDIRECT_NOT_ALLOWED');
  });

  it('refuses forbidden destinations under the production policy without connecting', async () => {
    const before = tls.hits.length;
    for (const answer of [
      [{ address: '10.0.0.5', family: 4 as const }],
      [{ address: '169.254.169.254', family: 4 as const }],
      [
        { address: '8.8.8.8', family: 4 as const },
        { address: '127.0.0.1', family: 4 as const },
      ],
      [{ address: '::ffff:127.0.0.1', family: 6 as const }],
      [{ address: '64:ff9b::a00:1', family: 6 as const }],
    ]) {
      const r = new TestResolver().setAddresses(HOST, answer);
      const options = { ...httpsOptions(r), policy: createProductionAddressPolicy() };
      expect(
        await codeOf(pinnedRequest({ url: `https://${HOST}/x`, method: 'GET' }, options)),
      ).toBe('DESTINATION_FORBIDDEN');
    }
    expect(tls.hits.length).toBe(before);
  });

  it('resolves once and stays pinned when a later lookup would rebind', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback, [{ address: '10.0.0.9', family: 4 }]);
    const res = await pinnedRequest({ url: `https://${HOST}/x`, method: 'GET' }, httpsOptions(r));
    expect(res.statusCode).toBe(200);
    expect(r.calls.filter((c) => c.name === HOST)).toHaveLength(1);
  });

  it('refuses a URL whose scheme does not match the configured scheme', async () => {
    const r = new TestResolver().setAddresses(HOST, loopback);
    expect(
      await codeOf(pinnedRequest({ url: `http://${HOST}/x`, method: 'GET' }, httpsOptions(r))),
    ).toBe('DESTINATION_FORBIDDEN');
  });

  it('allows plain HTTP only to loopback addresses (local profile)', async () => {
    const ok = new TestResolver().setAddresses('localhost', loopback);
    const res = await pinnedRequest(
      { url: `http://localhost:${plain.port}/rpc`, method: 'POST', body: '{"a":1}' },
      loopbackHttpOptions(ok),
    );
    expect(res.statusCode).toBe(200);
    const ip = await pinnedRequest(
      { url: `http://127.0.0.1:${plain.port}/rpc`, method: 'GET' },
      loopbackHttpOptions(new TestResolver()),
    );
    expect(ip.statusCode).toBe(200);
    const bad = new TestResolver().setAddresses('localhost', [
      { address: '192.168.1.10', family: 4 },
    ]);
    expect(
      await codeOf(
        pinnedRequest(
          { url: `http://localhost:${plain.port}/rpc`, method: 'GET' },
          loopbackHttpOptions(bad),
        ),
      ),
    ).toBe('LOCALHOST_NOT_LOOPBACK');
  });

  it('enforces size, time and content-type limits', async () => {
    const r = () => new TestResolver().setAddresses(HOST, loopback);
    expect(
      await codeOf(
        pinnedRequest(
          { url: `https://${HOST}/big`, method: 'GET' },
          httpsOptions(r(), { maxBodyBytes: 1024 }),
        ),
      ),
    ).toBe('RESPONSE_TOO_LARGE');
    expect(
      await codeOf(
        pinnedRequest(
          { url: `https://${HOST}/slow`, method: 'GET' },
          httpsOptions(r(), { headersTimeoutMs: 300, totalTimeoutMs: 600 }),
        ),
      ),
    ).toBe('TIMEOUT');
    expect(
      await codeOf(
        pinnedRequest({ url: `https://${HOST}/html`, method: 'GET' }, httpsOptions(r())),
      ),
    ).toBe('CONTENT_TYPE_INVALID');
  });
});
