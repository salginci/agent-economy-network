// SPDX-License-Identifier: Apache-2.0
// Vitest projects for the AEN agents package (Feature 002, T005).
// Every project loads the external-network guard (Constitution VIII).
// Container-backed projects (integration, contract, security) run in one group with at most two
// files at once, so at most two PostgreSQL test containers run at a time (D-031). Unit tests use no
// containers and keep default parallelism.
import { defineConfig } from 'vitest/config';

const setupFiles = ['./test/support/setup.ts'];

/** Container-backed projects share one group so the limit applies to them together. */
export const CONTAINER_GROUP = { groupOrder: 1, maxWorkers: 2 } as const;

const containerProject = (name: string, testTimeout: number) => ({
  test: {
    name,
    include: [`test/${name}/**/*.test.ts`],
    setupFiles,
    testTimeout,
    hookTimeout: 180_000,
    maxWorkers: CONTAINER_GROUP.maxWorkers,
    sequence: { groupOrder: CONTAINER_GROUP.groupOrder },
  },
});

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts'],
          setupFiles,
          sequence: { groupOrder: 0 },
        },
      },
      containerProject('integration', 120_000),
      containerProject('contract', 120_000),
      containerProject('security', 120_000),
    ],
  },
});
