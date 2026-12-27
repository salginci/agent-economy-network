// SPDX-License-Identifier: Apache-2.0
// Owner-operation observability (T099; I1 of the post-US5 analysis; Constitution observability rule).
// Metrics and one structured log line per owner-management request. The append-only lifecycle events
// remain the authoritative audit history; these signals are operational only.
// - Recorded only after the operation's transaction has committed (or failed): a rolled-back
//   deactivation records its error outcome and nothing else.
// - Metric labels are bounded: operation name, outcome (fixed words or a stable problem code),
//   result code and from-status. Never agent IDs, owners, origins, IPs, challenge values or tokens.
import type { FastifyBaseLogger } from 'fastify';
import { ProblemError } from '../api/problems.js';
import type { Metrics, OwnerOperationName } from './metrics.js';

/** Filled by the domain service inside its transaction; read only after it returns. */
export interface OwnerOperationObservation {
  outcome?: 'success' | 'replayed' | 'already_deactivated';
  agentId?: string;
  fromStatus?: string;
  toStatus?: string;
  /** Attempts the deactivation ended as FAILED / AGENT_DEACTIVATED (D-030). */
  terminatedAttempts?: number;
}

export async function observeOwnerOperation<T>(
  context: { readonly metrics: Metrics | undefined; readonly log: FastifyBaseLogger },
  operation: OwnerOperationName,
  run: (observation: OwnerOperationObservation) => Promise<T>,
): Promise<T> {
  const observation: OwnerOperationObservation = {};
  let result: T;
  try {
    result = await run(observation);
  } catch (error) {
    const outcome = error instanceof ProblemError ? error.code : 'INTERNAL_ERROR';
    context.metrics?.recordOwnerOperation(operation, outcome);
    // Unexpected errors are logged (redacted) by the server's error handler.
    if (error instanceof ProblemError)
      context.log.info({ operation, outcome }, 'owner operation rejected');
    throw error;
  }
  const outcome = observation.outcome ?? 'success';
  context.metrics?.recordOwnerOperation(operation, outcome);
  const terminated = observation.terminatedAttempts ?? 0;
  for (let i = 0; i < terminated; i++) context.metrics?.recordAttemptResult('AGENT_DEACTIVATED');
  if (operation === 'deactivate' && outcome === 'success' && observation.fromStatus !== undefined) {
    context.metrics?.recordDeactivation(observation.fromStatus);
  }
  context.log.info(
    {
      operation,
      outcome,
      agentId: observation.agentId,
      ...(observation.fromStatus !== undefined ? { fromStatus: observation.fromStatus } : {}),
      ...(observation.toStatus !== undefined ? { toStatus: observation.toStatus } : {}),
      ...(operation === 'deactivate' ? { terminatedAttempts: terminated } : {}),
    },
    'owner operation completed',
  );
  return result;
}
