// SPDX-License-Identifier: Apache-2.0
// Replay-secret encryption (T028; D-017; data-model.md IdempotencyReplaySecret.ciphertext,
// IdempotencyReplaySecret.nonce, IdempotencyReplaySecret.key_id).
// AES-256-GCM (data-model.md proposal) with a random 96-bit nonce per secret. Keys come from
// configuration (environment or secret store), never from the database. The additional
// authenticated data binds each ciphertext to its idempotency scope, so rows cannot be swapped.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { ReplaySecretKeyConfig } from '../config/config.js';

const ALGORITHM = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface EncryptedSecret {
  /** Ciphertext followed by the 16-byte GCM authentication tag. */
  readonly ciphertext: Buffer;
  readonly nonce: Buffer;
  readonly keyId: string;
}

/** The idempotency scope a secret belongs to; used as AES-GCM additional authenticated data. */
export interface ReplaySecretScope {
  readonly ownerIssuer: string;
  readonly ownerSubject: string;
  readonly operation: string;
  readonly idempotencyKey: string;
  readonly agentId: string;
}

export class ReplaySecretError extends Error {
  public constructor() {
    // Deliberately uninformative: never reveal which check failed.
    super('Replay secret could not be decrypted');
    this.name = 'ReplaySecretError';
  }
}

function aadFor(scope: ReplaySecretScope): Buffer {
  return Buffer.from(
    JSON.stringify([
      scope.ownerIssuer,
      scope.ownerSubject,
      scope.operation,
      scope.idempotencyKey,
      scope.agentId,
    ]),
    'utf8',
  );
}

export interface ReplaySecretCipher {
  encrypt(plaintext: string, scope: ReplaySecretScope): EncryptedSecret;
  decrypt(secret: EncryptedSecret, scope: ReplaySecretScope): string;
}

export function createReplaySecretCipher(config: ReplaySecretKeyConfig): ReplaySecretCipher {
  for (const [id, key] of config.keys) {
    if (key.length !== 32) throw new Error(`Replay-secret key ${id} must be 256 bits`);
  }
  const activeKey = config.keys.get(config.activeKeyId);
  if (activeKey === undefined) throw new Error('Active replay-secret key is not configured');

  return {
    encrypt(plaintext, scope) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, activeKey, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(aadFor(scope));
      const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return {
        ciphertext: Buffer.concat([body, cipher.getAuthTag()]),
        nonce,
        keyId: config.activeKeyId,
      };
    },

    decrypt(secret, scope) {
      const key = config.keys.get(secret.keyId);
      if (
        key === undefined ||
        secret.nonce.length !== NONCE_BYTES ||
        secret.ciphertext.length <= TAG_BYTES
      ) {
        throw new ReplaySecretError();
      }
      try {
        const tag = secret.ciphertext.subarray(secret.ciphertext.length - TAG_BYTES);
        const body = secret.ciphertext.subarray(0, secret.ciphertext.length - TAG_BYTES);
        const decipher = createDecipheriv(ALGORITHM, key, secret.nonce, {
          authTagLength: TAG_BYTES,
        });
        decipher.setAAD(aadFor(scope));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
      } catch {
        throw new ReplaySecretError();
      }
    },
  };
}
