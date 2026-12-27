// SPDX-License-Identifier: Apache-2.0
// OIDC/JWT principal adapter (T023; FR-002, C-001, R-16).
// The owner principal is the pair (iss, sub) from a validated token; request bodies never establish
// ownership. Every failure collapses to `null` so callers return one uniform 401 (G3c): no
// validation detail ever leaves this module.
import { jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface Principal {
  readonly issuer: string;
  readonly subject: string;
}

export interface PrincipalVerifier {
  /** Returns the principal, or null for any authentication failure. Never throws. */
  verify(authorizationHeader: string | undefined): Promise<Principal | null>;
}

export interface JwtVerifierOptions {
  readonly issuers: readonly string[];
  readonly audience: string;
  readonly keyResolver: JWTVerifyGetKey;
  /** Clock skew tolerance in seconds; capped at 60 (R-16). */
  readonly clockToleranceSeconds?: number;
  readonly maxTokenLength?: number;
}

/** Asymmetric algorithms only; `none` and HMAC algorithms are never accepted. */
export const ALLOWED_ALGORITHMS = ['ES256', 'ES384', 'RS256', 'RS384', 'RS512', 'PS256', 'EdDSA'];

const MAX_SKEW_SECONDS = 60;

export function extractBearerToken(header: string | undefined, maxLength = 8192): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer ([A-Za-z0-9\-_.~+/]+=*)$/.exec(header.trim());
  const token = match?.[1];
  if (token === undefined || token.length > maxLength) return null;
  return token;
}

export function createJwtPrincipalVerifier(options: JwtVerifierOptions): PrincipalVerifier {
  if (options.issuers.length === 0) throw new Error('At least one trusted issuer is required');
  if (options.audience.trim() === '') throw new Error('An audience is required');
  const clockTolerance = Math.min(
    options.clockToleranceSeconds ?? MAX_SKEW_SECONDS,
    MAX_SKEW_SECONDS,
  );

  return {
    async verify(authorizationHeader) {
      const token = extractBearerToken(authorizationHeader, options.maxTokenLength);
      if (token === null) return null;
      try {
        const { payload } = await jwtVerify(token, options.keyResolver, {
          issuer: [...options.issuers],
          audience: options.audience,
          algorithms: ALLOWED_ALGORITHMS,
          clockTolerance,
          requiredClaims: ['iss', 'sub', 'aud', 'exp'],
        });
        if (typeof payload.iss !== 'string' || typeof payload.sub !== 'string') return null;
        if (payload.sub.length === 0 || payload.sub.length > 1024) return null;
        return { issuer: payload.iss, subject: payload.sub };
      } catch {
        return null;
      }
    },
  };
}
