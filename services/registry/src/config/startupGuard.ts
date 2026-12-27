// SPDX-License-Identifier: Apache-2.0
// Startup guard (T010; R-12, FR-022, C-001, Constitution VIII).
// Refuses to start a production or staging process with any local-only switch enabled, and refuses
// to start a production-like process without the configuration it needs.
import { isIPv4 } from 'node:net';
import { isProductionLike, type RegistryConfig } from './config.js';

export class StartupRefusedError extends Error {
  public readonly reasons: readonly string[];

  public constructor(reasons: readonly string[]) {
    super(`Registry startup refused: ${reasons.join('; ')}`);
    this.name = 'StartupRefusedError';
    this.reasons = reasons;
  }
}

/** Returns the reasons startup must be refused; an empty array means startup is allowed. */
export function startupRefusalReasons(config: RegistryConfig): string[] {
  const reasons: string[] = [];
  if (isProductionLike(config.profile)) {
    if (config.localDevelopmentEnabled) reasons.push('local development mode is enabled');
    if (config.mockPrincipalEnabled) reasons.push('the mock principal adapter is enabled');
    if (config.simulatedDnsEnabled) reasons.push('the Simulated DNS adapter is enabled');
    if (config.auth.issuers.length === 0) reasons.push('no OIDC issuer allowlist is configured');
    if (config.auth.audience === undefined) reasons.push('no OIDC audience is configured');
    if (config.auth.jwksUrl === undefined) reasons.push('no JWKS URL is configured');
    // A plain-http key set is how a local test issuer is served; never accept one here.
    else if (!config.auth.jwksUrl.startsWith('https://'))
      reasons.push('the JWKS URL does not use https');
    if (config.replaySecret === undefined)
      reasons.push('no replay-secret encryption key is configured');
    if (config.cursorSigningKey === undefined) reasons.push('no cursor signing key is configured');
    if (config.databaseUrl === undefined) reasons.push('no database URL is configured');
  }
  // D-068: the simulated sign-in lets any caller claim any owner, so it is served on loopback only.
  if (config.mockPrincipalEnabled && !isLoopbackHost(config.http.host))
    reasons.push(
      'the mock principal adapter is enabled and AEN_HTTP_HOST is not a loopback address (use 127.0.0.1, ::1 or localhost)',
    );
  return reasons;
}

const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' || host === '::1' || (isIPv4(host) && host.startsWith('127.'));

/** One line per simulation that is switched on, for the start-up log. Empty in production. */
export function simulationNotices(config: RegistryConfig): string[] {
  const notices: string[] = [];
  if (config.mockPrincipalEnabled)
    notices.push(
      'DEVELOPMENT ONLY: owner sign-in is SIMULATED (mock principal). Any caller can claim any owner.',
    );
  if (config.simulatedDnsEnabled)
    notices.push(
      'DEVELOPMENT ONLY: DNS ownership proof is SIMULATED. It does not show control of a domain.',
    );
  return notices;
}

export function assertStartupAllowed(config: RegistryConfig): void {
  const reasons = startupRefusalReasons(config);
  if (reasons.length > 0) throw new StartupRefusedError(reasons);
}
