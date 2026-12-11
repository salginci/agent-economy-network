// T034 (US5): deterministic key rotation and token expiry for the Market Agent's verifier (D-036, R-2).
// A controlled clock (fake Date only; real timers and sockets) and a loopback JWKS server that can
// rotate keys and fail on demand. The verifier relies on jose 6.3.1's built-in remote JWKS (caching,
// cooldownDuration 5000, unknown-kid refresh) with no custom refresh logic.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  JWKS_COOLDOWN_MS,
  createJwksFetch,
  createTokenVerifier,
  type TokenVerifier,
} from '../../src/market/auth.js';
import { createEgress } from '../../src/shared/egress.js';

const AUDIENCE = '0193f4e0-0000-7000-8000-0000000000a1';
const SUBJECT = '0193f4e0-0000-7000-8000-0000000000b2';

interface TestKey {
  kid: string;
  privateKey: CryptoKey;
  jwk: JWK;
}

async function newKey(): Promise<TestKey> {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const pub = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(pub);
  return { kid, privateKey, jwk: { ...pub, kid, alg: 'ES256', use: 'sig' } };
}

let server: http.Server;
let issuer: string;
let current: TestKey;
let mode: 'ok' | 'error' | 'hang' = 'ok';
let jwksHits = 0;
const egressUrls: string[] = [];

beforeAll(async () => {
  current = await newKey();
  server = http.createServer((_req, res) => {
    jwksHits++;
    if (mode === 'hang') return;
    if (mode === 'error') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ keys: [current.jwk] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  issuer = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

let clock = Date.UTC(2026, 11, 10, 12, 0, 0);
beforeEach(() => {
  mode = 'ok';
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
});
afterEach(() => {
  clock = Date.now() + 3_600_000; // keep tests independent
  vi.useRealTimers();
});

function verifier(limits?: { headersTimeoutMs: number; totalTimeoutMs: number }): TokenVerifier {
  return createTokenVerifier({
    issuerUrl: issuer,
    audience: AUDIENCE,
    egress: createEgress({
      profile: 'test',
      localDevelopmentEnabled: true,
      onRequest: (_m, url) => egressUrls.push(url),
      ...(limits !== undefined ? { limits } : {}),
    }),
  });
}

async function sign(
  key: TestKey,
  overrides: { iat?: number; exp?: number; iss?: string; aud?: string } = {},
): Promise<string> {
  const iat = overrides.iat ?? Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: key.kid, typ: 'JWT' })
    .setIssuer(overrides.iss ?? issuer)
    .setSubject(SUBJECT)
    .setAudience(overrides.aud ?? AUDIENCE)
    .setIssuedAt(iat)
    .setNotBefore(iat)
    .setExpirationTime(overrides.exp ?? iat + 300)
    .setJti('0193f4e0-0000-7000-8000-0000000000c3')
    .sign(key.privateKey);
}

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe('SSRF-safe JWKS fetching', () => {
  it('fetches the JWKS only through the egress, only from the configured issuer', async () => {
    egressUrls.length = 0;
    const v = verifier();
    expect(await v.verify(await sign(current))).toEqual({ ok: true, subject: SUBJECT });
    expect(egressUrls).toEqual([`${issuer}/.well-known/jwks.json`]);
  });

  it('refuses any other URL in the custom fetch', async () => {
    const fetchJwks = createJwksFetch(
      `${issuer}/.well-known/jwks.json`,
      createEgress({ profile: 'test', localDevelopmentEnabled: true }),
    );
    await expect(fetchJwks('http://localhost:1/other.json', {})).rejects.toThrow();
    await expect(fetchJwks(`${issuer}/.well-known/jwks.json?x=1`, {})).rejects.toThrow();
  });

  it('uses the 5 s cooldown', () => {
    expect(JWKS_COOLDOWN_MS).toBe(5000);
  });
});

describe('key rotation (issuer restart)', () => {
  it('accepts a new-key token after the cooldown through the unknown-kid refresh', async () => {
    const v = verifier();
    const oldKey = current;
    expect((await v.verify(await sign(oldKey))).ok).toBe(true);
    current = await newKey(); // issuer restarted with a new key pair
    const newToken = await sign(current);
    const hits = jwksHits;
    // Within the cooldown the unknown kid is refused without a new fetch.
    expect(await v.verify(newToken)).toEqual({ ok: false, reason: 'TOKEN_KEY_UNKNOWN' });
    expect(jwksHits).toBe(hits);
    // An old-key token still verifies from the cached key (no revocation).
    expect((await v.verify(await sign(oldKey))).ok).toBe(true);
    advance(JWKS_COOLDOWN_MS + 1);
    expect(await v.verify(newToken)).toEqual({ ok: true, subject: SUBJECT });
    expect(jwksHits).toBe(hits + 1); // exactly one re-fetch
  });
});

describe('token expiry (lifetime 300 s, clock tolerance 60 s)', () => {
  it('verifies at exp and at exp + 59 s, and refuses at exp + 60 s and later', async () => {
    const v = verifier();
    const iat = Math.floor(Date.now() / 1000);
    const token = await sign(current, { iat, exp: iat + 300 });
    expect((await v.verify(token)).ok).toBe(true);
    vi.setSystemTime((iat + 300) * 1000);
    expect((await v.verify(token)).ok).toBe(true); // not refused immediately at exp
    vi.setSystemTime((iat + 300 + 59) * 1000);
    expect((await v.verify(token)).ok).toBe(true); // inside the tolerance
    vi.setSystemTime((iat + 300 + 60) * 1000);
    expect(await v.verify(token)).toEqual({ ok: false, reason: 'TOKEN_EXPIRED' }); // 360 s after issuance
    vi.setSystemTime((iat + 300 + 3600) * 1000);
    expect((await v.verify(token)).ok).toBe(false);
  });

  it('applies the same window to an old-key token after an issuer restart', async () => {
    const v = verifier();
    const oldKey = current;
    const iat = Math.floor(Date.now() / 1000);
    const token = await sign(oldKey, { iat, exp: iat + 300 });
    expect((await v.verify(token)).ok).toBe(true); // caches the old key
    current = await newKey();
    vi.setSystemTime((iat + 359) * 1000);
    expect((await v.verify(token)).ok).toBe(true); // from the cached old key, not revocation
    vi.setSystemTime((iat + 360) * 1000);
    expect(await v.verify(token)).toEqual({ ok: false, reason: 'TOKEN_EXPIRED' });
  });
});

describe('unknown kid and failed fetches', () => {
  it('refuses an unknown kid within the cooldown without fetching, and re-fetches once after it', async () => {
    const v = verifier();
    expect((await v.verify(await sign(current))).ok).toBe(true);
    const stranger = await newKey(); // never published
    const hits = jwksHits;
    expect(await v.verify(await sign(stranger))).toEqual({
      ok: false,
      reason: 'TOKEN_KEY_UNKNOWN',
    });
    expect(await v.verify(await sign(stranger))).toEqual({
      ok: false,
      reason: 'TOKEN_KEY_UNKNOWN',
    });
    expect(jwksHits).toBe(hits);
    advance(JWKS_COOLDOWN_MS + 1);
    expect(await v.verify(await sign(stranger))).toEqual({
      ok: false,
      reason: 'TOKEN_KEY_UNKNOWN',
    });
    expect(jwksHits).toBe(hits + 1);
  });

  it('refuses when the JWKS fetch fails with a server error, without retrying', async () => {
    const v = verifier();
    mode = 'error';
    const hits = jwksHits;
    expect(await v.verify(await sign(current))).toEqual({
      ok: false,
      reason: 'TOKEN_KEYS_UNAVAILABLE',
    });
    expect(jwksHits).toBe(hits + 1);
  });

  it('refuses when the JWKS fetch times out, within a bounded time', async () => {
    const v = verifier({ headersTimeoutMs: 300, totalTimeoutMs: 500 });
    mode = 'hang';
    const started = performance.now();
    expect(await v.verify(await sign(current))).toEqual({
      ok: false,
      reason: 'TOKEN_KEYS_UNAVAILABLE',
    });
    expect(performance.now() - started).toBeLessThan(6_000);
  });
});
