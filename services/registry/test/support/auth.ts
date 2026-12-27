// SPDX-License-Identifier: Apache-2.0
// Test-only JWT issuance with a locally generated key pair (T033; R-15, R-20).
// No network: verifiers use a local JWKS built from the generated public key.
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
  type JWTPayload,
} from 'jose';

export const TEST_ISSUER = 'https://issuer.aen-test.invalid';
export const TEST_AUDIENCE = 'aen-registry-test';

export interface TestIssuer {
  readonly issuer: string;
  readonly audience: string;
  readonly kid: string;
  readonly jwks: { keys: JWK[] };
  readonly keyResolver: ReturnType<typeof createLocalJWKSet>;
  /** Signs a token. Override any claim, or set a claim to `undefined` to omit it. */
  sign(options?: SignOptions): Promise<string>;
}

export interface SignOptions {
  readonly subject?: string | undefined;
  readonly issuer?: string | undefined;
  readonly audience?: string | undefined;
  readonly expiresInSeconds?: number;
  readonly notBeforeInSeconds?: number;
  readonly issuedAtOffsetSeconds?: number;
  readonly kid?: string;
  readonly extraClaims?: JWTPayload;
}

export async function createTestIssuer(
  options: { issuer?: string; audience?: string; kid?: string } = {},
): Promise<TestIssuer> {
  const issuer = options.issuer ?? TEST_ISSUER;
  const audience = options.audience ?? TEST_AUDIENCE;
  const kid = options.kid ?? 'test-key-1';
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' };
  const jwks = { keys: [publicJwk] };

  return {
    issuer,
    audience,
    kid,
    jwks,
    keyResolver: createLocalJWKSet(jwks),
    async sign(o: SignOptions = {}) {
      const now = Math.floor(Date.now() / 1000);
      const builder = new SignJWT({ ...o.extraClaims })
        .setProtectedHeader({ alg: 'ES256', kid: o.kid ?? kid, typ: 'JWT' })
        .setIssuedAt(now + (o.issuedAtOffsetSeconds ?? 0))
        .setExpirationTime(now + (o.expiresInSeconds ?? 300));
      if (!('issuer' in o) || o.issuer !== undefined) builder.setIssuer(o.issuer ?? issuer);
      if (!('audience' in o) || o.audience !== undefined)
        builder.setAudience(o.audience ?? audience);
      if (!('subject' in o) || o.subject !== undefined) builder.setSubject(o.subject ?? 'owner-1');
      if (o.notBeforeInSeconds !== undefined) builder.setNotBefore(now + o.notBeforeInSeconds);
      return builder.sign(privateKey);
    },
  };
}
