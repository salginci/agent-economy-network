// T032 (US5): the local token issuer (FR-010b, C-012, D-036, D-044; contracts/token-issuer.openapi.yaml).
// Ownership is decided only by the Registry's owner lookup with the forwarded credential; the audience
// must be ACTIVE; tokens are ES256 with exp = iat + 300 s; the private key lives only in memory.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateSigningKey } from '../../src/issuer/keys.js';
import { createIssuerRuntime } from '../../src/issuer/runtime.js';
import { loadConfig } from '../../src/shared/config.js';
import { startHarness, type Harness } from '../support/harness.js';
import { captureLogger } from '../support/logCapture.js';
import { freePort } from '../support/processes.js';
import { loadContract } from '../support/openapi.js';

let h: Harness;
const bodies: string[] = [];
const contract = loadContract('token-issuer.openapi.yaml');

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => h?.close());

async function issue(
  body: unknown,
  authorization?: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${h.issuerUrl}/v1/agent-tokens`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authorization !== undefined ? { authorization } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  bodies.push(text);
  const json = JSON.parse(text) as Record<string, unknown>;
  contract.check('issueAgentToken', res.status, json); // every response matches the OpenAPI contract
  return { status: res.status, json };
}

describe('token issuance', () => {
  it('issues a token for the owner’s own ACTIVE agent and an ACTIVE audience', async () => {
    const before = h.egress.length;
    const r = await issue(
      { agentId: h.personal.agentId, audienceAgentId: h.market.agentId },
      await h.ownerCredential(h.personal.ownerSubject),
    );
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ tokenType: 'Bearer' });
    expect(Object.keys(r.json).sort()).toEqual(['expiresAt', 'token', 'tokenType']);
    // The issuer consulted the Registry: owner lookup, then the audience's public profile.
    expect(
      h.egress
        .slice(before)
        .map((e) => `${e.source} ${e.method} ${e.url.replace(h.registryUrl, '')}`),
    ).toEqual([
      `issuer GET /v1/owners/me/agents/${h.personal.agentId}`,
      `issuer GET /v1/agents/${h.market.agentId}`,
    ]);
  });

  it('signs ES256 with the configured issuer URL and a 300 s lifetime', async () => {
    const r = await issue(
      { agentId: h.personal.agentId, audienceAgentId: h.market.agentId },
      await h.ownerCredential(h.personal.ownerSubject),
    );
    const token = r.json['token'] as string;
    const header = decodeProtectedHeader(token);
    const claims = decodeJwt(token);
    expect(header).toMatchObject({ alg: 'ES256', typ: 'JWT' });
    expect(typeof header.kid).toBe('string');
    expect(claims.iss).toBe(h.issuerUrl);
    expect(claims.sub).toBe(h.personal.agentId);
    expect(claims.aud).toBe(h.market.agentId);
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(300);
    expect(claims.nbf).toBe(claims.iat);
    expect(claims.jti).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(new Date(r.json['expiresAt'] as string).getTime()).toBe((claims.exp ?? 0) * 1000);
    const again = await issue(
      { agentId: h.personal.agentId, audienceAgentId: h.market.agentId },
      await h.ownerCredential(h.personal.ownerSubject),
    );
    expect(decodeJwt(again.json['token'] as string).jti).not.toBe(claims.jti);
  });
});

describe('refusals', () => {
  it('returns one identical 403 for another owner’s, unknown or non-ACTIVE agents and non-ACTIVE audiences', async () => {
    const personalOwner = await h.ownerCredential(h.personal.ownerSubject);
    const pending = await h.registry.register('http://localhost:9', h.personal.ownerSubject); // never verified
    const unknown = '0193f4e0-0000-7000-8000-0000000000ff';
    const cases = [
      // another owner's agent
      await issue(
        { agentId: h.personal.agentId, audienceAgentId: h.market.agentId },
        await h.ownerCredential(h.market.ownerSubject),
      ),
      // unknown agent
      await issue({ agentId: unknown, audienceAgentId: h.market.agentId }, personalOwner),
      // the owner's own agent, but not ACTIVE
      await issue({ agentId: pending.agentId, audienceAgentId: h.market.agentId }, personalOwner),
      // non-ACTIVE audience
      await issue({ agentId: h.personal.agentId, audienceAgentId: pending.agentId }, personalOwner),
      // unknown audience
      await issue({ agentId: h.personal.agentId, audienceAgentId: unknown }, personalOwner),
    ];
    for (const c of cases) expect(c.status).toBe(403);
    const first = JSON.stringify(cases[0]?.json);
    for (const c of cases) expect(JSON.stringify(c.json)).toBe(first);
    expect(cases[0]?.json).toMatchObject({ status: 403, code: 'TOKEN_NOT_ISSUED' });
  });

  it('returns 401 for a missing or invalid owner credential', async () => {
    const body = { agentId: h.personal.agentId, audienceAgentId: h.market.agentId };
    const missing = await issue(body);
    const invalid = await issue(body, 'Bearer not-a-valid-owner-token');
    for (const r of [missing, invalid])
      expect(r).toMatchObject({ status: 401, json: { status: 401, code: 'UNAUTHENTICATED' } });
    expect(JSON.stringify(missing.json)).toBe(JSON.stringify(invalid.json));
  });

  it('refuses agentId equal to audienceAgentId and invalid bodies with 400', async () => {
    const owner = await h.ownerCredential(h.personal.ownerSubject);
    expect(
      (await issue({ agentId: h.personal.agentId, audienceAgentId: h.personal.agentId }, owner))
        .status,
    ).toBe(400);
    for (const body of [
      {},
      { agentId: 'x', audienceAgentId: h.market.agentId },
      { agentId: h.personal.agentId, audienceAgentId: h.market.agentId, ownerId: 'owner-1' },
      '{not json',
    ]) {
      const r = await issue(body, owner);
      expect(r).toMatchObject({ status: 400, json: { code: 'VALIDATION_FAILED' } });
    }
  });

  it('returns 503 when the Registry is unavailable', async () => {
    const port = await freePort();
    const deadRegistry = `http://localhost:${await freePort()}`;
    const config = loadConfig('issuer', {
      argv: [
        '--config',
        h.writeConfig('issuer-dead.env', {
          AEN_ENVIRONMENT_PROFILE: 'test',
          AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
          AEN_REGISTRY_URL: deadRegistry,
          AEN_AGENT_TOKEN_ISSUER_URL: `http://localhost:${port}`,
          AEN_HTTP_PORT: String(port),
        }),
      ],
      shellEnv: {},
    });
    const runtime = await createIssuerRuntime(config, { logger: captureLogger().logger });
    await runtime.listen();
    try {
      const res = await fetch(`http://localhost:${port}/v1/agent-tokens`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: await h.ownerCredential(h.personal.ownerSubject),
        },
        body: JSON.stringify({ agentId: h.personal.agentId, audienceAgentId: h.market.agentId }),
      });
      expect(res.status).toBe(503);
      const json = await res.json();
      contract.check('issueAgentToken', 503, json);
      expect(json).toMatchObject({ code: 'REGISTRY_UNAVAILABLE' });
    } finally {
      await runtime.close();
    }
  });
});

describe('keys', () => {
  it('exposes only public keys in the JWKS', async () => {
    const res = await fetch(`${h.issuerUrl}/.well-known/jwks.json`);
    const jwks = (await res.json()) as { keys: Record<string, unknown>[] };
    contract.check('getJwks', 200, jwks);
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' });
    expect(Object.keys(jwks.keys[0] as object).sort()).toEqual([
      'alg',
      'crv',
      'kid',
      'kty',
      'use',
      'x',
      'y',
    ]);
  });

  it('generates a non-extractable private key in memory', async () => {
    const key = await generateSigningKey();
    expect(key.privateKey.extractable).toBe(false);
    expect(key.publicJwk).not.toHaveProperty('d');
  });

  it('never writes or logs the private key, and never logs tokens or owner credentials', () => {
    const logs = h.issuer?.logs.text() ?? '';
    expect(logs.length).toBeGreaterThan(0);
    for (const text of [logs, ...bodies]) {
      expect(text).not.toMatch(/"d"\s*:/);
      expect(text).not.toMatch(/PRIVATE KEY/);
    }
    expect(logs).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./); // no JWS in logs
    expect(logs).not.toMatch(/Bearer\s+\S/);
    // The issuer writes no files: the harness directory holds only configs and agent stores.
    const files = readdirSync(h.dir).filter((f) => statSync(path.join(h.dir, f)).isFile());
    for (const f of files) {
      expect(f).toMatch(/\.env$|\.sqlite(-wal|-shm)?$/);
      if (f.endsWith('.env'))
        expect(readFileSync(path.join(h.dir, f), 'utf8')).not.toMatch(/PRIVATE KEY|"d"\s*:/);
    }
  });

  it('has no code path that issues a token without the Registry owner check', () => {
    const dir = path.resolve(import.meta.dirname, '../../src/issuer');
    const source = readdirSync(dir)
      .map((f) => readFileSync(path.join(dir, f), 'utf8'))
      .join('\n');
    expect(source).not.toMatch(/mock|AEN_AUTH_|bypass|skipOwner/i);
    expect(source).toMatch(/getOwnedAgent/);
  });
});
