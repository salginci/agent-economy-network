// SPDX-License-Identifier: Apache-2.0
// Origin change (T087; FR-017, FR-020, FR-021–FR-023, C-013, R-11, D-012).
// The ONLY way to re-verify an ACTIVE agent in Feature 001. Order (plan.md §5 information-leak rules):
//   1. owner-scoped lookup → the same 404 for unknown and non-owned agents (any state);
//   2. per-agent (3/h, 10/24 h) and per-owner (30/h) challenge-issuance limits, counted in their own
//      statements (every request by the owner counts);
//   3. one transaction under the agent row lock: idempotency → DEACTIVATED 409 → origin rules and
//      eligibility (422) → unchanged origin 400 (same-origin refresh is out of scope, C-013) →
//      PENDING_VERIFICATION with the same agent_id, skills removed, previous challenge invalidated
//      (ORIGIN_CHANGED), new challenge issued, replay secrets of the old challenge deleted,
//      ORIGIN_CHANGED and CHALLENGE_ISSUED events. No verification attempt is started.
import type pg from 'pg';
import type { Principal } from '../../auth/principal.js';
import { computeRequestDigest, type IdempotencyService } from '../../api/idempotency.js';
import { ProblemError } from '../../api/problems.js';
import {
  buildOwnerView,
  dnsChallengeView,
  loadOwnerAgent,
} from '../../api/projections/ownerView.js';
import type { RateLimiter } from '../../api/rateLimit.js';
import { writeLifecycleEvent, type AgentStatus } from '../../observability/lifecycleEvents.js';
import { withTransaction } from '../../persistence/db.js';
import { issueChallenge, type ChallengeTruthLabel } from '../challenges/issue.js';
import { checkHostnameEligibility } from '../origin/eligibility.js';
import { agentCardUrlFor, normalizeOrigin } from '../origin/normalize.js';
import type { SpecialUseRegistry } from '../origin/specialUseRegistry.js';
import type { Metrics } from '../../observability/metrics.js';
import type { OwnerOperationObservation } from '../../observability/ownerOperations.js';
import { hasKeyHistory } from '../keys/signingKeys.js';
import { findOwnedAgent } from './ownedAgent.js';
import {
  replayOrUnavailable,
  toStored,
  type AgentWithChallengeBody,
} from './ownerChallengeResponse.js';

export interface OwnerOperationDependencies {
  readonly pool: pg.Pool;
  readonly rateLimiter: RateLimiter;
  readonly idempotency: IdempotencyService;
  readonly specialUseRegistry: SpecialUseRegistry;
  readonly localDevelopmentEnabled: boolean;
  readonly simulatedDnsEnabled: boolean;
  readonly now?: () => Date;
  readonly metrics?: Metrics;
}

export const ownerKey = (p: Principal): string => JSON.stringify([p.issuer, p.subject]);

/** Counts a challenge-issuing request against the per-agent and per-owner limits (R-11). */
export async function enforceIssuanceLimits(
  deps: OwnerOperationDependencies,
  principal: Principal,
  agentId: string,
): Promise<void> {
  await deps.rateLimiter.enforce(deps.pool, 'challenge_issuance_agent', agentId);
  await deps.rateLimiter.enforce(deps.pool, 'challenge_issuance_owner', ownerKey(principal));
}

export async function changeAgentOrigin(
  deps: OwnerOperationDependencies,
  principal: Principal,
  rawAgentId: unknown,
  input: { readonly idempotencyKey: string; readonly body: { readonly origin: string } },
  observation: OwnerOperationObservation = {},
): Promise<AgentWithChallengeBody> {
  const now = deps.now ?? (() => new Date());
  const owned = await findOwnedAgent(deps.pool, rawAgentId, principal);
  if (owned === null) throw new ProblemError('NOT_FOUND');
  await enforceIssuanceLimits(deps, principal, owned.agent_id);

  const path = `/v1/agents/${owned.agent_id}`;
  const scope = {
    ownerIssuer: principal.issuer,
    ownerSubject: principal.subject,
    operation: 'change_origin',
    idempotencyKey: input.idempotencyKey,
  };
  const digest = computeRequestDigest('PATCH', path, input.body);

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
    // D-059 and D-060-B need the current key's signature. That proof is not implemented yet, so an
    // agent with key history cannot change origin at all (D-064).
    if (await hasKeyHistory(client, owned.agent_id))
      throw new ProblemError('KEY_AUTHORIZATION_REQUIRED');

    const normalized = normalizeOrigin(input.body.origin, {
      localDevelopmentEnabled: deps.localDevelopmentEnabled,
    });
    if (!normalized.ok) throw new ProblemError('ORIGIN_INVALID', { reason: normalized.reason });
    const origin = normalized.origin;
    if (!checkHostnameEligibility(origin, deps.specialUseRegistry).eligible) {
      throw new ProblemError('ORIGIN_INVALID', { reason: 'HOSTNAME_RESERVED' });
    }
    const current = await loadOwnerAgent(client, owned.agent_id);
    if (current === null) throw new ProblemError('NOT_FOUND');
    if (current.canonical_origin === origin.canonicalOrigin) {
      throw new ProblemError('VALIDATION_FAILED', {
        errors: [
          {
            field: '/origin',
            message: 'must differ from the current origin (same-origin refresh is not supported)',
          },
        ],
      });
    }

    const at = now();
    const fromStatus = current.status as AgentStatus;
    await client.query(`DELETE FROM agent_skill WHERE agent_id = $1`, [owned.agent_id]);
    await client.query(
      `UPDATE agent
          SET canonical_origin = $2, origin_kind = $3, agent_card_url = $4, status = 'PENDING_VERIFICATION',
              card_snapshot = NULL, card_digest = NULL, a2a_protocol_version = NULL, ownership_truth_label = NULL,
              updated_at = $5
        WHERE agent_id = $1`,
      [
        owned.agent_id,
        origin.canonicalOrigin,
        origin.originKind,
        agentCardUrlFor(origin.canonicalOrigin),
        at,
      ],
    );
    // The old challenge's replay material is superseded (D-017).
    await deps.idempotency.deleteSecretsForAgent(client, owned.agent_id);
    const truthLabel: ChallengeTruthLabel = deps.simulatedDnsEnabled ? 'SIMULATED' : 'LIVE';
    const issued = await issueChallenge(client, {
      agentId: owned.agent_id,
      canonicalOrigin: origin.canonicalOrigin,
      host: origin.host,
      truthLabel,
      supersedeReason: 'ORIGIN_CHANGED',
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
      eventType: 'ORIGIN_CHANGED',
      actorType: 'OWNER',
      truthLabel,
      fromStatus,
      toStatus: 'PENDING_VERIFICATION',
    });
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
      status: 200,
      body: toStored(body),
      agentId: owned.agent_id,
      secret: issued.recordValue,
    });
    observation.outcome = 'success';
    observation.fromStatus = fromStatus;
    observation.toStatus = 'PENDING_VERIFICATION';
    return body;
  });
}
