// SPDX-License-Identifier: Apache-2.0
// D-026: production code never imports test support, so the entry points cannot select the
// test-only fetcher factory or any other test seam.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '../../../src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith('.ts') ? [full] : [];
  });
}

describe('test-only seams', () => {
  it('no file under src/ imports test support or the test fetcher factory', () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      /from ['"][^'"]*(test\/support|testFetchers)/.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('no file under src/ reads an environment variable that could enable a fetch override', () => {
    const offenders = sourceFiles(SRC).filter(
      (file) =>
        /(OVERRIDE|EXTRA_CA|CONNECT_PORT)/.test(readFileSync(file, 'utf8')) &&
        /process\.env|env\[/.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
