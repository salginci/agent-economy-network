// SPDX-License-Identifier: Apache-2.0
// Lease reaper (T066; FR-018, FR-020, C-009). A RUNNING attempt whose lease expired (worker crash or
// hang) becomes ATTEMPT_ABANDONED with result code ATTEMPT_ABANDONED. It still counts toward the
// five-attempt limit and is never re-run (no automatic retries). Only attempt rows are locked.
import type pg from 'pg';
import { writeLifecycleEvent, type TruthLabel } from '../observability/lifecycleEvents.js';
import { withTransaction } from '../persistence/db.js';

export async function reapExpiredLeases(pool: pg.Pool, now = new Date()): Promise<number> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{
      attempt_id: string;
      agent_id: string;
      attempt_number: number | null;
      truth_label: TruthLabel;
    }>(
      `UPDATE verification_attempt
          SET status = 'ATTEMPT_ABANDONED', result_code = 'ATTEMPT_ABANDONED', finished_at = $1, lease_expires_at = NULL
        WHERE attempt_id IN (
          SELECT attempt_id FROM verification_attempt
           WHERE status = 'RUNNING' AND lease_expires_at < $1
           FOR UPDATE SKIP LOCKED)
        RETURNING attempt_id, agent_id, attempt_number, truth_label`,
      [now],
    );
    for (const row of rows) {
      await writeLifecycleEvent(client, {
        agentId: row.agent_id,
        eventType: 'VERIFICATION_FAILED',
        actorType: 'SYSTEM',
        truthLabel: row.truth_label,
        attemptId: row.attempt_id,
        ...(row.attempt_number !== null ? { attemptNumber: row.attempt_number } : {}),
        attemptStatus: 'ATTEMPT_ABANDONED',
        resultCode: 'ATTEMPT_ABANDONED',
      });
    }
    return rows.length;
  });
}
