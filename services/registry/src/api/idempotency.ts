// SPDX-License-Identifier: Apache-2.0
// Idempotency service (T029; FR-014, D-017; data-model.md §1.6, §1.7).
// - `Idempotency-Key` is required: 8–128 visible ASCII characters.
// - The same key with the same request (method, path, canonical body) replays the stored response.
// - The same key with a different request → 409 IDEMPOTENCY_KEY_REUSED.
// - Records live 24 h and are purged afterwards.
// - A challenge value is never stored in the replay body. If a replay must return it, the value is
//   kept only as an AES-256-GCM replay secret (crypto/replaySecret.ts) and re-attached on replay.
import { createHash } from 'node:crypto';
import type { ReplaySecretCipher } from '../crypto/replaySecret.js';
import type { Queryable } from '../persistence/db.js';
import { ProblemError } from './problems.js';

export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
const KEY_PATTERN = /^[\x21-\x7E]{8,128}$/;

export interface IdempotencyScope {
  readonly ownerIssuer: string;
  readonly ownerSubject: string;
  readonly operation: string;
  readonly idempotencyKey: string;
}

export type IdempotencyLookup =
  | { readonly kind: 'new' }
  | {
      readonly kind: 'replay';
      readonly status: number;
      readonly body: unknown;
      readonly agentId: string | null;
      /** Decrypted replay secret, when the original response carried one. */
      readonly secret: string | null;
    };

export interface IdempotentResult {
  readonly status: number;
  /** Stored response body. Must not contain `secret`. */
  readonly body: unknown;
  readonly agentId?: string;
  /** Value to re-attach on replay (for example the challenge value). Stored encrypted only. */
  readonly secret?: string;
}

/** Validates the `Idempotency-Key` header; throws a 400 VALIDATION_FAILED problem otherwise. */
export function parseIdempotencyKey(header: unknown): string {
  if (typeof header !== 'string' || !KEY_PATTERN.test(header)) {
    throw new ProblemError('VALIDATION_FAILED', {
      errors: [{ field: 'Idempotency-Key', message: 'must be 8 to 128 visible ASCII characters' }],
    });
  }
  return header;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** SHA-256 over method, path and canonicalized JSON body. */
export function computeRequestDigest(method: string, path: string, body: unknown): Buffer {
  return createHash('sha256')
    .update(`${method.toUpperCase()}\n${path}\n${canonicalJson(body)}`)
    .digest();
}

interface StoredRecord {
  request_digest: Buffer;
  response_status: number;
  response_body: unknown;
  agent_id: string | null;
  expired: boolean;
}

export interface IdempotencyServiceOptions {
  readonly cipher?: ReplaySecretCipher;
  readonly now?: () => Date;
}

/** Deletes at most `limit` expired replay secrets and `limit` expired records. */
export async function purgeExpiredIdempotency(
  client: Queryable,
  now: Date,
  limit: number | null = null,
): Promise<{ records: number; secrets: number }> {
  const purge = async (table: 'idempotency_replay_secret' | 'idempotency_record') => {
    const result = await client.query(
      `DELETE FROM ${table} WHERE ctid = ANY(ARRAY(
         SELECT ctid FROM ${table} WHERE expires_at <= $1 LIMIT $2))`,
      [now, limit],
    );
    return result.rowCount ?? 0;
  };
  const secrets = await purge('idempotency_replay_secret');
  return { records: await purge('idempotency_record'), secrets };
}

export class IdempotencyService {
  private readonly cipher: ReplaySecretCipher | undefined;
  private readonly now: () => Date;

  public constructor(options: IdempotencyServiceOptions = {}) {
    this.cipher = options.cipher;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Must be called inside the transaction that performs the operation. Serializes concurrent use of
   * the same key with a transaction-scoped advisory lock, then returns `new` or a `replay`.
   */
  public async begin(
    client: Queryable,
    scope: IdempotencyScope,
    digest: Buffer,
  ): Promise<IdempotencyLookup> {
    parseIdempotencyKey(scope.idempotencyKey);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      JSON.stringify([
        'idempotency',
        scope.ownerIssuer,
        scope.ownerSubject,
        scope.operation,
        scope.idempotencyKey,
      ]),
    ]);
    const { rows } = await client.query<StoredRecord>(
      `SELECT request_digest, response_status, response_body, agent_id, expires_at <= $5 AS expired
         FROM idempotency_record
        WHERE owner_issuer = $1 AND owner_subject = $2 AND operation = $3 AND idempotency_key = $4`,
      [scope.ownerIssuer, scope.ownerSubject, scope.operation, scope.idempotencyKey, this.now()],
    );
    const record = rows[0];
    if (record === undefined) return { kind: 'new' };
    if (record.expired) {
      await this.deleteRecord(client, scope);
      return { kind: 'new' };
    }
    if (!record.request_digest.equals(digest)) throw new ProblemError('IDEMPOTENCY_KEY_REUSED');
    return {
      kind: 'replay',
      status: record.response_status,
      body: record.response_body,
      agentId: record.agent_id,
      secret: await this.readSecret(client, scope, record.agent_id),
    };
  }

  /** Stores the outcome of a new operation, in the same transaction that performed it. */
  public async complete(
    client: Queryable,
    scope: IdempotencyScope,
    digest: Buffer,
    result: IdempotentResult,
  ): Promise<void> {
    const serializedBody = JSON.stringify(result.body);
    if (result.secret !== undefined && serializedBody.includes(result.secret)) {
      throw new Error('Idempotent response bodies must not contain the replay secret');
    }
    const now = this.now();
    const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_SECONDS * 1000);
    await client.query(
      `INSERT INTO idempotency_record
         (owner_issuer, owner_subject, operation, idempotency_key, agent_id, request_digest,
          response_status, response_body, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
      [
        scope.ownerIssuer,
        scope.ownerSubject,
        scope.operation,
        scope.idempotencyKey,
        result.agentId ?? null,
        digest,
        result.status,
        serializedBody,
        now,
        expiresAt,
      ],
    );
    if (result.secret === undefined) return;
    if (this.cipher === undefined || result.agentId === undefined) {
      throw new Error('Storing a replay secret requires a cipher and an agent id');
    }
    const encrypted = this.cipher.encrypt(result.secret, { ...scope, agentId: result.agentId });
    await client.query(
      `INSERT INTO idempotency_replay_secret
         (owner_issuer, owner_subject, operation, idempotency_key, agent_id, ciphertext, nonce, key_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        scope.ownerIssuer,
        scope.ownerSubject,
        scope.operation,
        scope.idempotencyKey,
        result.agentId,
        encrypted.ciphertext,
        encrypted.nonce,
        encrypted.keyId,
        expiresAt,
      ],
    );
  }

  /** Deletes expired records and replay secrets. Returns the number of rows removed. */
  public async purgeExpired(client: Queryable): Promise<{ records: number; secrets: number }> {
    return purgeExpiredIdempotency(client, this.now());
  }

  /** Deletes every replay secret for an agent (supersession or deactivation, C-012). */
  public async deleteSecretsForAgent(client: Queryable, agentId: string): Promise<number> {
    const result = await client.query('DELETE FROM idempotency_replay_secret WHERE agent_id = $1', [
      agentId,
    ]);
    return result.rowCount ?? 0;
  }

  private async deleteRecord(client: Queryable, scope: IdempotencyScope): Promise<void> {
    await client.query(
      `DELETE FROM idempotency_record
        WHERE owner_issuer = $1 AND owner_subject = $2 AND operation = $3 AND idempotency_key = $4`,
      [scope.ownerIssuer, scope.ownerSubject, scope.operation, scope.idempotencyKey],
    );
  }

  private async readSecret(
    client: Queryable,
    scope: IdempotencyScope,
    agentId: string | null,
  ): Promise<string | null> {
    if (agentId === null) return null;
    const { rows } = await client.query<{ ciphertext: Buffer; nonce: Buffer; key_id: string }>(
      `SELECT ciphertext, nonce, key_id FROM idempotency_replay_secret
        WHERE owner_issuer = $1 AND owner_subject = $2 AND operation = $3 AND idempotency_key = $4
          AND expires_at > $5`,
      [scope.ownerIssuer, scope.ownerSubject, scope.operation, scope.idempotencyKey, this.now()],
    );
    const row = rows[0];
    if (row === undefined || this.cipher === undefined) return null;
    return this.cipher.decrypt(
      { ciphertext: row.ciphertext, nonce: row.nonce, keyId: row.key_id },
      { ...scope, agentId },
    );
  }
}
