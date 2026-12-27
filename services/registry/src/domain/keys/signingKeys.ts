// SPDX-License-Identifier: Apache-2.0
// Signing keys in the Registry (D-054, D-060-A, D-064): registration challenges, the first key of a new
// agent, revocation on deactivation and the public lookup receivers use. Private keys never arrive here.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import type { Principal } from '../../auth/principal.js';
import { ProblemError } from '../../api/problems.js';
import type { RateLimiter } from '../../api/rateLimit.js';
import {
  SIGNATURE_ALGORITHM,
  parsePublicJwk,
  thumbprintOf,
  verifyRegistrationProof,
  type PublicJwk,
} from '../../crypto/agentKeys.js';
import { withTransaction, type Queryable } from '../../persistence/db.js';
import { uuidv7 } from '../ids.js';
import { checkHostnameEligibility } from '../origin/eligibility.js';
import { normalizeOrigin } from '../origin/normalize.js';
import type { SpecialUseRegistry } from '../origin/specialUseRegistry.js';

export const CHALLENGE_LIFETIME_SECONDS = 10 * 60;
export const MAX_OPEN_CHALLENGES = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

export interface ChallengeDependencies {
  readonly pool: pg.Pool;
  readonly rateLimiter: RateLimiter;
  readonly specialUseRegistry: SpecialUseRegistry;
  readonly localDevelopmentEnabled: boolean;
  /** This Registry's own public origin, named in every proof (never taken from request headers). */
  readonly registryOrigin: string;
  readonly now?: () => Date;
}

export interface RegistrationChallengeView {
  readonly challengeId: string;
  readonly challenge: string;
  readonly expiresAt: string;
  readonly algorithm: typeof SIGNATURE_ALGORITHM;
  readonly registry: string;
  readonly ownerIssuer: string;
  readonly ownerSubject: string;
  readonly origin: string;
  readonly thumbprint: string;
}

export function requirePublicJwk(value: unknown): PublicJwk {
  const jwk = parsePublicJwk(value);
  if (jwk === null) throw new ProblemError('PUBLIC_KEY_REJECTED');
  return jwk;
}

export async function issueRegistrationChallenge(
  deps: ChallengeDependencies,
  principal: Principal,
  body: { readonly origin: string; readonly publicKey: unknown },
): Promise<RegistrationChallengeView> {
  const now = (deps.now ?? (() => new Date()))();
  await deps.rateLimiter.enforce(
    deps.pool,
    'key_challenge_owner',
    JSON.stringify([principal.issuer, principal.subject]),
  );
  const normalized = normalizeOrigin(body.origin, {
    localDevelopmentEnabled: deps.localDevelopmentEnabled,
  });
  if (!normalized.ok) throw new ProblemError('ORIGIN_INVALID', { reason: normalized.reason });
  if (!checkHostnameEligibility(normalized.origin, deps.specialUseRegistry).eligible)
    throw new ProblemError('ORIGIN_INVALID', { reason: 'HOSTNAME_RESERVED' });
  const thumbprint = thumbprintOf(requirePublicJwk(body.publicKey));

  const challengeId = uuidv7();
  const challenge = randomBytes(32).toString('base64url');
  const expires = Math.floor(now.getTime() / 1000) + CHALLENGE_LIFETIME_SECONDS;
  const expiresAt = new Date(expires * 1000);
  await withTransaction(deps.pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      JSON.stringify(['key_challenge', principal.issuer, principal.subject]),
    ]);
    const { rows } = await client.query<{ open: string }>(
      `SELECT count(*) AS open FROM agent_key_challenge
        WHERE owner_issuer = $1 AND owner_subject = $2 AND consumed_at IS NULL AND expires_at > $3`,
      [principal.issuer, principal.subject, now],
    );
    if (Number(rows[0]?.open) >= MAX_OPEN_CHALLENGES)
      throw new ProblemError('RATE_LIMITED', { retryAfterSeconds: CHALLENGE_LIFETIME_SECONDS });
    await client.query(
      `INSERT INTO agent_key_challenge (challenge_id, owner_issuer, owner_subject, canonical_origin,
                                        thumbprint, challenge_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        challengeId,
        principal.issuer,
        principal.subject,
        normalized.origin.canonicalOrigin,
        thumbprint,
        sha256(challenge),
        expiresAt,
        now,
      ],
    );
  });
  return {
    challengeId,
    challenge,
    expiresAt: expiresAt.toISOString(),
    algorithm: SIGNATURE_ALGORITHM,
    registry: deps.registryOrigin,
    ownerIssuer: principal.issuer,
    ownerSubject: principal.subject,
    origin: normalized.origin.canonicalOrigin,
    thumbprint,
  };
}

export interface KeyProof {
  readonly publicKey: unknown;
  readonly registrationChallengeId: string;
  readonly challenge: string;
  readonly proof: string;
}

export interface SigningKeyView {
  readonly keyId: string;
  readonly algorithm: typeof SIGNATURE_ALGORITHM;
  readonly status: 'ACTIVE';
}

/**
 * Validates the challenge and proof, then stores the agent's first ACTIVE key and consumes the
 * challenge. Runs inside the registration transaction: any failure commits neither agent nor key.
 */
export async function createFirstKey(
  client: Queryable,
  input: {
    readonly agentId: string;
    readonly principal: Principal;
    readonly canonicalOrigin: string;
    readonly registryOrigin: string;
    readonly proof: KeyProof;
    readonly now: Date;
  },
): Promise<SigningKeyView> {
  const { principal, proof, now } = input;
  const jwk = requirePublicJwk(proof.publicKey);
  const thumbprint = thumbprintOf(jwk);
  if (!UUID.test(proof.registrationChallengeId)) throw new ProblemError('KEY_PROOF_INVALID');
  // The row lock serializes two registrations that present the same challenge.
  const { rows } = await client.query<{
    canonical_origin: string;
    thumbprint: string;
    challenge_hash: Buffer;
    expires_at: Date;
    consumed_at: Date | null;
  }>(
    `SELECT canonical_origin, thumbprint, challenge_hash, expires_at, consumed_at
       FROM agent_key_challenge
      WHERE challenge_id = $1 AND owner_issuer = $2 AND owner_subject = $3 FOR UPDATE`,
    [proof.registrationChallengeId, principal.issuer, principal.subject],
  );
  const row = rows[0];
  if (row === undefined || row.consumed_at !== null) throw new ProblemError('KEY_PROOF_INVALID');
  if (row.expires_at.getTime() <= now.getTime()) throw new ProblemError('CHALLENGE_EXPIRED');
  const valid =
    row.canonical_origin === input.canonicalOrigin &&
    row.thumbprint === thumbprint &&
    timingSafeEqual(row.challenge_hash, sha256(proof.challenge)) &&
    verifyRegistrationProof(
      jwk,
      {
        registryOrigin: input.registryOrigin,
        ownerIssuer: principal.issuer,
        ownerSubject: principal.subject,
        canonicalOrigin: input.canonicalOrigin,
        challengeId: proof.registrationChallengeId,
        challenge: proof.challenge,
        thumbprint,
        expires: Math.floor(row.expires_at.getTime() / 1000),
      },
      proof.proof,
    );
  if (!valid) throw new ProblemError('KEY_PROOF_INVALID');

  const keyId = uuidv7();
  const inserted = await client.query(
    `INSERT INTO agent_signing_key (key_id, agent_id, algorithm, public_key_jwk, thumbprint, status, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, 'ACTIVE', $6) ON CONFLICT (thumbprint) DO NOTHING`,
    [keyId, input.agentId, SIGNATURE_ALGORITHM, JSON.stringify(jwk), thumbprint, now],
  );
  if (inserted.rowCount !== 1) throw new ProblemError('PUBLIC_KEY_ALREADY_USED');
  await client.query(
    `INSERT INTO agent_signing_key_event (agent_id, key_id, event_type, thumbprint, actor_type, occurred_at)
     VALUES ($1, $2, 'KEY_REGISTERED', $3, 'OWNER', $4)`,
    [input.agentId, keyId, thumbprint, now],
  );
  await client.query('UPDATE agent_key_challenge SET consumed_at = $2 WHERE challenge_id = $1', [
    proof.registrationChallengeId,
    now,
  ]);
  return { keyId, algorithm: SIGNATURE_ALGORITHM, status: 'ACTIVE' };
}

/** Deactivation ends the key in the same transaction (D-064). */
export async function revokeKeysOfDeactivatedAgent(
  client: Queryable,
  agentId: string,
  now: Date,
): Promise<void> {
  const { rows } = await client.query<{ key_id: string; thumbprint: string }>(
    `UPDATE agent_signing_key SET status = 'REVOKED', revoked_at = $2, revocation_reason = 'AGENT_DEACTIVATED'
      WHERE agent_id = $1 AND status = 'ACTIVE' RETURNING key_id, thumbprint`,
    [agentId, now],
  );
  for (const key of rows) {
    await client.query(
      `INSERT INTO agent_signing_key_event (agent_id, key_id, event_type, thumbprint, actor_type, occurred_at)
       VALUES ($1, $2, 'KEY_REVOKED', $3, 'OWNER', $4)`,
      [agentId, key.key_id, key.thumbprint, now],
    );
  }
}

export async function hasKeyHistory(client: Queryable, agentId: string): Promise<boolean> {
  const { rows } = await client.query(
    'SELECT 1 FROM agent_signing_key WHERE agent_id = $1 LIMIT 1',
    [agentId],
  );
  return rows.length > 0;
}

export interface PublicSigningKey {
  readonly agentId: string;
  readonly keyId: string;
  readonly algorithm: string;
  readonly publicKey: PublicJwk;
  readonly status: 'ACTIVE';
}

/** Agent status and key in one statement, so a receiver never sees a mixed state (§9.5). */
export async function findActiveSigningKey(
  client: Queryable,
  agentId: string,
): Promise<(PublicSigningKey & { ownerIssuer: string; ownerSubject: string }) | null> {
  const { rows } = await client.query<{
    key_id: string;
    algorithm: string;
    public_key_jwk: PublicJwk;
    owner_issuer: string;
    owner_subject: string;
  }>(
    `SELECT k.key_id, k.algorithm, k.public_key_jwk, a.owner_issuer, a.owner_subject
       FROM agent a JOIN agent_signing_key k ON k.agent_id = a.agent_id AND k.status = 'ACTIVE'
      WHERE a.agent_id = $1 AND a.status = 'ACTIVE'`,
    [agentId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  const { kty, crv, x, y } = row.public_key_jwk;
  return {
    agentId,
    keyId: row.key_id,
    algorithm: row.algorithm,
    publicKey: { kty, crv, x, y },
    status: 'ACTIVE',
    ownerIssuer: row.owner_issuer,
    ownerSubject: row.owner_subject,
  };
}
