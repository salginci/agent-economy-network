// SPDX-License-Identifier: Apache-2.0
// Challenge renewal (T088; FR-020, C-013, R-11; data-model.md DomainChallenge.expires_at,
// DomainChallenge.attempts_started).
// Order: owner-scoped lookup (same 404 for unknown and non-owned) → per-agent and per-owner issuance
// limits → one transaction under the agent row lock: idempotency → DEACTIVATED / ACTIVE 409 →
// renewable only if the current challenge has expired (or was swept as EXPIRED) or reached 5 started
// attempts, otherwise 409 CHALLENGE_STILL_VALID → previous challenge SUPERSEDED, its replay secret
// deleted, a new 60-minute challenge with a fresh 5-attempt budget for the same agent_id.
// A RUNNING attempt bound to the old challenge can no longer activate (CHALLENGE_INVALIDATED).
import type { Principal } from '../../auth/principal.js';
import { computeRequestDigest } from '../../api/idempotency.js';
import { ProblemError } from '../../api/problems.js';
import {
  buildOwnerView,
  dnsChallengeView,
  loadOwnerAgent,
} from '../../api/projections/ownerView.js';
import { writeLifecycleEvent } from '../../observability/lifecycleEvents.js';
import { withTransaction } from '../../persistence/db.js';
import { enforceIssuanceLimits, type OwnerOperationDependencies } from '../agents/changeOrigin.js';
import { findOwnedAgent } from '../agents/ownedAgent.js';
import {
  replayOrUnavailable,
  toStored,
  type AgentWithChallengeBody,
} from '../agents/ownerChallengeResponse.js';
import type { OwnerOperationObservation } from '../../observability/ownerOperations.js';
import { issueChallenge, MAX_ATTEMPTS_PER_CHALLENGE, type ChallengeTruthLabel } from './issue.js';

export async function renewChallenge(
  deps: OwnerOperationDependencies,
  principal: Principal,
  rawAgentId: unknown,
  input: { readonly idempotencyKey: string },
  observation: OwnerOperationObservation = {},
): Promise<AgentWithChallengeBody> {
  const now = deps.now ?? (() => new Date());
  const owned = await findOwnedAgent(deps.pool, rawAgentId, principal);
  if (owned === null) throw new ProblemError('NOT_FOUND');
  await enforceIssuanceLimits(deps, principal, owned.agent_id);

  const scope = {
    ownerIssuer: principal.issuer,
    ownerSubject: principal.subject,
    operation: 'renew_challenge',
    idempotencyKey: input.idempotencyKey,
  };
  const digest = computeRequestDigest('POST', `/v1/agents/${owned.agent_id}/challenges`, {});

  return withTransaction(deps.pool, async (client) => {
    const locked = await findOwnedAgent(client, owned.agent_id, principal, { forUpdate: true });
    if (locked === null) throw new ProblemError('NOT_FOUND');
    const lookup = await deps.idempotency.begin(client, scope, digest);
    observation.agentId = owned.agent_id;
    if (lookup.kind === 'replay') {
      const replayed = await replayOrUnavailable(client, lookup);
      observation.outcome = 'replayed';
      return replayed;
    }
    if (locked.status === 'DEACTIVATED') throw new ProblemError('AGENT_DEACTIVATED');
    if (locked.status === 'ACTIVE') throw new ProblemError('AGENT_NOT_PENDING');

    const agent = await loadOwnerAgent(client, owned.agent_id);
    if (agent === null) throw new ProblemError('NOT_FOUND');
    const { rows } = await client.query<{
      state: string;
      invalidation_reason: string | null;
      expires_at: Date;
      attempts_started: number;
      truth_label: ChallengeTruthLabel;
    }>(
      `SELECT state, invalidation_reason, expires_at, attempts_started, truth_label FROM domain_challenge WHERE challenge_id = $1 FOR UPDATE`,
      [agent.current_challenge_id],
    );
    const current = rows[0];
    const at = now();
    const renewable =
      current === undefined ||
      current.expires_at <= at ||
      current.attempts_started >= MAX_ATTEMPTS_PER_CHALLENGE ||
      (current.state === 'INVALIDATED' && current.invalidation_reason === 'EXPIRED');
    if (!renewable) throw new ProblemError('CHALLENGE_STILL_VALID');

    await deps.idempotency.deleteSecretsForAgent(client, owned.agent_id);
    const truthLabel: ChallengeTruthLabel = deps.simulatedDnsEnabled ? 'SIMULATED' : 'LIVE';
    const host = new URL(agent.canonical_origin).hostname;
    const issued = await issueChallenge(client, {
      agentId: owned.agent_id,
      canonicalOrigin: agent.canonical_origin,
      host,
      truthLabel,
      supersedeReason: 'SUPERSEDED',
      now: at,
    });
    if (issued.supersededPrevious) {
      await writeLifecycleEvent(client, {
        agentId: owned.agent_id,
        eventType: 'CHALLENGE_INVALIDATED',
        actorType: 'OWNER',
        truthLabel,
      });
    }
    await writeLifecycleEvent(client, {
      agentId: owned.agent_id,
      eventType: 'CHALLENGE_ISSUED',
      actorType: 'OWNER',
      truthLabel,
    });

    const updated = await loadOwnerAgent(client, owned.agent_id);
    if (updated === null) throw new Error('agent vanished');
    const body: AgentWithChallengeBody = {
      agent: await buildOwnerView(client, updated, at),
      challenge: dnsChallengeView(issued),
    };
    await deps.idempotency.complete(client, scope, digest, {
      status: 201,
      body: toStored(body),
      agentId: owned.agent_id,
      secret: issued.recordValue,
    });
    observation.outcome = 'success';
    return body;
  });
}
