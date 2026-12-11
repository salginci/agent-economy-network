// T036 (US5): Market Agent request authentication (FR-010–FR-012, SC-005). Every invalid credential is
// refused with an identical 401 (WWW-Authenticate: Bearer) and creates no negotiation state; a valid
// token whose subject is not ACTIVE gets 403; Registry ownership of an origin never authenticates.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMarketRuntime, type MarketRuntime } from '../../src/market/runtime.js';
import { loadConfig } from '../../src/shared/config.js';
import { NEGOTIATION_EXTENSION_URI } from '../../src/shared/negotiation/contract.js';
import { exportEvents } from '../../src/shared/events.js';
import { startHarness, type Harness } from '../support/harness.js';
import { captureLogger } from '../support/logCapture.js';
import { freePort } from '../support/processes.js';

let h: Harness;
let jwksServer: http.Server;
let testIssuer: string;
let key: { kid: string; privateKey: CryptoKey; jwk: JWK };
let controlled: MarketRuntime; // a second Market Agent instance that trusts the controlled issuer
let controlledUrl: string;

beforeAll(async () => {
  h = await startHarness();
  const pair = await generateKeyPair('ES256');
  const pub = await exportJWK(pair.publicKey);
  const kid = await calculateJwkThumbprint(pub);
  key = { kid, privateKey: pair.privateKey, jwk: { ...pub, kid, alg: 'ES256', use: 'sig' } };
  jwksServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ keys: [key.jwk] }));
  });
  await new Promise<void>((r) => jwksServer.listen(0, '127.0.0.1', r));
  testIssuer = `http://localhost:${(jwksServer.address() as AddressInfo).port}`;

  const port = await freePort();
  const config = loadConfig('market', {
    argv: [
      '--config',
      h.writeConfig('market-controlled.env', {
        AEN_ENVIRONMENT_PROFILE: 'test',
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
        AEN_REGISTRY_URL: h.registryUrl,
        AEN_AGENT_TOKEN_ISSUER_URL: testIssuer,
        AEN_HTTP_PORT: String(port),
        AEN_AGENT_ID: h.market.agentId,
        AEN_AGENT_ORIGIN: `http://localhost:${port}`,
        AEN_AGENT_STORE_PATH: path.join(h.dir, 'market-controlled.sqlite'),
        AEN_AGENT_NAME: 'Controlled market',
        AEN_AGENT_DESCRIPTION: 'Test-only',
        AEN_AGENT_VERSION: '0.1.0',
      }),
    ],
    shellEnv: {},
  });
  controlled = await createMarketRuntime(config, { logger: captureLogger().logger });
  await controlled.listen();
  controlledUrl = `http://localhost:${port}`;
});

afterAll(async () => {
  await controlled?.close();
  jwksServer?.closeAllConnections();
  await new Promise<void>((r) => jwksServer?.close(() => r()));
  await h?.close();
});

const rpcBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'GetTask', params: { id: 'x' } });

async function call(
  base: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string; auth: string | null }> {
  const res = await fetch(`${base}/a2a/jsonrpc`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'a2a-version': '1.0',
      'a2a-extensions': NEGOTIATION_EXTENSION_URI,
      ...headers,
    },
    body: rpcBody,
  });
  return { status: res.status, body: await res.text(), auth: res.headers.get('www-authenticate') };
}

async function signed(
  claims: { iss?: string; aud?: string; sub?: string; exp?: number; nbf?: number },
  alg: 'ES256' | 'HS256' = 'ES256',
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const builder = new SignJWT({})
    .setProtectedHeader({ alg, kid: key.kid, typ: 'JWT' })
    .setIssuer(claims.iss ?? testIssuer)
    .setAudience(claims.aud ?? h.market.agentId)
    .setSubject(claims.sub ?? h.personal.agentId)
    .setIssuedAt(now)
    .setNotBefore(claims.nbf ?? now)
    .setExpirationTime(claims.exp ?? now + 300)
    .setJti('0193f4e0-0000-7000-8000-0000000000d4');
  return alg === 'HS256'
    ? builder.sign(new TextEncoder().encode('a-shared-secret-that-must-not-work'))
    : builder.sign(key.privateKey);
}

function unsecured(): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ iss: testIssuer, aud: h.market.agentId, sub: h.personal.agentId, iat: now, exp: now + 300 })}.`;
}

const negotiationRows = (rt: MarketRuntime) =>
  (rt.store.db.prepare('SELECT COUNT(*) AS c FROM negotiation').get() as { c: number }).c;

describe('US-5.1: invalid credentials', () => {
  it('refuses every invalid token with an identical 401 and no negotiation state', async () => {
    const now = Math.floor(Date.now() / 1000);
    const good = await signed({});
    const tampered = `${good.slice(0, -4)}${good.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA'}`;
    const cases: Record<string, Record<string, string>> = {
      missing: {},
      'empty bearer': { authorization: 'Bearer' },
      'wrong scheme': { authorization: `Basic ${Buffer.from('a:b').toString('base64')}` },
      malformed: { authorization: 'Bearer not.a.jwt' },
      'bad signature': { authorization: `Bearer ${tampered}` },
      'wrong iss': { authorization: `Bearer ${await signed({ iss: 'http://localhost:1' })}` },
      'wrong aud': { authorization: `Bearer ${await signed({ aud: h.personal.agentId })}` },
      expired: { authorization: `Bearer ${await signed({ exp: now - 61 })}` },
      'not yet valid': { authorization: `Bearer ${await signed({ nbf: now + 120 })}` },
      'alg none': { authorization: `Bearer ${unsecured()}` },
      HS256: { authorization: `Bearer ${await signed({}, 'HS256')}` },
    };
    const results = await Promise.all(
      Object.entries(cases).map(
        async ([name, headers]) => [name, await call(controlledUrl, headers)] as const,
      ),
    );
    const reference = results[0]?.[1];
    for (const [name, r] of results) {
      expect(r.status, name).toBe(401);
      expect(r.auth, name).toBe('Bearer');
      expect(r.body, name).toBe(reference?.body);
    }
    expect(negotiationRows(controlled)).toBe(0);
    const reasons = exportEvents(controlled.store)
      .filter((e) => e.eventType === 'AUTH_REJECTED')
      .map((e) => e.summary['reason']);
    expect(new Set(reasons)).toEqual(
      new Set([
        'TOKEN_MISSING',
        'TOKEN_MALFORMED',
        'TOKEN_SIGNATURE_INVALID',
        'TOKEN_ISSUER_INVALID',
        'TOKEN_AUDIENCE_INVALID',
        'TOKEN_EXPIRED',
        'TOKEN_NOT_YET_VALID',
        'TOKEN_ALGORITHM_NOT_ALLOWED',
      ]),
    );
  });

  it('accepts a valid token from the trusted issuer', async () => {
    const r = await call(controlledUrl, { authorization: `Bearer ${await signed({})}` });
    expect(r.status).toBe(200);
    expect(exportEvents(controlled.store).some((e) => e.eventType === 'AUTH_ACCEPTED')).toBe(true);
  });
});

describe('US-5.2: caller not ACTIVE', () => {
  it('returns 403 for a valid token whose subject is not ACTIVE, with no state', async () => {
    const pending = await h.registry.register('http://localhost:7', 'someone-else');
    const r = await call(controlledUrl, {
      authorization: `Bearer ${await signed({ sub: pending.agentId })}`,
    });
    expect(r.status).toBe(403);
    expect(r.auth).toBeNull();
    expect(negotiationRows(controlled)).toBe(0);
    const failed = exportEvents(controlled.store).filter(
      (e) => e.eventType === 'ACTIVE_CHECK_FAILED',
    );
    expect(failed.at(-1)?.summary).toMatchObject({ callerAgentId: pending.agentId });
  });
});

describe('real issuer tokens', () => {
  async function issued(agentId: string, audienceAgentId: string, owner: string): Promise<string> {
    const res = await fetch(`${h.issuerUrl}/v1/agent-tokens`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: await h.ownerCredential(owner),
      },
      body: JSON.stringify({ agentId, audienceAgentId }),
    });
    return ((await res.json()) as { token: string }).token;
  }

  it('accepts an owner-issued token for this Market Agent', async () => {
    const token = await issued(h.personal.agentId, h.market.agentId, h.personal.ownerSubject);
    expect(
      (await call(`http://localhost:${h.market.port}`, { authorization: `Bearer ${token}` }))
        .status,
    ).toBe(200);
  });

  it('refuses a token issued for another audience', async () => {
    const token = await issued(h.market.agentId, h.personal.agentId, h.market.ownerSubject); // aud = Personal Agent
    const r = await call(`http://localhost:${h.market.port}`, { authorization: `Bearer ${token}` });
    expect(r.status).toBe(401);
  });

  it('never authenticates a request by origin alone (FR-011)', async () => {
    const r = await call(`http://localhost:${h.market.port}`, {
      origin: h.personal.origin,
      referer: `${h.personal.origin}/`,
    });
    expect(r.status).toBe(401);
  });
});
