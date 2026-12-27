// SPDX-License-Identifier: Apache-2.0
// Simulated DNS adapter (T057; FR-022, R-07, R-12, Constitution IX).
// A deterministic in-process TXT zone, seeded explicitly by tests or local tooling. Proofs made with
// it are labelled SIMULATED (the challenge's truth label). It can only be constructed in an
// explicitly enabled local or test profile.
import { isProductionLike, type RegistryConfig } from '../config/config.js';
import type { TxtResolve } from './txtVerifier.js';

export class SimulatedDnsZone {
  private readonly records = new Map<string, string[][]>();

  public setTxt(name: string, values: readonly string[]): void {
    this.records.set(
      name.toLowerCase(),
      values.map((v) => [v]),
    );
  }

  /** Adds a TXT record to `name` (a name may hold several records, as in real DNS). */
  public addTxt(name: string, value: string): void {
    const key = name.toLowerCase();
    this.records.set(key, [...(this.records.get(key) ?? []), [value]]);
  }

  public clear(name?: string): void {
    if (name === undefined) this.records.clear();
    else this.records.delete(name.toLowerCase());
  }

  public resolve: TxtResolve = (name) => {
    const records = this.records.get(name.toLowerCase());
    if (records === undefined) {
      return Promise.reject(
        Object.assign(new Error(`queryTxt ENODATA ${name}`), { code: 'ENODATA' }),
      );
    }
    return Promise.resolve(records.map((r) => [...r]));
  };
}

export function createSimulatedTxtResolve(
  config: Pick<RegistryConfig, 'profile' | 'simulatedDnsEnabled'>,
  zone: SimulatedDnsZone,
): TxtResolve {
  if (isProductionLike(config.profile) || !config.simulatedDnsEnabled) {
    throw new Error(
      'The Simulated DNS adapter is only available in enabled local or test profiles',
    );
  }
  return zone.resolve;
}
