// SPDX-License-Identifier: Apache-2.0
// T031 entry point: startup guard and principal-verifier selection (no listening, no network).
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/config/config.js';
import { StartupRefusedError } from '../../../src/config/startupGuard.js';
import { createPrincipalVerifier, main } from '../../../src/main.js';

describe('main', () => {
  it('refuses to start production with local-only switches, before opening any socket', async () => {
    await expect(
      main({ AEN_ENVIRONMENT_PROFILE: 'production', AEN_LOCAL_DEVELOPMENT_ENABLED: 'true' }),
    ).rejects.toBeInstanceOf(StartupRefusedError);
    await expect(main({ AEN_LOCAL_DEVELOPMENT_ENABLED: 'true' })).rejects.toBeInstanceOf(
      StartupRefusedError,
    );
  });
});

describe('createPrincipalVerifier', () => {
  it('uses the mock adapter only when it is enabled in a local profile', async () => {
    const verifier = createPrincipalVerifier(
      loadConfig({ AEN_ENVIRONMENT_PROFILE: 'local', AEN_AUTH_MOCK_PRINCIPAL_ENABLED: 'true' }),
    );
    await expect(verifier.verify(undefined)).resolves.toBeNull();
  });

  it('requires issuer allowlist, audience and JWKS URL for the JWT adapter', () => {
    expect(() =>
      createPrincipalVerifier(loadConfig({ AEN_ENVIRONMENT_PROFILE: 'local' })),
    ).toThrow();
    expect(() =>
      createPrincipalVerifier(
        loadConfig({
          AEN_ENVIRONMENT_PROFILE: 'local',
          AEN_AUTH_ISSUER_ALLOWLIST: 'https://issuer.aen-test.invalid',
          AEN_AUTH_AUDIENCE: 'aen',
          AEN_AUTH_JWKS_URL: 'https://issuer.aen-test.invalid/jwks',
        }),
      ),
    ).not.toThrow(); // the remote key set is only fetched on first verification
  });
});
