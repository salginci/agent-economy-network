// SPDX-License-Identifier: Apache-2.0
// D-055 specification §5, §6, §7.4 and §9.3: vectors, negative vectors and the strict parser.
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  parsePublicJwk,
  publicJwkOf,
  registrationProofPayload,
  type PublicJwk,
  signRegistrationProof,
  verifyRegistrationProof,
  type RegistrationProofInput,
} from '@aen/registry/crypto/agentKeys';
import {
  collectHeaders,
  contentDigest,
  isWithinTime,
  parseSignature,
  signRequest,
  type ParsedSignature,
  verifySignature,
} from '../../src/shared/signatures/httpSignature.js';
import vectors from '../fixtures/d055-vectors.json' with { type: 'json' };

const URL_ = 'https://market.example.test/a2a/jsonrpc';
const CREATED = 1798113600;
const TARGET = '01900000-0000-7000-8000-00000000000b';

interface Request {
  raw: string[];
  body: string;
  method: string;
  url: string;
}
const v1 = vectors.requests[0] as (typeof vectors.requests)[number];
const request = (): Request => ({
  raw: [...v1.rawHeaders],
  body: v1.body,
  method: 'POST',
  url: URL_,
});
const set = (r: Request, name: string, change: (v: string) => string): void => {
  const at = r.raw.indexOf(name);
  r.raw[at + 1] = change(r.raw[at + 1] as string);
};

/** The receiver's pure checks in order; the returned string names the first one that fails. */
function check(r: Request, publicKey: unknown = v1.publicKey, now = CREATED): string {
  const headers = collectHeaders(r.raw);
  if (headers === null) return 'duplicate';
  const parsed = parseSignature(headers);
  if (parsed === null) return 'syntax';
  if (!isWithinTime(parsed, now)) return 'time';
  if (headers['aen-target-agent-id'] !== TARGET) return 'target';
  if (headers['content-digest'] !== contentDigest(r.body)) return 'digest';
  const key = parsePublicJwk(publicKey) as PublicJwk;
  return verifySignature(parsed, r.method, r.url, headers, key) ? 'ok' : 'signature';
}

describe('specification vectors', () => {
  it.each(vectors.requests)('verifies $name', (v) => {
    const r = { raw: v.rawHeaders, body: v.body, method: 'POST', url: URL_ };
    expect(check(r, v.publicKey)).toBe('ok');
  });

  it.each<[string, (r: Request) => void, string]>([
    ['N-1 body', (r) => (r.body = r.body.replace('"quantity":2', '"quantity":3')), 'digest'],
    ['N-2 method', (r) => (r.method = 'PUT'), 'signature'],
    ['N-3 path', (r) => (r.url += 'x'), 'signature'],
    ['N-4 query', (r) => (r.url += '?a=1'), 'signature'],
    ['N-5 authority', (r) => (r.url = r.url.replace('market.', 'evil.')), 'signature'],
    [
      'N-6 target',
      (r) =>
        set(r, 'aen-target-agent-id', () => r.raw[r.raw.indexOf('aen-agent-id') + 1] as string),
      'target',
    ],
    ['N-7 caller', (r) => set(r, 'aen-agent-id', () => TARGET), 'signature'],
    ['N-8 scheme spelling', (r) => set(r, 'authorization', () => 'aen-signature'), 'signature'],
    ['N-9 extensions', (r) => set(r, 'a2a-extensions', (v) => `${v},urn:x`), 'signature'],
    [
      'N-10 component removed',
      (r) => set(r, 'signature-input', (v) => v.replace(' "aen-agent-id"', '')),
      'syntax',
    ],
    [
      'N-11 expiry',
      (r) => set(r, 'signature-input', (v) => v.replace(/expires=\d+/, 'expires=1798119999')),
      'time',
    ],
  ])('rejects %s', (_name, change, expected) => {
    const r = request();
    change(r);
    expect(check(r)).toBe(expected);
  });

  it('builds the V1 signature base byte for byte', () => {
    const headers = collectHeaders(v1.rawHeaders) as Record<string, string>;
    const parsed = parseSignature(headers) as ParsedSignature;
    const lines = parsed.components.map(
      (c) => `"${c}": ${c === '@method' ? 'POST' : c === '@target-uri' ? URL_ : headers[c]}`,
    );
    lines.push(`"@signature-params": ${parsed.signatureParams}`);
    expect(lines.join('\n')).toBe(v1.signatureBase);
  });

  it('reproduces and verifies the registration proof vector', () => {
    const { payload, publicKey, proof } = vectors.registration;
    const line = (name: string): string =>
      (payload.split('\n').find((l) => l.startsWith(`${name}: `)) as string).slice(name.length + 2);
    const decode = (v: string): string => Buffer.from(v, 'base64url').toString();
    const input: RegistrationProofInput = {
      registryOrigin: line('registry'),
      ownerIssuer: decode(line('owner-issuer')),
      ownerSubject: decode(line('owner-subject')),
      canonicalOrigin: line('origin'),
      challengeId: line('challenge-id'),
      challenge: line('challenge'),
      thumbprint: line('new-key-thumbprint'),
      expires: Number(line('expires')),
    };
    const key = parsePublicJwk(publicKey) as PublicJwk;
    expect(registrationProofPayload(input)).toBe(payload);
    expect(verifyRegistrationProof(key, input, proof)).toBe(true);
    for (const changed of [
      { ...input, ownerSubject: 'owner-4822' },
      { ...input, canonicalOrigin: 'https://other.example.test' },
      { ...input, registryOrigin: 'https://other.example.test' },
    ])
      expect(verifyRegistrationProof(key, changed, proof)).toBe(false);
  });
});

describe('strict parsing', () => {
  it.each([
    'authorization',
    'signature',
    'signature-input',
    'content-digest',
    'aen-agent-id',
    'host',
  ])('rejects a repeated %s', (name) => {
    const r = request();
    const value = r.raw[r.raw.indexOf(name) + 1] ?? 'x';
    r.raw.push(name, value, ...(r.raw.includes(name) ? [] : [name, value]));
    expect(check(r)).toBe('duplicate');
  });

  it.each<[string, string, (v: string) => string]>([
    ['a Bearer credential', 'authorization', () => 'Bearer a.b.c'],
    ['a scheme with parameters', 'authorization', (v) => `${v} x`],
    ['another content type', 'content-type', () => 'application/json; charset=utf-8'],
    ['an extra parameter', 'signature-input', (v) => `${v};extra="1"`],
    ['a repeated parameter', 'signature-input', (v) => `${v};tag="aen-a2a-v1"`],
    ['a missing nonce', 'signature-input', (v) => v.replace(/;nonce="[^"]*"/, '')],
    ['another tag', 'signature-input', (v) => v.replace('aen-a2a-v1', 'other')],
    ['another label', 'signature-input', (v) => v.replace('aen=', 'sig=')],
    ['a second signature', 'signature', (v) => `${v}, b=:AAAA:`],
  ])('rejects %s', (_name, header, change) => {
    const r = request();
    set(r, header, change);
    expect(check(r)).toBe('syntax');
  });

  it('rejects Content-Encoding and an uncovered workload identity header', () => {
    for (const extra of ['content-encoding', 'aen-google-identity']) {
      const r = request();
      r.raw.push(extra, 'x');
      expect(check(r)).toBe('syntax');
    }
  });

  it('applies the time bounds to the second (§9.3)', () => {
    // created = CREATED, expires = CREATED + 60
    expect(check(request(), v1.publicKey, CREATED - 5)).toBe('ok');
    expect(check(request(), v1.publicKey, CREATED - 6)).toBe('time');
    expect(check(request(), v1.publicKey, CREATED + 64)).toBe('ok');
    expect(check(request(), v1.publicKey, CREATED + 65)).toBe('time');
  });
});

describe('signing', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicKey = publicJwkOf(privateKey);
  const signed = (): Record<string, string> =>
    signRequest({
      method: 'POST',
      url: URL_,
      body: v1.body,
      a2aExtensions: 'urn:x',
      agentId: '01900000-0000-7000-8000-00000000000a',
      targetAgentId: TARGET,
      keyId: '01900000-0000-7000-8000-00000000000c',
      privateKey,
      now: CREATED,
    });
  const asRequest = (headers: Record<string, string>): Request => ({
    raw: Object.entries(headers).flat(),
    body: v1.body,
    method: 'POST',
    url: URL_,
  });

  it('round-trips, with a new nonce each time', () => {
    expect(check(asRequest(signed()), publicKey)).toBe('ok');
    expect(signed()['signature-input']).not.toBe(signed()['signature-input']);
  });

  it('rejects another key and a DER signature', () => {
    expect(check(asRequest(signed()), v1.publicKey)).toBe('signature');
    const r = asRequest(signed());
    const der = cryptoSign('sha256', Buffer.from('x'), privateKey).toString('base64');
    set(r, 'signature', () => `aen=:${der}:`);
    expect(check(r, publicKey)).toBe('syntax');
  });

  it('accepts only a public P-256 JWK on the curve', () => {
    expect(parsePublicJwk(publicKey)).toEqual(publicKey);
    const offCurve = { ...publicKey, y: Buffer.alloc(32, 1).toString('base64url') };
    for (const bad of [
      offCurve,
      { ...publicKey, d: publicKey.x },
      { ...publicKey, kid: 'a' },
      { ...publicKey, crv: 'P-384' },
      { kty: 'EC', crv: 'P-256', x: publicKey.x },
      null,
      [],
    ])
      expect(parsePublicJwk(bad)).toBeNull();
    const proofInput = {
      registryOrigin: 'r',
      ownerIssuer: 'i',
      ownerSubject: 's',
      canonicalOrigin: 'o',
      challengeId: 'c',
      challenge: 'x',
      thumbprint: 't',
      expires: 1,
    };
    const proof = signRegistrationProof(privateKey, proofInput);
    expect(verifyRegistrationProof(publicKey, proofInput, proof)).toBe(true);
    expect(verifyRegistrationProof(publicKey, proofInput, `${proof}A`)).toBe(false);
  });
});
