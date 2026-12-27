// SPDX-License-Identifier: Apache-2.0
// T025: Registry client (FR-001, FR-002, FR-005, FR-013, FR-028). The Registry is used for discovery
// and identity only; the base URL comes only from configuration; every call goes through the
// pinned egress; the owner credential is forwarded unchanged and never logged.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secret } from '../../src/shared/config.js';
import {
  createEgress,
  type Egress,
  type EgressRequest,
  type EgressResponse,
} from '../../src/shared/egress.js';
import { RegistryClient } from '../../src/shared/registryClient.js';
import { EgressError } from '@aen/registry/egress/errors';

const AGENT = '0193f4e0-0000-7000-8000-00000000000a';
const profile = {
  agentId: AGENT,
  origin: 'http://localhost:8081',
  agentCardUrl: 'http://localhost:8081/.well-known/agent-card.json',
  lastVerifiedAt: '2026-12-10T12:00:00.000Z',
  ownershipTruthLabel: 'SIMULATED',
  a2aProtocolVersion: '1.0.1',
  card: {
    name: 'n',
    description: 'd',
    version: '1',
    supportedInterfaces: [
      {
        url: 'http://localhost:8081/a2a/jsonrpc',
        protocolBinding: 'JSONRPC',
        protocolVersion: '1.0',
      },
    ],
    capabilities: {},
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills: [{ id: 'grocery-price-negotiation', name: 'g' }],
  },
};

type Handler = (req: EgressRequest) => { status: number; body?: unknown };

function fakeEgress(handler: Handler): Egress & { calls: EgressRequest[] } {
  const calls: EgressRequest[] = [];
  return {
    calls,
    request(input) {
      calls.push(input);
      const r = handler(input);
      const res: EgressResponse = {
        statusCode: r.status,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(r.body === undefined ? '' : JSON.stringify(r.body)),
      };
      return Promise.resolve(res);
    },
  };
}

const client = (egress: Egress) => new RegistryClient({ baseUrl: 'http://localhost:8080', egress });

describe('RegistryClient', () => {
  it('discovers by skillId', async () => {
    const e = fakeEgress(() => ({ status: 200, body: { data: [profile], nextCursor: null } }));
    const r = await client(e).discover('grocery-price-negotiation');
    expect(r).toEqual({ ok: true, value: [profile] });
    expect(e.calls[0]).toMatchObject({
      method: 'GET',
      url: 'http://localhost:8080/v1/agents?skillId=grocery-price-negotiation&limit=20',
    });
    expect(e.calls[0]?.headers?.authorization).toBeUndefined();
  });

  it('reads the public profile: 200 means ACTIVE, 404 means not ACTIVE', async () => {
    const active = await client(
      fakeEgress(() => ({ status: 200, body: profile })),
    ).getActiveProfile(AGENT);
    expect(active).toEqual({ ok: true, value: profile });
    const gone = await client(
      fakeEgress(() => ({ status: 404, body: { code: 'NOT_FOUND' } })),
    ).getActiveProfile(AGENT);
    expect(gone).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(
      await client(fakeEgress(() => ({ status: 200, body: profile }))).isActive(AGENT),
    ).toEqual({ ok: true, value: true });
    expect(await client(fakeEgress(() => ({ status: 404 }))).isActive(AGENT)).toEqual({
      ok: true,
      value: false,
    });
  });

  it('refuses a profile whose agentId does not match the request', async () => {
    const r = await client(
      fakeEgress(() => ({
        status: 200,
        body: { ...profile, agentId: '0193f4e0-0000-7000-8000-00000000000b' },
      })),
    ).getActiveProfile(AGENT);
    expect(r).toEqual({ ok: false, code: 'REGISTRY_INVALID_RESPONSE' });
  });

  it('forwards the owner credential unchanged to the owner lookup', async () => {
    const e = fakeEgress(() => ({
      status: 200,
      body: { agentId: AGENT, origin: 'http://localhost:8081', status: 'ACTIVE', createdAt: 'x' },
    }));
    const r = await client(e).getOwnedAgent(AGENT, new Secret('Bearer mock.owner-token'));
    expect(r).toMatchObject({ ok: true, value: { status: 'ACTIVE' } });
    expect(e.calls[0]).toMatchObject({
      method: 'GET',
      url: `http://localhost:8080/v1/owners/me/agents/${AGENT}`,
    });
    expect(e.calls[0]?.headers?.authorization).toBe('Bearer mock.owner-token');
    // A raw token without the scheme is sent as a Bearer credential.
    const e2 = fakeEgress(() => ({ status: 401 }));
    expect(await client(e2).getOwnedAgent(AGENT, new Secret('raw-token'))).toEqual({
      ok: false,
      code: 'UNAUTHORIZED',
    });
    expect(e2.calls[0]?.headers?.authorization).toBe('Bearer raw-token');
    expect(
      await client(fakeEgress(() => ({ status: 404 }))).getOwnedAgent(AGENT, new Secret('x')),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
  });

  it('maps 429 to REGISTRY_RATE_LIMITED and other failures to bounded codes', async () => {
    expect(await client(fakeEgress(() => ({ status: 429 }))).discover('s')).toEqual({
      ok: false,
      code: 'REGISTRY_RATE_LIMITED',
    });
    expect(await client(fakeEgress(() => ({ status: 429 }))).isActive(AGENT)).toEqual({
      ok: false,
      code: 'REGISTRY_RATE_LIMITED',
    });
    expect(await client(fakeEgress(() => ({ status: 500 }))).getActiveProfile(AGENT)).toEqual({
      ok: false,
      code: 'REGISTRY_UNAVAILABLE',
    });
    expect(
      await client(fakeEgress(() => ({ status: 200, body: 'not-a-page' }))).discover('s'),
    ).toEqual({ ok: false, code: 'REGISTRY_INVALID_RESPONSE' });
    const failing: Egress = { request: () => Promise.reject(new EgressError('TIMEOUT')) };
    expect(await client(failing).discover('s')).toEqual({
      ok: false,
      code: 'REGISTRY_UNAVAILABLE',
    });
  });

  it('refuses identifiers that are not canonical agent IDs (no path injection)', async () => {
    const e = fakeEgress(() => ({ status: 200, body: profile }));
    expect(await client(e).getActiveProfile('../owners/me')).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(e.calls).toHaveLength(0);
  });

  it('takes the base URL only from its configuration', () => {
    expect(
      () => new RegistryClient({ baseUrl: 'ftp://x', egress: fakeEgress(() => ({ status: 200 })) }),
    ).toThrow();
    expect(
      new RegistryClient({
        baseUrl: 'http://localhost:8080/',
        egress: fakeEgress(() => ({ status: 200 })),
      }).baseUrl,
    ).toBe('http://localhost:8080');
  });
});

describe('RegistryClient over the real pinned egress', () => {
  let server: http.Server;
  let port: number;
  const seen: { url: string; ua: string | undefined }[] = [];
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seen.push({ url: req.url ?? '', ua: req.headers['user-agent'] });
      if (req.url?.startsWith('/v1/agents/')) {
        res.writeHead(404, { 'content-type': 'application/problem+json' });
        res.end('{"code":"NOT_FOUND"}');
        return;
      }
      if (req.url?.startsWith('/slow')) return; // never answers
      res.writeHead(302, { location: 'http://localhost:1/' });
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('uses loopback http only in an enabled local/test profile and never follows redirects', async () => {
    const egress = createEgress({ profile: 'test', localDevelopmentEnabled: true });
    const c = new RegistryClient({ baseUrl: `http://localhost:${port}`, egress });
    expect(await c.isActive(AGENT)).toEqual({ ok: true, value: false });
    expect(await c.discover('x')).toEqual({ ok: false, code: 'REGISTRY_UNAVAILABLE' }); // 302 refused
    expect(seen.every((s) => s.ua === 'AEN-Agent/0.1.0')).toBe(true);
    const prod = createEgress({ profile: 'production', localDevelopmentEnabled: false });
    const before = seen.length;
    expect(
      await new RegistryClient({ baseUrl: `http://localhost:${port}`, egress: prod }).isActive(
        AGENT,
      ),
    ).toEqual({
      ok: false,
      code: 'REGISTRY_UNAVAILABLE',
    });
    expect(seen.length).toBe(before);
  });

  it('bounds the time of every call', async () => {
    const egress = createEgress({
      profile: 'test',
      localDevelopmentEnabled: true,
      limits: { headersTimeoutMs: 200, totalTimeoutMs: 300 },
    });
    const started = Date.now();
    const r = await egress
      .request({ method: 'GET', url: `http://localhost:${port}/slow` })
      .catch((e: unknown) => e);
    expect(r).toBeInstanceOf(EgressError);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
