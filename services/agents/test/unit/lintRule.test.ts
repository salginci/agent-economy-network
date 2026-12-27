// SPDX-License-Identifier: Apache-2.0
// T007: production agent code must never import test-only seams (standing rule; D-038). The fixture
// sources below are linted as if they lived under src/ and must fail the no-restricted-imports rule;
// the same imports are allowed from test/.
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const eslint = new ESLint({ cwd: root });

async function restrictedImportErrors(source: string, relativePath: string): Promise<number> {
  const [result] = await eslint.lintText(source, { filePath: path.join(root, relativePath) });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports').length;
}

const violations = [
  "import { startPostgres } from '@aen/registry/test-support/postgres';\nexport const x = startPostgres;\n",
  "import { createTestHttpsFetcher } from '@aen/registry/test-support/testFetchers';\nexport const x = createTestHttpsFetcher;\n",
  "import { startHarness } from '../../test/support/harness.js';\nexport const x = startHarness;\n",
];

describe('no-restricted-imports (T007)', () => {
  it('fails lint for test-support imports from src/**', async () => {
    for (const source of violations) {
      expect(await restrictedImportErrors(source, 'src/shared/lintFixture.ts')).toBe(1);
    }
  });

  it('allows the same imports from test/**', async () => {
    expect(
      await restrictedImportErrors(violations[0] as string, 'test/support/lintFixture.ts'),
    ).toBe(0);
  });

  it('allows the runtime Registry exports from src/**', async () => {
    const ok =
      "import { pinnedRequest } from '@aen/registry/egress/pinnedRequest';\nexport const x = pinnedRequest;\n";
    expect(await restrictedImportErrors(ok, 'src/shared/lintFixture.ts')).toBe(0);
  });
});
