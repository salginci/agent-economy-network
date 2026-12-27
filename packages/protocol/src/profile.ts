// SPDX-License-Identifier: Apache-2.0
// Deployment profiles. An unset or unknown value means production, so the strict rules apply.
export const ENVIRONMENT_PROFILES = ['production', 'staging', 'local', 'test'] as const;

export type EnvironmentProfile = (typeof ENVIRONMENT_PROFILES)[number];

/** A missing or unknown profile resolves to `production` (fail safe, R-12). */
export function resolveProfile(raw: string | undefined): EnvironmentProfile {
  const value = raw?.trim().toLowerCase();
  return (ENVIRONMENT_PROFILES as readonly string[]).includes(value ?? '')
    ? (value as EnvironmentProfile)
    : 'production';
}

export function isProductionLike(profile: EnvironmentProfile): boolean {
  return profile === 'production' || profile === 'staging';
}
