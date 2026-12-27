// SPDX-License-Identifier: Apache-2.0
// Vitest setup file loaded by every project (T006, R-20; T096).
import { afterAll } from 'vitest';
import { contractViolations } from './contractAudit.js';
import { installNoExternalNetworkGuard } from './noExternalNetwork.js';

installNoExternalNetworkGuard();

// T096: fail the test file if any response a test app served did not match the contract.
afterAll(() => {
  const violations = contractViolations().splice(0);
  if (violations.length > 0) {
    throw new Error(
      `Contract violations (${violations.length}):\n${[...new Set(violations)].join('\n')}`,
    );
  }
});
