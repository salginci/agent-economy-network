// SPDX-License-Identifier: Apache-2.0
// RFC 9421 Appendix B.1.3 and B.2.4 (published ecdsa-p256-sha256 example), against the signature
// primitive this profile uses (AC-21). Values copied from the RFC text with its line wrapping removed.
import { createPublicKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { publicJwkOf, verifyP256 } from '@aen/registry/crypto/agentKeys';

const publicKey = createPublicKey(`-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEqIVYZVLCrPZHGHjP17CTW0/+D9Lf
w0EkjqF7xB4FivAxzic30tMM4GF+hR6Dxh71Z50VGGdldkkDXZCnTNnoXQ==
-----END PUBLIC KEY-----
`);

const base = [
  '"@status": 200',
  '"content-type": application/json',
  '"content-digest": sha-512=:mEWXIS7MaLRuGgxOBdODa3xqM1XdEvxoYhvlCFJ41QJgJc4GTsPp29l5oGX69wWdXymyU0rjJuahq4l5aGgfLQ==:',
  '"content-length": 23',
  '"@signature-params": ("@status" "content-type" "content-digest" "content-length");created=1618884473;keyid="test-key-ecc-p256"',
].join('\n');

const signature = Buffer.from(
  'wNmSUAhwb5LxtOtOpNa6W5xj067m5hFrj0XQ4fvpaCLx0NKocgPquLgyahnzDnDAUy5eCdlYUEkLIj+32oiasw==',
  'base64',
);

describe('RFC 9421 B.2.4', () => {
  it('verifies the published signature and rejects a changed base', () => {
    expect(verifyP256(publicJwkOf(publicKey), base, signature)).toBe(true);
    expect(verifyP256(publicJwkOf(publicKey), base.replace('200', '201'), signature)).toBe(false);
  });
});
