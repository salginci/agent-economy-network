// SPDX-License-Identifier: Apache-2.0
// The vectors printed in docs/protocol/AEN_A2A_PROTOCOL.md verify with this implementation, so the
// document another implementation is written from cannot drift from the code.
import {
  registrationProofPayload,
  thumbprintOf,
  verifyP256,
  type PublicJwk,
} from '@aen/protocol/agentKeys';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  collectHeaders,
  contentDigest,
  isWithinTime,
  parseSignature,
  verifySignature,
} from '../src/signature.js';

const doc = readFileSync(
  path.join(import.meta.dirname, '../../../docs/protocol/AEN_A2A_PROTOCOL.md'),
  'utf8',
);
const blocks = (language: string) =>
  [...doc.matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)\\n```', 'g'))].map(
    (m) => m[1] as string,
  );
const requests = blocks('http');
const keys = blocks('json').map((b) => JSON.parse(b) as PublicJwk); // registration, V1, V2
const TARGET = 'https://market.example.test/a2a/jsonrpc';

function parse(request: string) {
  const [head, body] = request.split('\n\n') as [string, string];
  const raw = head
    .split('\n')
    .slice(1)
    .flatMap((line) => {
      const at = line.indexOf(': ');
      return [line.slice(0, at), line.slice(at + 2)];
    });
  return { headers: collectHeaders(raw) as Record<string, string>, body };
}

describe('protocol document vectors', () => {
  it.each([
    ['V1', 0, keys[1]],
    ['V2', 1, keys[2]],
  ])('%s verifies', (_name, index, key) => {
    const { headers, body } = parse(requests[index] as string);
    expect(headers['content-digest']).toBe(contentDigest(body));
    const parsed = parseSignature(headers);
    expect(parsed).not.toBeNull();
    expect(isWithinTime(parsed as NonNullable<typeof parsed>, 1798113600)).toBe(true);
    const ok = verifySignature(
      parsed as NonNullable<typeof parsed>,
      'POST',
      TARGET,
      headers,
      key as PublicJwk,
    );
    expect(ok).toBe(true);
  });

  it('a changed request does not verify', () => {
    const { headers, body } = parse(requests[0] as string);
    expect(contentDigest(body.replace('"quantity":2', '"quantity":3'))).not.toBe(
      headers['content-digest'],
    );
    const parsed = parseSignature(headers) as NonNullable<ReturnType<typeof parseSignature>>;
    const changed = { ...headers, 'aen-target-agent-id': headers['aen-agent-id'] as string };
    expect(verifySignature(parsed, 'POST', TARGET, changed, keys[1] as PublicJwk)).toBe(false);
    expect(verifySignature(parsed, 'PUT', TARGET, headers, keys[1] as PublicJwk)).toBe(false);
  });

  it('the registration proof text is what the Registry builds, and its signature verifies', () => {
    const text = blocks('text').find((b) => b.startsWith('AEN-KEY-PROOF-V1')) as string;
    const key = keys[0] as PublicJwk;
    expect(
      registrationProofPayload({
        registryOrigin: 'https://registry.example.test',
        ownerIssuer: 'https://idp.example.test',
        ownerSubject: 'owner-4821',
        canonicalOrigin: 'https://market.example.test',
        challengeId: '01900000-0000-7000-8000-00000000000f',
        challenge: 'YGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn8',
        thumbprint: thumbprintOf(key),
        expires: 1798114200,
      }),
    ).toBe(text);
    const signature = /Signature: `([A-Za-z0-9_-]+)`/.exec(doc)?.[1] as string;
    expect(verifyP256(key, text, Buffer.from(signature, 'base64url'))).toBe(true);
  });
});
