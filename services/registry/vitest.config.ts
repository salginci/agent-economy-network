// SPDX-License-Identifier: Apache-2.0
// Vitest projects for the AEN Agent Registry (T004, R-15).
// Every project loads the external-network guard (T006, R-20).
//
// Container concurrency (T101, R2 of the post-US5 analysis): every integration and contract test file
// starts its own PostgreSQL Testcontainer (isolation model unchanged). Started all at once, Docker
// sometimes needs more than 30 s to bind ports. Vitest applies `maxWorkers` per `sequence.groupOrder`
// group, and groups run one after another, so:
//   group 0: unit — no containers, default parallelism;
//   group 1: integration + contract + security — container-backed (security partly), at most 2 files
//            at once. Each container-backed file starts exactly one container.
// At most two test containers therefore run at any time. Timeouts are unchanged.
import { defineConfig } from 'vitest/config';

const setupFiles = ['./test/support/setup.ts'];

/** Container-backed projects share one group so the limit applies to them together. */
export const CONTAINER_GROUP = { groupOrder: 1, maxWorkers: 2 } as const;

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
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          setupFiles,
          testTimeout: 120_000,
          hookTimeout: 180_000,
          maxWorkers: CONTAINER_GROUP.maxWorkers,
          sequence: { groupOrder: CONTAINER_GROUP.groupOrder },
        },
      },
      {
        test: {
          name: 'contract',
          include: ['test/contract/**/*.test.ts'],
          setupFiles,
          testTimeout: 120_000,
          hookTimeout: 180_000,
          maxWorkers: CONTAINER_GROUP.maxWorkers,
          sequence: { groupOrder: CONTAINER_GROUP.groupOrder },
        },
      },
      {
        test: {
          name: 'security',
          include: ['test/security/**/*.test.ts'],
          setupFiles,
          testTimeout: 60_000,
          maxWorkers: CONTAINER_GROUP.maxWorkers,
          sequence: { groupOrder: CONTAINER_GROUP.groupOrder },
        },
      },
    ],
  },
});
