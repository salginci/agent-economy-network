// SPDX-License-Identifier: Apache-2.0
// Development-only mock principal adapter (T023; C-001, R-12).
// Refuses to be constructed unless the profile is `local` or `test` AND the mock principal switch is
// explicitly enabled. Token format: `Bearer mock.<base64url(JSON {"iss","sub"})>`.
import type { RegistryConfig } from '../config/config.js';
import { isProductionLike } from '../config/config.js';
import type { Principal, PrincipalVerifier } from './principal.js';

const PREFIX = 'mock.';

export function encodeMockToken(principal: Principal): string {
  return (
    PREFIX +
    Buffer.from(JSON.stringify({ iss: principal.issuer, sub: principal.subject })).toString(
      'base64url',
    )
  );
}

export function createMockPrincipalVerifier(config: RegistryConfig): PrincipalVerifier {
  if (isProductionLike(config.profile) || !config.mockPrincipalEnabled) {
    throw new Error(
      'The mock principal adapter is only available in enabled local or test profiles',
    );
  }
  return {
    verify(header) {
      const match =
        typeof header === 'string' ? /^Bearer (mock\.[A-Za-z0-9_-]+)$/.exec(header.trim()) : null;
      const token = match?.[1];
      if (token === undefined) return Promise.resolve(null);
      try {
        const parsed: unknown = JSON.parse(
          Buffer.from(token.slice(PREFIX.length), 'base64url').toString('utf8'),
        );
        if (parsed === null || typeof parsed !== 'object') return Promise.resolve(null);
        const { iss, sub } = parsed as { iss?: unknown; sub?: unknown };
        if (typeof iss !== 'string' || typeof sub !== 'string' || iss === '' || sub === '') {
          return Promise.resolve(null);
        }
        return Promise.resolve({ issuer: iss, subject: sub });
      } catch {
        return Promise.resolve(null);
      }
    },
  };
}
