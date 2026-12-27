// SPDX-License-Identifier: Apache-2.0
// Pinned IANA Special-Use Domain Names snapshot (T039; FR-023, C-010, R-17).
// The CSV is vendored next to this file. Its SHA-256 is checked against the metadata at load time,
// so a modified or corrupted snapshot stops the process instead of silently weakening FR-023.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const SPECIAL_USE_CSV_PATH = path.resolve(
  import.meta.dirname,
  'data/special-use-domain.csv',
);
export const SPECIAL_USE_META_PATH = path.resolve(
  import.meta.dirname,
  'data/special-use-domain.meta.json',
);

export interface SpecialUseRegistryMeta {
  readonly source: string;
  readonly registryLastUpdated: string;
  readonly retrievedAt: string;
  readonly entries: number;
  readonly sha256: string;
}

export interface SpecialUseRegistry {
  readonly meta: SpecialUseRegistryMeta;
  /** Lowercase names without the trailing dot, including deprecated entries. */
  readonly names: readonly string[];
}

export class SpecialUseRegistryError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'SpecialUseRegistryError';
  }
}

/** Parses the IANA CSV ("Name,Reference"); names keep only the domain, without annotations. */
export function parseSpecialUseCsv(csv: string): string[] {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim() !== '');
  const [header, ...rows] = lines;
  if (header?.split(',')[0]?.trim() !== 'Name')
    throw new SpecialUseRegistryError('Unexpected CSV header');
  return rows.map((row) => {
    const field = row.split(',')[0] ?? '';
    // "eap-noob.arpa. (DEPRECATED)" → "eap-noob.arpa". Deprecated entries are still rejected.
    const name = field
      .replace(/\(.*?\)/g, '')
      .trim()
      .replace(/\.$/, '')
      .toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(name))
      throw new SpecialUseRegistryError(`Unexpected registry entry: ${field}`);
    return name;
  });
}

export function loadSpecialUseRegistry(
  csvPath: string = SPECIAL_USE_CSV_PATH,
  metaPath: string = SPECIAL_USE_META_PATH,
): SpecialUseRegistry {
  const bytes = readFileSync(csvPath);
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as SpecialUseRegistryMeta;
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== meta.sha256) {
    throw new SpecialUseRegistryError('Special-use registry snapshot checksum mismatch');
  }
  const names = parseSpecialUseCsv(bytes.toString('utf8'));
  if (names.length !== meta.entries) {
    throw new SpecialUseRegistryError('Special-use registry entry count does not match metadata');
  }
  return { meta, names: [...new Set(names)] };
}
