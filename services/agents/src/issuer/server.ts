// Local agent token issuer (Feature 002 T033; FR-010b, C-012, D-036, D-044;
// contracts/token-issuer.openapi.yaml).
// POST /v1/agent-tokens, in order:
//   1. The owner credential (Authorization) is forwarded unchanged to the Registry's
//      GET /v1/owners/me/agents/{agentId}; only a 200 with status ACTIVE continues. The issuer never
//      accepts an owner identifier.
//   2. The audience must be ACTIVE (Registry public profile).
//   3. An ES256 JWT is signed: iss = AEN_AGENT_TOKEN_ISSUER_URL, sub, aud, iat, nbf, exp = iat + 300 s,
//      jti (UUIDv7).
// Refusals have uniform bodies: 401 (owner authentication failed), 403 (not issued: unknown, not
// owned, not ACTIVE, or audience not ACTIVE), 400 (invalid body), 503 (Registry unavailable).
// GET /.well-known/jwks.json publishes the public key only. Tokens are never logged or stored.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { SignJWT } from 'jose';
import type { Logger } from 'pino';
import { Secret, type IssuerConfig } from '../shared/config.js';
import { createHttpServer, type HttpObserver } from '../shared/http.js';
import { newId } from '../shared/ids.js';
import { isAgentId, type RegistryClient } from '../shared/registryClient.js';
import type { SigningKey } from './keys.js';

export const TOKEN_LIFETIME_SECONDS = 300;

type ProblemCode =
  'VALIDATION_FAILED' | 'UNAUTHENTICATED' | 'TOKEN_NOT_ISSUED' | 'REGISTRY_UNAVAILABLE';

const PROBLEMS: Readonly<Record<ProblemCode, { status: number; title: string }>> = {
  VALIDATION_FAILED: { status: 400, title: 'Invalid request' },
  UNAUTHENTICATED: { status: 401, title: 'Owner authentication failed' },
  TOKEN_NOT_ISSUED: { status: 403, title: 'Token not issued' },
  REGISTRY_UNAVAILABLE: { status: 503, title: 'Registry unavailable' },
};

function problem(reply: FastifyReply, code: ProblemCode): FastifyReply {
  const p = PROBLEMS[code];
  if (code === 'UNAUTHENTICATED') reply.header('www-authenticate', 'Bearer');
  return reply
    .code(p.status)
    .type('application/problem+json')
    .header('cache-control', 'no-store')
    .send({ type: 'about:blank', title: p.title, status: p.status, code });
}

export interface IssuerServerDeps {
  /** Observation only (contract audits). */
  readonly onResponse?: HttpObserver;
  readonly config: IssuerConfig;
  readonly registry: RegistryClient;
  readonly key: SigningKey;
  readonly logger: Logger;
}

function parseBody(raw: unknown): { agentId: string; audienceAgentId: string } | null {
  if (typeof raw !== 'string') return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 2 || !isAgentId(o['agentId']) || !isAgentId(o['audienceAgentId']))
    return null;
  return { agentId: o['agentId'], audienceAgentId: o['audienceAgentId'] };
}

export async function buildIssuerServer(deps: IssuerServerDeps): Promise<FastifyInstance> {
  const app = createHttpServer(deps.logger, deps.onResponse);
  const jwks = JSON.stringify({ keys: [deps.key.publicJwk] });

  app.get('/.well-known/jwks.json', (_req, reply) =>
    reply.type('application/json').header('cache-control', 'public, max-age=60').send(jwks),
  );

  app.post('/v1/agent-tokens', async (request, reply) => {
    const authorization = request.headers.authorization;
    const body = parseBody(request.body);
    if (body === null) return problem(reply, 'VALIDATION_FAILED');
    if (body.agentId === body.audienceAgentId) return problem(reply, 'VALIDATION_FAILED');
    if (typeof authorization !== 'string' || !/^bearer\s+\S+/i.test(authorization)) {
      return problem(reply, 'UNAUTHENTICATED');
    }

    // 1. Ownership and status, decided by the Registry from the forwarded credential.
    const owned = await deps.registry.getOwnedAgent(body.agentId, new Secret(authorization));
    if (!owned.ok) {
      if (owned.code === 'UNAUTHORIZED') return problem(reply, 'UNAUTHENTICATED');
      if (owned.code === 'NOT_FOUND') return problem(reply, 'TOKEN_NOT_ISSUED');
      return problem(reply, 'REGISTRY_UNAVAILABLE');
    }
    if (owned.value.status !== 'ACTIVE') return problem(reply, 'TOKEN_NOT_ISSUED');

    // 2. The audience must be ACTIVE.
    const audience = await deps.registry.isActive(body.audienceAgentId);
    if (!audience.ok) return problem(reply, 'REGISTRY_UNAVAILABLE');
    if (!audience.value) return problem(reply, 'TOKEN_NOT_ISSUED');

    // 3. Sign.
    const iat = Math.floor(Date.now() / 1000); // always real system time (D-046)
    const exp = iat + TOKEN_LIFETIME_SECONDS;
    const jti = newId();
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: deps.key.kid, typ: 'JWT' })
      .setIssuer(deps.config.issuerUrl)
      .setSubject(body.agentId)
      .setAudience(body.audienceAgentId)
      .setIssuedAt(iat)
      .setNotBefore(iat)
      .setExpirationTime(exp)
      .setJti(jti)
      .sign(deps.key.privateKey);
    request.log.info(
      { sub: body.agentId, aud: body.audienceAgentId, jti, exp },
      'agent token issued',
    );
    return reply
      .type('application/json')
      .header('cache-control', 'no-store')
      .send({ token, tokenType: 'Bearer', expiresAt: new Date(exp * 1000).toISOString() });
  });

  await app.ready();
  return app;
}
