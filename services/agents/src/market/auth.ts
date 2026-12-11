// Market Agent request authentication (Feature 002 T035; FR-010–FR-012, D-036).
// 1. Bearer agent token verified with jose: ES256 only, exact `iss` (the configured issuer), `aud`
//    equal to this agent's AEN Agent ID, `exp`/`nbf` with a 60 s clock tolerance (lifetime 300 s, so
//    a token verifies at most 360 s after issuance while its key is available).
// 2. The key set comes from jose's createRemoteJWKSet with cooldownDuration 5000. Every JWKS request
//    goes through the Feature 001 egress (customFetch), only to the configured issuer's JWKS URL.
//    jose's built-in caching, cooldown and shared concurrent fetch are used as they are: there is no
//    custom refresh orchestration, reload coordination or single-flight logic here.
// 3. The caller (`sub`) must be ACTIVE in the Registry.
// Failures: 401 with WWW-Authenticate: Bearer and a fixed body (token problems), 403 with a fixed body
// (caller not ACTIVE), 503 with a fixed body (Registry unavailable; fail closed). Events record only
// reason codes, never the token.
import type { FastifyReply } from 'fastify';
import { createRemoteJWKSet, customFetch, errors, jwtVerify } from 'jose';
import type { Egress } from '../shared/egress.js';
import { appendEvent } from '../shared/events.js';
import type { RegistryClient } from '../shared/registryClient.js';
import type { AgentStore } from '../shared/store/sqlite.js';

export const JWKS_COOLDOWN_MS = 5000;
export const CLOCK_TOLERANCE_SECONDS = 60;

export type AuthRejectReason =
  | 'TOKEN_MISSING'
  | 'TOKEN_MALFORMED'
  | 'TOKEN_SIGNATURE_INVALID'
  | 'TOKEN_ISSUER_INVALID'
  | 'TOKEN_AUDIENCE_INVALID'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_NOT_YET_VALID'
  | 'TOKEN_CLAIMS_INVALID'
  | 'TOKEN_ALGORITHM_NOT_ALLOWED'
  | 'TOKEN_KEY_UNKNOWN'
  | 'TOKEN_KEYS_UNAVAILABLE';

export type VerifyResult =
  | { readonly ok: true; readonly subject: string }
  | { readonly ok: false; readonly reason: AuthRejectReason };

export interface TokenVerifier {
  verify(token: string): Promise<VerifyResult>;
}

type FetchLike = (
  url: string,
  options: { signal?: AbortSignal; headers?: unknown; method?: string },
) => Promise<Response>;

/** jose customFetch: only the configured JWKS URL, only through the pinned egress. */
export function createJwksFetch(jwksUrl: string, egress: Egress): FetchLike {
  return async (url) => {
    if (url !== jwksUrl) throw new Error('JWKS URL not allowed');
    const r = await egress.request({ method: 'GET', url, headers: { accept: 'application/json' } });
    return new Response(new Uint8Array(r.body), { status: r.statusCode, headers: r.headers });
  };
}

function reasonOf(error: unknown): AuthRejectReason {
  if (error instanceof errors.JWTExpired) return 'TOKEN_EXPIRED';
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.claim === 'nbf') return 'TOKEN_NOT_YET_VALID';
    if (error.claim === 'iss') return 'TOKEN_ISSUER_INVALID';
    if (error.claim === 'aud') return 'TOKEN_AUDIENCE_INVALID';
    return 'TOKEN_CLAIMS_INVALID';
  }
  if (error instanceof errors.JWSSignatureVerificationFailed) return 'TOKEN_SIGNATURE_INVALID';
  if (error instanceof errors.JWKSNoMatchingKey) return 'TOKEN_KEY_UNKNOWN';
  if (error instanceof errors.JOSEAlgNotAllowed) return 'TOKEN_ALGORITHM_NOT_ALLOWED';
  if (error instanceof errors.JWSInvalid || error instanceof errors.JWTInvalid)
    return 'TOKEN_MALFORMED';
  return 'TOKEN_KEYS_UNAVAILABLE';
}

export function createTokenVerifier(options: {
  issuerUrl: string;
  audience: string;
  egress: Egress;
}): TokenVerifier {
  const jwksUrl = `${options.issuerUrl}/.well-known/jwks.json`;
  const keys = createRemoteJWKSet(new URL(jwksUrl), {
    cooldownDuration: JWKS_COOLDOWN_MS,
    [customFetch]: createJwksFetch(jwksUrl, options.egress),
  });
  return {
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, keys, {
          algorithms: ['ES256'],
          issuer: options.issuerUrl,
          audience: options.audience,
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          requiredClaims: ['exp', 'iat', 'nbf', 'sub', 'jti'],
        });
        if (typeof payload.sub !== 'string' || payload.sub === '')
          return { ok: false, reason: 'TOKEN_CLAIMS_INVALID' };
        return { ok: true, subject: payload.sub };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
  };
}

export type AuthOutcome =
  | { readonly ok: true; readonly callerAgentId: string }
  | { readonly ok: false; readonly status: 401 | 403 | 503 };

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*)$/;

export interface Authenticator {
  authenticate(authorization: string | undefined): Promise<AuthOutcome>;
}

export function createAuthenticator(deps: {
  verifier: TokenVerifier;
  registry: RegistryClient;
  store: AgentStore;
}): Authenticator {
  const record = (
    type: 'AUTH_ACCEPTED' | 'AUTH_REJECTED' | 'ACTIVE_CHECK_PASSED' | 'ACTIVE_CHECK_FAILED',
    summary: Record<string, unknown>,
  ) => deps.store.transaction(() => appendEvent(deps.store, { type, summary }));
  return {
    async authenticate(authorization) {
      if (authorization === undefined || authorization === '') {
        record('AUTH_REJECTED', { reason: 'TOKEN_MISSING' });
        return { ok: false, status: 401 };
      }
      const match = BEARER.exec(authorization);
      if (match === null) {
        record('AUTH_REJECTED', { reason: 'TOKEN_MALFORMED' });
        return { ok: false, status: 401 };
      }
      const verified = await deps.verifier.verify(match[1] as string);
      if (!verified.ok) {
        record('AUTH_REJECTED', { reason: verified.reason });
        return { ok: false, status: 401 };
      }
      record('AUTH_ACCEPTED', { callerAgentId: verified.subject });
      const active = await deps.registry.isActive(verified.subject);
      if (!active.ok) {
        record('ACTIVE_CHECK_FAILED', { callerAgentId: verified.subject, reason: active.code });
        return { ok: false, status: 503 };
      }
      if (!active.value) {
        record('ACTIVE_CHECK_FAILED', { callerAgentId: verified.subject, reason: 'NOT_ACTIVE' });
        return { ok: false, status: 403 };
      }
      record('ACTIVE_CHECK_PASSED', { callerAgentId: verified.subject });
      return { ok: true, callerAgentId: verified.subject };
    },
  };
}

/** Fixed bodies; nothing about the cause is revealed beyond the status. */
export function sendAuthFailure(reply: FastifyReply, status: 401 | 403 | 503): FastifyReply {
  if (status === 401) {
    return reply
      .code(401)
      .header('www-authenticate', 'Bearer')
      .type('application/json')
      .send({ error: 'unauthorized' });
  }
  if (status === 403) return reply.code(403).type('application/json').send({ error: 'forbidden' });
  return reply.code(503).type('application/json').send({ error: 'unavailable' });
}
