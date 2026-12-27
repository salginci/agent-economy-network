// SPDX-License-Identifier: Apache-2.0
// Agent signing keys and the registration proof (D-054, D-060-A, D-064; D-055 specification §5.2, §7.4).
// Shared by the Registry, which verifies, and the agents, which sign. Node crypto only.
import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

export const SIGNATURE_ALGORITHM = 'ecdsa-p256-sha256';

export interface PublicJwk {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
}

const COORDINATE = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE_B64U = /^[A-Za-z0-9_-]{86}$/;

const canonicalCoordinate = (v: unknown): v is string =>
  typeof v === 'string' &&
  COORDINATE.test(v) &&
  Buffer.from(v, 'base64url').toString('base64url') === v;

/**
 * The key if `value` is a JWK with exactly kty, crv, x and y naming a point on P-256, else null.
 * A private member (`d`) or any other member rejects the whole key.
 */
export function parsePublicJwk(value: unknown): PublicJwk | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const jwk = value as Record<string, unknown>;
  if (Object.keys(jwk).sort().join() !== 'crv,kty,x,y') return null;
  const { kty, crv, x, y } = jwk;
  if (kty !== 'EC' || crv !== 'P-256' || !canonicalCoordinate(x) || !canonicalCoordinate(y))
    return null;
  const parsed: PublicJwk = { kty, crv, x, y };
  try {
    publicKeyOf(parsed); // OpenSSL refuses a point that is not on the curve
  } catch {
    return null;
  }
  return parsed;
}

export function publicKeyOf(jwk: PublicJwk): KeyObject {
  return createPublicKey({ key: { ...jwk }, format: 'jwk' });
}

/** The public JWK of a private or public P-256 key object. */
export function publicJwkOf(key: KeyObject): PublicJwk {
  const exported = (key.type === 'private' ? createPublicKey(key) : key).export({ format: 'jwk' });
  const parsed = parsePublicJwk({
    kty: exported.kty,
    crv: exported.crv,
    x: exported.x,
    y: exported.y,
  });
  if (parsed === null) throw new Error('The key is not a P-256 key');
  return parsed;
}

/** RFC 7638 SHA-256 thumbprint, base64url without padding. */
export function thumbprintOf(jwk: PublicJwk): string {
  return createHash('sha256')
    .update(`{"crv":"${jwk.crv}","kty":"${jwk.kty}","x":"${jwk.x}","y":"${jwk.y}"}`)
    .digest('base64url');
}

/** 64-byte r||s (IEEE P1363) over `data`. */
export function signP256(privateKey: KeyObject, data: string): Buffer {
  return sign('sha256', Buffer.from(data), { key: privateKey, dsaEncoding: 'ieee-p1363' });
}

/** DER and every other length are rejected. */
export function verifyP256(jwk: PublicJwk, data: string, signature: Buffer): boolean {
  if (signature.length !== 64) return false;
  return verify(
    'sha256',
    Buffer.from(data),
    { key: publicKeyOf(jwk), dsaEncoding: 'ieee-p1363' },
    signature,
  );
}

export interface RegistrationProofInput {
  readonly registryOrigin: string;
  readonly ownerIssuer: string;
  readonly ownerSubject: string;
  readonly canonicalOrigin: string;
  readonly challengeId: string;
  readonly challenge: string;
  readonly thumbprint: string;
  /** Unix seconds. */
  readonly expires: number;
}

/** Eleven lines joined with LF, no trailing LF. Issuer and subject are encoded so they cannot add lines. */
export function registrationProofPayload(input: RegistrationProofInput): string {
  const b64 = (v: string): string => Buffer.from(v, 'utf8').toString('base64url');
  return [
    'AEN-KEY-PROOF-V1',
    'operation: register-agent',
    `algorithm: ${SIGNATURE_ALGORITHM}`,
    `registry: ${input.registryOrigin}`,
    `owner-issuer: ${b64(input.ownerIssuer)}`,
    `owner-subject: ${b64(input.ownerSubject)}`,
    `origin: ${input.canonicalOrigin}`,
    `challenge-id: ${input.challengeId}`,
    `challenge: ${input.challenge}`,
    `new-key-thumbprint: ${input.thumbprint}`,
    `expires: ${input.expires}`,
  ].join('\n');
}

export const signRegistrationProof = (
  privateKey: KeyObject,
  input: RegistrationProofInput,
): string => signP256(privateKey, registrationProofPayload(input)).toString('base64url');

export function verifyRegistrationProof(
  jwk: PublicJwk,
  input: RegistrationProofInput,
  proof: string,
): boolean {
  if (!SIGNATURE_B64U.test(proof)) return false;
  return verifyP256(jwk, registrationProofPayload(input), Buffer.from(proof, 'base64url'));
}
