// SPDX-License-Identifier: Apache-2.0
// T025: allowlisted lifecycle event writer (FR-012, FR-025, D-018).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTransaction } from '../../../src/persistence/db.js';
import {
  LifecycleEventValidationError,
  writeLifecycleEvent,
  type LifecycleEventInput,
} from '../../../src/observability/lifecycleEvents.js';
import { uuidv7 } from '../../../src/domain/ids.js';
import { asAppRole, insertPendingAgent } from '../../support/fixtures.js';
import { startPostgres, type TestDatabase } from '../../support/postgres.js';

let db: TestDatabase;

beforeAll(async () => {
  db = await startPostgres();
});

afterAll(async () => {
  await db?.stop();
});

describe('writeLifecycleEvent', () => {
  it('writes transition and attempt events with attemptStatus, fromStatus/toStatus and truthLabel', async () => {
    const agent = await insertPendingAgent(db.pool);
    const attemptId = uuidv7();
    await asAppRole(db.pool, async (client) => {
      await writeLifecycleEvent(client, {
        agentId: agent.agentId,
        eventType: 'VERIFICATION_STARTED',
        actorType: 'SYSTEM',
        truthLabel: 'SIMULATED',
        attemptId,
        attemptNumber: 1,
        attemptStatus: 'RUNNING',
      });
      await writeLifecycleEvent(client, {
        agentId: agent.agentId,
        eventType: 'AGENT_ACTIVATED',
        actorType: 'SYSTEM',
        truthLabel: 'SIMULATED',
        fromStatus: 'PENDING_VERIFICATION',
        toStatus: 'ACTIVE',
        attemptId,
        attemptNumber: 1,
        attemptStatus: 'SUCCEEDED',
        resultCode: 'SUCCEEDED_ACTIVATED',
      });
    });
    const { rows } = await db.pool.query(
      `SELECT event_type, from_status, to_status, attempt_status, attempt_number, result_code, truth_label
         FROM lifecycle_event WHERE agent_id = $1 ORDER BY event_id`,
      [agent.agentId],
    );
    expect(rows).toEqual([
      {
        event_type: 'VERIFICATION_STARTED',
        from_status: null,
        to_status: null,
        attempt_status: 'RUNNING',
        attempt_number: 1,
        result_code: null,
        truth_label: 'SIMULATED',
      },
      {
        event_type: 'AGENT_ACTIVATED',
        from_status: 'PENDING_VERIFICATION',
        to_status: 'ACTIVE',
        attempt_status: 'SUCCEEDED',
        attempt_number: 1,
        result_code: 'SUCCEEDED_ACTIVATED',
        truth_label: 'SIMULATED',
      },
    ]);
  });

  it('is part of the caller transaction (rolled back together)', async () => {
    const agent = await insertPendingAgent(db.pool);
    await withTransaction(db.pool, async (client) => {
      await writeLifecycleEvent(client, {
        agentId: agent.agentId,
        eventType: 'CHALLENGE_ISSUED',
        actorType: 'OWNER',
        truthLabel: 'LIVE',
      });
      throw new Error('rollback');
    }).catch(() => undefined);
    const { rowCount } = await db.pool.query(`SELECT 1 FROM lifecycle_event WHERE agent_id = $1`, [
      agent.agentId,
    ]);
    expect(rowCount).toBe(0);
  });

  it('rejects any field outside the allowlist and invalid values, without writing', async () => {
    const agent = await insertPendingAgent(db.pool);
    const base: LifecycleEventInput = {
      agentId: agent.agentId,
      eventType: 'CHALLENGE_ISSUED',
      actorType: 'OWNER',
      truthLabel: 'LIVE',
    };
    const invalid: unknown[] = [
      { ...base, challengeValue: 'aen-verification=secret' },
      { ...base, metadata: { anything: true } },
      { ...base, responseBody: '<html>' },
      { ...base, eventType: 'AGENT_SUSPENDED' },
      { ...base, truthLabel: 'MAYBE' },
      { ...base, resultCode: 'lowercase code' },
      { ...base, attemptNumber: 6, attemptId: uuidv7(), attemptStatus: 'RUNNING' },
      { ...base, attemptStatus: 'RUNNING' }, // attempt fields require attemptId
      { ...base, eventType: 'ORIGIN_CHANGED', fromStatus: 'ACTIVE' }, // half a transition
    ];
    for (const input of invalid) {
      await expect(
        writeLifecycleEvent(db.pool, input as LifecycleEventInput),
      ).rejects.toBeInstanceOf(LifecycleEventValidationError);
    }
    const { rowCount } = await db.pool.query(`SELECT 1 FROM lifecycle_event WHERE agent_id = $1`, [
      agent.agentId,
    ]);
    expect(rowCount).toBe(0);
  });
});
