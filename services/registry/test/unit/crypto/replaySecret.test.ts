// SPDX-License-Identifier: Apache-2.0
// T027: replay-secret encryption (D-017).
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ReplaySecretError,
  createReplaySecretCipher,
  type ReplaySecretScope,
} from '../../../src/crypto/replaySecret.js';

const scope: ReplaySecretScope = {
  ownerIssuer: 'https://issuer.test.invalid',
  ownerSubject: 'owner-1',
  operation: 'register',
  idempotencyKey: 'key-00000001',
  agentId: '01938b6e-0000-7000-8000-000000000001',
};
const plaintext = 'aen-verification=Q2hhbGxlbmdlVmFsdWVGb3JUZXN0c09ubHkxMjM0NTY3OA';

function keys(...ids: string[]): Map<string, Buffer> {
  return new Map(ids.map((id) => [id, randomBytes(32)]));
}

describe('replay-secret cipher', () => {
  it('round-trips a challenge value with AES-256-GCM', () => {
    const cipher = createReplaySecretCipher({ activeKeyId: 'k1', keys: keys('k1') });
    const secret = cipher.encrypt(plaintext, scope);
    expect(secret.keyId).toBe('k1');
    expect(secret.nonce).toHaveLength(12);
    expect(cipher.decrypt(secret, scope)).toBe(plaintext);
  });

  it('never stores the plaintext in the encrypted row', () => {
    const cipher = createReplaySecretCipher({ activeKeyId: 'k1', keys: keys('k1') });
    const secret = cipher.encrypt(plaintext, scope);
    const stored = Buffer.concat([secret.ciphertext, secret.nonce, Buffer.from(secret.keyId)]);
    expect(stored.includes(Buffer.from(plaintext))).toBe(false);
    expect(stored.includes(Buffer.from(plaintext.slice(17, 40)))).toBe(false);
  });

  it('uses a fresh nonce for every encryption', () => {
    const cipher = createReplaySecretCipher({ activeKeyId: 'k1', keys: keys('k1') });
    const a = cipher.encrypt(plaintext, scope);
    const b = cipher.encrypt(plaintext, scope);
    expect(a.nonce.equals(b.nonce)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it('encrypts with the active key and still decrypts with older configured keys', () => {
    const shared = keys('old', 'new');
    const oldCipher = createReplaySecretCipher({ activeKeyId: 'old', keys: shared });
    const newCipher = createReplaySecretCipher({ activeKeyId: 'new', keys: shared });
    const legacy = oldCipher.encrypt(plaintext, scope);
    expect(newCipher.encrypt(plaintext, scope).keyId).toBe('new');
    expect(newCipher.decrypt(legacy, scope)).toBe(plaintext);
  });

  it('rejects an unknown key id, tampering, a wrong key, or a different scope uniformly', () => {
    const cipher = createReplaySecretCipher({ activeKeyId: 'k1', keys: keys('k1') });
    const other = createReplaySecretCipher({ activeKeyId: 'k1', keys: keys('k1') });
    const secret = cipher.encrypt(plaintext, scope);
    const tampered = Buffer.from(secret.ciphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    const failures = [
      () => cipher.decrypt({ ...secret, keyId: 'k2' }, scope),
      () => cipher.decrypt({ ...secret, ciphertext: tampered }, scope),
      () => other.decrypt(secret, scope),
      () => cipher.decrypt(secret, { ...scope, agentId: '01938b6e-0000-7000-8000-000000000002' }),
      () => cipher.decrypt(secret, { ...scope, ownerSubject: 'owner-2' }),
    ];
    for (const fail of failures) {
      expect(fail).toThrow(ReplaySecretError);
      expect(fail).toThrow('Replay secret could not be decrypted');
    }
  });

  it('refuses keys that are not 256 bits', () => {
    expect(() =>
      createReplaySecretCipher({ activeKeyId: 'k1', keys: new Map([['k1', randomBytes(16)]]) }),
    ).toThrow();
  });
});
