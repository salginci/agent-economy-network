// SPDX-License-Identifier: Apache-2.0
// Permanent deactivation (T089; FR-011, FR-015, FR-025, C-012, C-014, D-010, D-018).
// Ownership first (owner-scoped lookup, same 404 for unknown and non-owned agents in any state).
// Then one transaction under the agent row lock:
//   - status DEACTIVATED and deactivated_at; every other column nulled except the five tombstone
//     fields (agent_id, owner_issuer, owner_subject, canonical_origin, created_at);
//   - skills, every challenge row and every replay secret deleted;
//   - attempt operational columns scrubbed (challenge_id, checked_origin, lease_expires_at); attempts
//     and lifecycle events stay as append-only audit records;
//   - AGENT_DEACTIVATED event.
// Repeat calls return the same tombstone and write nothing. A worker that returns later finds its
// attempt no longer RUNNING (activateAttempt → stale, failAttempt → not recorded) and never overwrites
// the terminal status; activation also re-checks the agent status under the agent row lock.
import type pg from 'pg';
import type { Principal } from '../../auth/principal.js';
import { ProblemError } from '../../api/problems.js';
import { buildOwnerView, loadOwnerAgent, type OwnerView } from '../../api/projections/ownerView.js';
import {
  writeLifecycleEvent,
  type AgentStatus,
  type TruthLabel,
} from '../../observability/lifecycleEvents.js';
import { withTransaction } from '../../persistence/db.js';
import type { OwnerOperationObservation } from '../../observability/ownerOperations.js';
import { revokeKeysOfDeactivatedAgent } from '../keys/signingKeys.js';
import { findOwnedAgent } from './ownedAgent.js';

export async function deactivateAgent(
  deps: { readonly pool: pg.Pool; readonly now?: () => Date },
  principal: Principal,
  rawAgentId: unknown,
  observation: OwnerOperationObservation = {},
): Promise<OwnerView> {
  const now = deps.now ?? (() => new Date());
  const owned = await findOwnedAgent(deps.pool, rawAgentId, principal);
  if (owned === null) throw new ProblemError('NOT_FOUND');

  return withTransaction(deps.pool, async (client) => {
    const locked = await findOwnedAgent(client, owned.agent_id, principal, { forUpdate: true });
    if (locked === null) throw new ProblemError('NOT_FOUND');
    const agent = await loadOwnerAgent(client, owned.agent_id);
    if (agent === null) throw new ProblemError('NOT_FOUND');
    observation.agentId = agent.agent_id;
    if (agent.status === 'DEACTIVATED') {
      observation.outcome = 'already_deactivated';
      return buildOwnerView(client, agent); // idempotent repeat
    }

    // Truth label for the audit event: how the agent's ownership was (or would be) proven.
    const { rows: labels } = await client.query<{ truth_label: TruthLabel }>(
      `SELECT truth_label FROM domain_challenge WHERE challenge_id = $1`,
      [agent.current_challenge_id],
    );
    const truthLabel: TruthLabel =
      (agent.ownership_truth_label as TruthLabel | null) ?? labels[0]?.truth_label ?? 'LIVE';
    const at = now();

    await client.query(
      `UPDATE agent
          SET status = 'DEACTIVATED', deactivated_at = $2, current_challenge_id = NULL, origin_kind = NULL,
              agent_card_url = NULL, card_snapshot = NULL, card_digest = NULL, a2a_protocol_version = NULL,
              ownership_truth_label = NULL, updated_at = NULL, activated_at = NULL, last_verified_at = NULL
        WHERE agent_id = $1`,
      [agent.agent_id, at],
    );
    await revokeKeysOfDeactivatedAgent(client, agent.agent_id, at);
    await client.query(`DELETE FROM agent_skill WHERE agent_id = $1`, [agent.agent_id]);
    await client.query(`DELETE FROM idempotency_replay_secret WHERE agent_id = $1`, [
      agent.agent_id,
    ]);
    // Outstanding attempts end here (D-030): QUEUED and RUNNING → FAILED / AGENT_DEACTIVATED. A queued
    // attempt keeps attempt_number NULL (never counted); a running one keeps its number. Lock order
    // stays agent → attempt → challenge.
    const { rows: terminated } = await client.query<{
      attempt_id: string;
      attempt_number: number | null;
      truth_label: TruthLabel;
    }>(
      `UPDATE verification_attempt
          SET status = 'FAILED', result_code = 'AGENT_DEACTIVATED', finished_at = $2, lease_expires_at = NULL
        WHERE agent_id = $1 AND status IN ('QUEUED', 'RUNNING')
        RETURNING attempt_id, attempt_number, truth_label`,
      [agent.agent_id, at],
    );
    for (const t of terminated) {
      await writeLifecycleEvent(client, {
        agentId: agent.agent_id,
        eventType: 'VERIFICATION_FAILED',
        actorType: 'OWNER',
        truthLabel: t.truth_label,
        attemptId: t.attempt_id,
        ...(t.attempt_number !== null ? { attemptNumber: t.attempt_number } : {}),
        attemptStatus: 'FAILED',
        resultCode: 'AGENT_DEACTIVATED',
      });
    }
    // Every attempt (terminal ones included) loses its operational columns.
    await client.query(
      `UPDATE verification_attempt SET challenge_id = NULL, checked_origin = NULL, lease_expires_at = NULL WHERE agent_id = $1`,
      [agent.agent_id],
    );
    await client.query(`DELETE FROM domain_challenge WHERE agent_id = $1`, [agent.agent_id]);
    await writeLifecycleEvent(client, {
      agentId: agent.agent_id,
      eventType: 'AGENT_DEACTIVATED',
      actorType: 'OWNER',
      truthLabel,
      fromStatus: agent.status as AgentStatus,
      toStatus: 'DEACTIVATED',
    });
    observation.outcome = 'success';
    observation.fromStatus = agent.status;
    observation.toStatus = 'DEACTIVATED';
    observation.terminatedAttempts = terminated.length;
    const tombstone = await loadOwnerAgent(client, agent.agent_id);
    if (tombstone === null) throw new Error('agent vanished');
    return buildOwnerView(client, tombstone);
  });
}
