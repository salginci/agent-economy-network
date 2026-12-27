// SPDX-License-Identifier: Apache-2.0
// Direct signed A2A requests at the Market Agent (D-054, D-064; D-055 specification §9). Every refusal
// is checked to leave business state untouched.
import http from 'node:http';
import { generateKeyPairSync, randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthenticator, REVOCATION_WINDOW_MS } from '../../src/market/auth.js';
import { exportEvents } from '../../src/shared/events.js';
import { createEgress } from '../../src/shared/egress.js';
import { RegistryClient } from '../../src/shared/registryClient.js';
import {
  SIGNED_REQUEST_EXTENSION_URI,
  signRequest,
} from '../../src/shared/signatures/httpSignature.js';
import {
  buyerCaller,
  callerFor,
  payloads,
  putProduct,
  sendMessage,
  signedHeaders,
  type Caller,
} from '../support/a2a.js';
import { activateSecondBuyer } from '../support/order.js';
import { startControlledMarket, type ControlledMarket } from '../support/controlledMarket.js';
import { startHarness, type Harness } from '../support/harness.js';
import { freePort } from '../support/processes.js';

let h: Harness;
let caller: Caller;
let market: ControlledMarket;
let registryDown: ControlledMarket;

beforeAll(async () => {
  h = await startHarness();
  caller = buyerCaller(h);
  await putProduct(h, 'auth-item', { listPriceCents: 800, floorPriceCents: 700 });
  market = await startControlledMarket(h, 'auth');
  registryDown = await startControlledMarket(
    h,
    'auth-down',
    `http://localhost:${await freePort()}`,
  );
});
afterAll(async () => {
  await market?.rt.close();
  await registryDown?.rt.close();
  await h?.close();
});

const quote = () => JSON.stringify(sendMessage(payloads.quote(randomUUIDv7(), 'auth-item', 1)));

function signed(
  body: string,
  options: { url?: string; caller?: Caller; now?: number } = {},
): Record<string, string> {
  const who = options.caller ?? caller;
  return signRequest({
    method: 'POST',
    url: `${options.url ?? market.url}/a2a/jsonrpc`,
    body,
    a2aExtensions: 'urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72',
    agentId: who.agentId,
    targetAgentId: who.targetAgentId,
    keyId: who.keyId,
    privateKey: who.privateKey,
    now: options.now ?? Math.floor(Date.now() / 1000),
  });
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

/** Raw request, so that a header can be sent twice. */
function post(
  body: string | Buffer,
  headers: Record<string, string | string[]>,
  url = market.url,
  requestPath = '/a2a/jsonrpc',
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(`${url}${requestPath}`, { method: 'POST', headers }, (res) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c.toString('utf8')));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const rows = (m: ControlledMarket = market) =>
  ['processed_message', 'negotiation', 'offer', 'market_order'].map(
    (t) => (m.rt.store.db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c,
  );
const reasons = (m: ControlledMarket = market) =>
  exportEvents(m.rt.store)
    .filter((e) => e.eventType === 'AUTH_REJECTED')
    .map((e) => e.summary['reason']);

async function expectRefused(reply: Promise<Reply>, reason: string, m = market) {
  const before = rows(m);
  const r = await reply;
  expect(r.status).toBe(401);
  expect(r.text).toBe('{"error":"unauthorized"}');
  expect(r.headers['www-authenticate']).toBe('AEN-Signature');
  expect(r.headers['accept-signature']).toMatch(/^aen=\(.*tag="aen-a2a-v1"/);
  expect(rows(m)).toEqual(before);
  expect(reasons(m).at(-1)).toBe(reason);
}

describe('a correctly signed request', () => {
  it('is dispatched once, under the verified Agent ID', async () => {
    const body = quote();
    const before = rows();
    const r = await post(body, signed(body));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toHaveProperty('result');
    expect(rows()[1]).toBe((before[1] as number) + 1);
    const accepted = exportEvents(market.rt.store).find((e) => e.eventType === 'AUTH_ACCEPTED');
    expect(accepted?.summary).toEqual({ callerAgentId: h.personal.agentId });
  });
});

describe('altered or incomplete requests', () => {
  it('a changed body', async () => {
    const body = quote();
    await expectRefused(
      post(body.replace('"quantity":1', '"quantity":9'), signed(body)),
      'CONTENT_DIGEST_MISMATCH',
    );
  });

  it.each([
    ['a2a-extensions', `${SIGNED_REQUEST_EXTENSION_URI},urn:uuid:other`],
    ['a2a-version', '0.3'],
    ['aen-agent-id', '0193f4e0-0000-7000-8000-000000000999'],
  ])('a changed covered header: %s', async (name, value) => {
    const body = quote();
    const before = rows();
    const r = await post(body, { ...signed(body), [name]: value });
    expect(r.status).toBe(401);
    expect(rows()).toEqual(before);
  });

  it('a signature made for another receiver origin or path', async () => {
    const body = quote();
    await expectRefused(
      post(body, signed(body, { url: 'http://localhost:1' })),
      'SIGNATURE_INVALID',
    );
    await expectRefused(
      post(body, { ...signed(body), host: 'localhost:1' }),
      'TARGET_URI_MISMATCH',
    );
    const before = rows();
    const r = await post(body, signed(body), market.url, '/a2a/jsonrpc?x=1');
    expect(r.status).toBe(401);
    expect(rows()).toEqual(before);
  });

  it('another target Agent ID', async () => {
    const body = quote();
    await expectRefused(
      post(body, signed(body, { caller: { ...caller, targetAgentId: caller.agentId } })),
      'TARGET_AGENT_MISMATCH',
    );
  });

  it.each(['signature', 'signature-input', 'authorization', 'content-digest', 'aen-agent-id'])(
    'a repeated %s header',
    async (name) => {
      const body = quote();
      const headers = signed(body);
      const value = headers[name] as string;
      await expectRefused(post(body, { ...headers, [name]: [value, value] }), 'DUPLICATE_HEADER');
    },
  );

  it.each([
    ['no signature', (h0: Record<string, string>) => ({ ...h0, signature: '' })],
    ['a Bearer token', (h0: Record<string, string>) => ({ ...h0, authorization: 'Bearer a.b.c' })],
    [
      'a DER-length signature',
      (h0: Record<string, string>) => ({
        ...h0,
        signature: `aen=:${Buffer.alloc(70, 1).toString('base64')}:`,
      }),
    ],
    [
      'an extra signature parameter',
      (h0: Record<string, string>) => ({
        ...h0,
        'signature-input': `${h0['signature-input']};extra="1"`,
      }),
    ],
  ])('%s', async (_label, change) => {
    const body = quote();
    await expectRefused(post(body, change(signed(body))), 'SIGNATURE_MALFORMED');
  });

  it('a plain Bearer request without the extension gets -32008 and nothing else', async () => {
    const before = rows();
    const r = await post(quote(), {
      'content-type': 'application/json',
      authorization: 'Bearer a.b.c',
      'a2a-version': '1.0',
      'a2a-extensions': 'urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72',
    });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toMatchObject({ error: { code: -32008 } });
    expect(r.headers['www-authenticate']).toBeUndefined();
    expect(rows()).toEqual(before);
  });
});

describe('keys and identities', () => {
  it('another private key under the registered key ID', async () => {
    const body = quote();
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    await expectRefused(
      post(body, signed(body, { caller: { ...caller, privateKey } })),
      'SIGNATURE_INVALID',
    );
  });

  it('an unknown key ID, and another agent’s key ID', async () => {
    const body = quote();
    for (const keyId of [randomUUIDv7(), h.market.keyId])
      await expectRefused(
        post(body, signed(body, { caller: { ...caller, keyId } })),
        'KEY_MISMATCH',
      );
  });

  it('an unregistered Agent ID', async () => {
    const body = quote();
    await expectRefused(
      post(body, signed(body, { caller: { ...caller, agentId: randomUUIDv7() } })),
      'KEY_NOT_ACTIVE',
    );
  });

  it('a deactivated agent: its key is refused from then on', async () => {
    const buyer = await activateSecondBuyer(h, 'auth-second');
    const second = callerFor(h, buyer.agentId, h.market.agentId);
    const ok = quote();
    expect((await post(ok, signed(ok, { caller: second }))).status).toBe(200);
    await h.deactivate(second.agentId, 'auth-second');
    await buyer.close();
    const body = quote();
    await expectRefused(post(body, signed(body, { caller: second })), 'KEY_NOT_ACTIVE');
    // The Registry no longer serves the key.
    const key = await h.registry.api.app.inject({
      method: 'GET',
      url: `/v1/agents/${second.agentId}/signing-key`,
    });
    expect(key.statusCode).toBe(404);
  });
});

describe('time window: 60 s lifetime, 5 s skew', () => {
  it.each([
    ['64 s old', -64, 200],
    ['67 s old', -67, 401],
    ['4 s in the future', 4, 200],
    ['8 s in the future', 8, 401],
  ])('%s → %s', async (_l, offset, status) => {
    const body = quote();
    const now = Math.floor(Date.now() / 1000) + (offset as number);
    expect((await post(body, signed(body, { now }))).status).toBe(status);
  });
});

describe('replay', () => {
  it('the same request again is refused', async () => {
    const body = quote();
    const headers = signed(body);
    expect((await post(body, headers)).status).toBe(200);
    await expectRefused(post(body, headers), 'REPLAYED');
  });

  it('concurrent copies: exactly one is dispatched', async () => {
    const body = quote();
    const headers = signed(body);
    const before = rows();
    const replies = await Promise.all(Array.from({ length: 8 }, () => post(body, headers)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
    expect(replies.filter((r) => r.status === 401)).toHaveLength(7);
    expect(rows()[1]).toBe((before[1] as number) + 1);
  });

  it('is still refused after the receiver restarts', async () => {
    const body = quote();
    const headers = signed(body);
    expect((await post(body, headers)).status).toBe(200);
    await market.restart();
    await expectRefused(post(body, headers), 'REPLAYED');
  });
});

describe('fail closed', () => {
  it('Registry unavailable → 503 and no state change', async () => {
    const body = quote();
    const before = rows(registryDown);
    const r = await post(body, signed(body, { url: registryDown.url }), registryDown.url);
    expect(r.status).toBe(503);
    expect(r.text).toBe('{"error":"unavailable"}');
    expect(rows(registryDown)).toEqual(before);
  });

  it('the replay record cannot be written → 503 and no state change', async () => {
    const db = market.rt.store.db;
    db.exec(
      "CREATE TRIGGER fail_nonce BEFORE INSERT ON signed_request_nonce BEGIN SELECT RAISE(ABORT, 'x'); END",
    );
    try {
      const body = quote();
      const before = rows();
      expect((await post(body, signed(body))).status).toBe(503);
      expect(rows()).toEqual(before);
    } finally {
      db.exec('DROP TRIGGER fail_nonce');
    }
  });

  it('a commit later than the revocation window is rolled back', async () => {
    const body = quote();
    let clock = 0;
    const authenticator = createAuthenticator({
      registry: new RegistryClient({
        baseUrl: h.registryUrl,
        egress: createEgress({ profile: 'test', localDevelopmentEnabled: true }),
      }),
      store: market.rt.store,
      agentId: h.market.agentId,
      agentOrigin: market.url,
      monotonicNow: () => clock,
    });
    const headers = { ...signed(body), host: new URL(market.url).host };
    const outcome = await authenticator.authenticate({
      method: 'POST',
      target: '/a2a/jsonrpc',
      rawHeaders: Object.entries(headers).flat(),
      body: Buffer.from(body),
    });
    if (!outcome.ok) throw new Error('expected acceptance');
    clock = REVOCATION_WINDOW_MS + 1;
    const store = market.rt.store;
    const count = () =>
      (store.db.prepare('SELECT COUNT(*) AS c FROM agent_event').get() as { c: number }).c;
    const before = count();
    expect(() =>
      store.withCommitGuard(outcome.assertFresh, () =>
        store.transaction((db) => db.exec('DELETE FROM signed_request_nonce')),
      ),
    ).toThrow();
    expect(
      (store.db.prepare('SELECT COUNT(*) AS c FROM signed_request_nonce').get() as { c: number }).c,
    ).toBeGreaterThan(0);
    expect(count()).toBe(before);
  });
});

describe('owner authentication is unchanged', () => {
  it('the owner’s OIDC credential still manages the catalog; a signature does not', async () => {
    const owner = await h.ownerCredential(h.market.ownerSubject);
    const ok = await fetch(`${h.market.origin}/owner/v1/catalog/products`, {
      headers: { authorization: owner },
    });
    expect(ok.status).toBe(200);
    const refused = await fetch(`${h.market.origin}/owner/v1/catalog/products`, {
      headers: signedHeaders(h, caller, ''),
    });
    expect(refused.status).toBe(401);
  });
});

describe('records', () => {
  it('events and logs carry no signature, nonce or key', async () => {
    const body = quote();
    const headers = signed(body);
    await post(body, headers);
    const nonce = /nonce="([^"]+)"/.exec(headers['signature-input'] as string)?.[1] as string;
    const signature = (headers['signature'] as string).slice(5, -1);
    const text = JSON.stringify(exportEvents(market.rt.store)) + market.logs.text();
    expect(text).not.toContain(nonce);
    expect(text).not.toContain(signature);
    expect(text).not.toContain(String(caller.privateKey.export({ format: 'jwk' }).d));
  });
});
