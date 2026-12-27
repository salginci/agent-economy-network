// SPDX-License-Identifier: Apache-2.0
// Shared idempotent response handling for owner operations that issue a challenge (origin change,
// renewal). The stored replay body never contains the challenge value; it is kept only as an
// encrypted replay secret and re-attached on an exact replay, and only while that challenge is still
// the agent's OPEN challenge (otherwise IDEMPOTENCY_REPLAY_UNAVAILABLE, C-016).
import type { IdempotencyLookup } from '../../api/idempotency.js';
import { ProblemError } from '../../api/problems.js';
import type { DnsChallengeView, OwnerView } from '../../api/projections/ownerView.js';
import type { Queryable } from '../../persistence/db.js';

export interface AgentWithChallengeBody {
  readonly agent: OwnerView;
  readonly challenge: DnsChallengeView;
}

export type StoredAgentWithChallenge = {
  readonly agent: OwnerView;
  readonly challenge: Omit<DnsChallengeView, 'recordValue'>;
};

export function toStored(body: AgentWithChallengeBody): StoredAgentWithChallenge {
  const c = body.challenge;
  return {
    agent: body.agent,
    challenge: {
      challengeId: c.challengeId,
      recordName: c.recordName,
      recordType: c.recordType,
      expiresAt: c.expiresAt,
      attemptsRemaining: c.attemptsRemaining,
      truthLabel: c.truthLabel,
    },
  };
}

export async function replayOrUnavailable(
  client: Queryable,
  lookup: Extract<IdempotencyLookup, { kind: 'replay' }>,
): Promise<AgentWithChallengeBody> {
  const stored = lookup.body as StoredAgentWithChallenge;
  const { rows } = await client.query<{ state: string }>(
    'SELECT state FROM domain_challenge WHERE challenge_id = $1',
    [stored.challenge.challengeId],
  );
  if (lookup.secret === null || rows[0]?.state !== 'OPEN') {
    throw new ProblemError('IDEMPOTENCY_REPLAY_UNAVAILABLE', {
      detail: 'The original response can no longer be reproduced. Use a new Idempotency-Key.',
    });
  }
  return { agent: stored.agent, challenge: { ...stored.challenge, recordValue: lookup.secret } };
}
