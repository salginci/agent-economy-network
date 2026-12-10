// Startup guard (T010; R-12, FR-022, C-001, Constitution VIII).
// Refuses to start a production or staging process with any local-only switch enabled, and refuses
// to start a production-like process without the configuration it needs.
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
    if (config.replaySecret === undefined)
      reasons.push('no replay-secret encryption key is configured');
    if (config.cursorSigningKey === undefined) reasons.push('no cursor signing key is configured');
    if (config.databaseUrl === undefined) reasons.push('no database URL is configured');
  }
  return reasons;
}

export function assertStartupAllowed(config: RegistryConfig): void {
  const reasons = startupRefusalReasons(config);
  if (reasons.length > 0) throw new StartupRefusedError(reasons);
}
