// SPDX-License-Identifier: Apache-2.0
// VerificationAttempt resource (contracts/openapi.yaml `VerificationAttempt`).
import type { Queryable } from '../../persistence/db.js';

export interface AttemptRow {
  readonly attempt_id: string;
  readonly agent_id: string;
  readonly attempt_number: number | null;
  readonly challenge_id: string | null;
  readonly status: string;
  readonly result_code: string | null;
  readonly truth_label: string;
  readonly queued_at: Date;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

export interface AttemptView {
  readonly attemptId: string;
  readonly agentId: string;
  readonly attemptNumber: number | null;
  readonly challengeId: string | null;
  readonly status: string;
  readonly resultCode: string | null;
  readonly truthLabel: string;
  readonly queuedAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export const ATTEMPT_COLUMNS =
  'attempt_id, agent_id, attempt_number, challenge_id, status, result_code, truth_label, queued_at, started_at, finished_at';

export function toAttemptView(row: AttemptRow): AttemptView {
  return {
    attemptId: row.attempt_id,
    agentId: row.agent_id,
    attemptNumber: row.attempt_number,
    challengeId: row.challenge_id,
    status: row.status,
    resultCode: row.result_code,
    truthLabel: row.truth_label,
    queuedAt: row.queued_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}

export async function readAttempt(
  client: Queryable,
  agentId: string,
  attemptId: string,
): Promise<AttemptView | null> {
  const { rows } = await client.query<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM verification_attempt WHERE agent_id = $1 AND attempt_id = $2`,
    [agentId, attemptId],
  );
  return rows[0] ? toAttemptView(rows[0]) : null;
}
