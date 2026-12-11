// Issuer signing key (Feature 002 T033; D-036). A new ES256 key pair is generated in memory at every
// start-up. The private key is non-extractable: it is never exported, persisted or logged. Only the
// public key is published through the JWKS.
import { calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK } from 'jose';

export interface SigningKey {
  readonly kid: string;
  readonly privateKey: CryptoKey;
  readonly publicJwk: JWK;
}

export async function generateSigningKey(): Promise<SigningKey> {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: false });
  const exported = await exportJWK(publicKey);
  const base = { kty: exported.kty, crv: exported.crv, x: exported.x, y: exported.y } as JWK;
  const kid = await calculateJwkThumbprint(base, 'sha256');
  return { kid, privateKey, publicJwk: { ...base, kid, alg: 'ES256', use: 'sig' } };
}
