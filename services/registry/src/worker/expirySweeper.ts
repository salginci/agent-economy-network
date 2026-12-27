// SPDX-License-Identifier: Apache-2.0
// Optional challenge expiry sweeper (T066; data-model.md DomainChallenge.state,
// DomainChallenge.invalidation_reason). Marks expired OPEN challenges INVALIDATED/EXPIRED.
// Correctness never depends on it: every check compares expires_at directly.
import type pg from 'pg';
import { writeLifecycleEvent, type TruthLabel } from '../observability/lifecycleEvents.js';
import { withTransaction } from '../persistence/db.js';

export async function sweepExpiredChallenges(pool: pg.Pool, now = new Date()): Promise<number> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ agent_id: string; truth_label: TruthLabel }>(
      `UPDATE domain_challenge
          SET state = 'INVALIDATED', invalidation_reason = 'EXPIRED', invalidated_at = $1
        WHERE challenge_id IN (
          SELECT challenge_id FROM domain_challenge
           WHERE state = 'OPEN' AND expires_at <= $1
           FOR UPDATE SKIP LOCKED)
        RETURNING agent_id, truth_label`,
      [now],
    );
    for (const row of rows) {
      await writeLifecycleEvent(client, {
        agentId: row.agent_id,
        eventType: 'CHALLENGE_INVALIDATED',
        actorType: 'SYSTEM',
        truthLabel: row.truth_label,
      });
    }
    return rows.length;
  });
}
