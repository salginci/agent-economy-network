// SPDX-License-Identifier: Apache-2.0
// Hostname eligibility (T041; FR-023, C-010, D-013).
// Applied after normalization and before any challenge is issued. Rejects:
//   - single-label hostnames;
//   - `localhost` and every `*.localhost` (exact `localhost` is allowed only as a LOCAL_DEV origin,
//     which normalization produces only when local development is enabled, FR-022);
//   - names equal to, or under, an entry of the pinned IANA Special-Use Domain Names snapshot;
//   - `internal` and `*.internal` (ICANN private-use TLD; not an IANA special-use entry).
import type { NormalizedOrigin } from './normalize.js';
import type { SpecialUseRegistry } from './specialUseRegistry.js';

export type EligibilityResult =
  { readonly eligible: true } | { readonly eligible: false; readonly rule: string };

function isUnder(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

export function checkHostnameEligibility(
  origin: NormalizedOrigin,
  registry: SpecialUseRegistry,
): EligibilityResult {
  const { host, originKind } = origin;
  if (originKind === 'LOCAL_DEV' && host === 'localhost') return { eligible: true };
  if (isUnder(host, 'localhost')) return { eligible: false, rule: 'localhost' };
  if (!host.includes('.')) return { eligible: false, rule: 'single-label' };
  if (isUnder(host, 'internal')) return { eligible: false, rule: 'icann-internal' };
  for (const name of registry.names) {
    if (isUnder(host, name)) return { eligible: false, rule: 'iana-special-use' };
  }
  return { eligible: true };
}
