// SPDX-License-Identifier: Apache-2.0
// T035: hostname eligibility and the pinned IANA snapshot (FR-023, C-010, R-17).
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkHostnameEligibility } from '../../../src/domain/origin/eligibility.js';
import { normalizeOrigin, type NormalizedOrigin } from '../../../src/domain/origin/normalize.js';
import {
  SPECIAL_USE_CSV_PATH,
  SPECIAL_USE_META_PATH,
  SpecialUseRegistryError,
  loadSpecialUseRegistry,
} from '../../../src/domain/origin/specialUseRegistry.js';

const registry = loadSpecialUseRegistry();

function origin(input: string, localDevelopmentEnabled = false): NormalizedOrigin {
  const r = normalizeOrigin(input, { localDevelopmentEnabled });
  if (!r.ok) throw new Error(`${input} did not normalize: ${r.reason}`);
  return r.origin;
}

const eligible = (input: string, local = false): boolean =>
  checkHostnameEligibility(origin(input, local), registry).eligible;

describe('pinned IANA Special-Use Domain Names snapshot', () => {
  it('loads 42 entries with a verified checksum, including deprecated entries', () => {
    expect(registry.meta.entries).toBe(42);
    expect(registry.meta.registryLastUpdated).toBe('2026-05-22');
    expect(registry.names).toEqual(
      expect.arrayContaining([
        'local',
        'test',
        'invalid',
        'example',
        'example.com',
        'example.net',
        'example.org',
        'localhost',
        'onion',
        'alt',
        'home.arpa',
        'eap-noob.arpa',
      ]),
    );
    expect(registry.names.every((n) => n === n.toLowerCase() && !n.endsWith('.'))).toBe(true);
  });

  it('refuses a modified snapshot', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aen-sud-'));
    const csv = path.join(dir, 'special-use-domain.csv');
    const meta = path.join(dir, 'special-use-domain.meta.json');
    copyFileSync(SPECIAL_USE_META_PATH, meta);
    writeFileSync(csv, 'Name,Reference\nalt.,[RFC 9476]\n');
    expect(() => loadSpecialUseRegistry(csv, meta)).toThrow(SpecialUseRegistryError);
    copyFileSync(SPECIAL_USE_CSV_PATH, csv);
    expect(() => loadSpecialUseRegistry(csv, meta)).not.toThrow();
  });
});

describe('hostname eligibility (FR-023)', () => {
  it('accepts ordinary public hostnames', () => {
    expect(eligible('https://market.shop-demo.net')).toBe(true);
    expect(eligible('https://xn--bcher-kva.shop-demo.net')).toBe(true);
    expect(eligible('https://localhost-tools.shop-demo.net')).toBe(true); // not under .localhost
    expect(eligible('https://my-example.com')).toBe(true); // not under example.com
  });

  it('rejects single-label hostnames', () => {
    for (const host of ['intranet', 'shop', 'xn--bcher-kva'])
      expect(eligible(`https://${host}`)).toBe(false);
  });

  it('rejects localhost and every *.localhost in production, and *.localhost even in local mode', () => {
    expect(eligible('https://localhost')).toBe(false);
    expect(eligible('https://app.localhost')).toBe(false);
    expect(eligible('https://a.b.localhost')).toBe(false);
    expect(eligible('http://localhost:8080', true)).toBe(true); // exact localhost, LOCAL_DEV only
    expect(eligible('https://localhost', true)).toBe(false); // https localhost is not the FR-022 exception
    expect(eligible('https://app.localhost', true)).toBe(false);
  });

  it('rejects .internal and its subdomains (ICANN private use)', () => {
    expect(eligible('https://internal')).toBe(false);
    expect(eligible('https://svc.internal')).toBe(false);
    expect(eligible('https://a.b.internal')).toBe(false);
  });

  it('rejects every IANA special-use entry and a subdomain of each', () => {
    for (const name of registry.names) {
      if (name === 'localhost') continue; // covered above
      const hostOk = !name.includes('.') ? `https://${name}` : `https://${name}`;
      expect(eligible(hostOk), name).toBe(false);
      expect(eligible(`https://sub.${name}`), `sub.${name}`).toBe(false);
    }
  });

  it('covers the spec examples (US-001 scenario 8)', () => {
    for (const host of [
      'shop.local',
      'a.test',
      'x.invalid',
      'market.example',
      'www.example.com',
      'example.net',
      'example.org',
      'svc.internal',
    ]) {
      expect(eligible(`https://${host}`), host).toBe(false);
    }
  });
});
