// SPDX-License-Identifier: Apache-2.0
// T022: JWT principal adapter (FR-002, C-001, R-16) and the guarded mock principal.
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/config/config.js';
import { createJwtPrincipalVerifier, type PrincipalVerifier } from '../../../src/auth/principal.js';
import { createMockPrincipalVerifier, encodeMockToken } from '../../../src/auth/mockPrincipal.js';
import { createTestIssuer, type TestIssuer } from '../../support/auth.js';

let issuer: TestIssuer;
let otherIssuer: TestIssuer;
let verifier: PrincipalVerifier;

beforeAll(async () => {
  issuer = await createTestIssuer();
  otherIssuer = await createTestIssuer({
    issuer: 'https://rogue.aen-test.invalid',
    kid: 'rogue-key',
  });
  verifier = createJwtPrincipalVerifier({
    issuers: [issuer.issuer],
    audience: issuer.audience,
    keyResolver: issuer.keyResolver,
  });
});

const bearer = (token: string): string => `Bearer ${token}`;

describe('JWT principal adapter', () => {
  it('derives the principal from (iss, sub) of a valid token', async () => {
    const token = await issuer.sign({ subject: 'owner-42' });
    await expect(verifier.verify(bearer(token))).resolves.toEqual({
      issuer: issuer.issuer,
      subject: 'owner-42',
    });
  });

  it('ignores owner-like claims other than iss and sub', async () => {
    const token = await issuer.sign({
      subject: 'owner-1',
      extraClaims: { owner_id: 'someone-else' },
    });
    await expect(verifier.verify(bearer(token))).resolves.toEqual({
      issuer: issuer.issuer,
      subject: 'owner-1',
    });
  });

  it('accepts tokens within 60 seconds of clock skew and rejects beyond it', async () => {
    const slightlyExpired = await issuer.sign({ expiresInSeconds: -30 });
    const longExpired = await issuer.sign({ expiresInSeconds: -120 });
    const slightlyEarly = await issuer.sign({ notBeforeInSeconds: 30 });
    const tooEarly = await issuer.sign({ notBeforeInSeconds: 120 });
    await expect(verifier.verify(bearer(slightlyExpired))).resolves.not.toBeNull();
    await expect(verifier.verify(bearer(slightlyEarly))).resolves.not.toBeNull();
    await expect(verifier.verify(bearer(longExpired))).resolves.toBeNull();
    await expect(verifier.verify(bearer(tooEarly))).resolves.toBeNull();
  });

  it('returns the same unauthenticated outcome (null) for every failure case, never an error detail', async () => {
    const valid = await issuer.sign();
    const [header, payload] = valid.split('.');
    const cases: Record<string, string | undefined> = {
      'missing header': undefined,
      'empty header': '',
      'wrong scheme': `Basic ${valid}`,
      'malformed token': bearer('not.a.jwt'),
      'garbage token': bearer('%%%'),
      'bad signature': bearer(`${header}.${payload}.AAAA${valid.slice(-20)}`),
      'wrong issuer': bearer(await otherIssuer.sign()),
      'issuer not in allowlist (signed by trusted key)': bearer(
        await issuer.sign({ issuer: 'https://other.invalid' }),
      ),
      'wrong audience': bearer(await issuer.sign({ audience: 'someone-else' })),
      'missing audience': bearer(await issuer.sign({ audience: undefined })),
      expired: bearer(await issuer.sign({ expiresInSeconds: -3600 })),
      'not yet valid': bearer(await issuer.sign({ notBeforeInSeconds: 3600 })),
      'unknown key id': bearer(await issuer.sign({ kid: 'unknown-key' })),
      'missing subject': bearer(await issuer.sign({ subject: undefined })),
      'empty subject': bearer(await issuer.sign({ subject: '' })),
      'oversized token': bearer('a'.repeat(9000)),
    };
    for (const [name, header] of Object.entries(cases)) {
      const outcome = await verifier.verify(header).then(
        (v) => ({ ok: true as const, v }),
        (e: unknown) => ({ ok: false as const, e }),
      );
      expect(outcome, name).toEqual({ ok: true, v: null });
    }
  });

  it('rejects unsigned (alg=none) tokens', async () => {
    const enc = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ iss: issuer.issuer, aud: issuer.audience, sub: 'x', exp: now + 300 })}.`;
    await expect(verifier.verify(bearer(unsigned))).resolves.toBeNull();
  });
});

describe('mock principal adapter', () => {
  it('works in local and test profiles when explicitly enabled', async () => {
    for (const profile of ['local', 'test']) {
      const config = loadConfig({
        AEN_ENVIRONMENT_PROFILE: profile,
        AEN_AUTH_MOCK_PRINCIPAL_ENABLED: 'true',
      });
      const mock = createMockPrincipalVerifier(config);
      const token = encodeMockToken({ issuer: 'https://mock.invalid', subject: 'dev-owner' });
      await expect(mock.verify(`Bearer ${token}`)).resolves.toEqual({
        issuer: 'https://mock.invalid',
        subject: 'dev-owner',
      });
      await expect(mock.verify('Bearer mock.garbage')).resolves.toBeNull();
      await expect(mock.verify(undefined)).resolves.toBeNull();
    }
  });

  it('is unavailable in production and staging, or when not enabled', () => {
    for (const profile of ['production', 'staging']) {
      const config = loadConfig({
        AEN_ENVIRONMENT_PROFILE: profile,
        AEN_AUTH_MOCK_PRINCIPAL_ENABLED: 'true',
      });
      expect(() => createMockPrincipalVerifier(config)).toThrow();
    }
    expect(() =>
      createMockPrincipalVerifier(loadConfig({ AEN_ENVIRONMENT_PROFILE: 'local' })),
    ).toThrow();
    expect(() =>
      createMockPrincipalVerifier(loadConfig({ AEN_AUTH_MOCK_PRINCIPAL_ENABLED: 'true' })),
    ).toThrow();
  });
});
