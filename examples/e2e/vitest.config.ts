// SPDX-License-Identifier: Apache-2.0
// Starts PostgreSQL in a container and the example agents as processes; no external network.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 180_000 },
});
