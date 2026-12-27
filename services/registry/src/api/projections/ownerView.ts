// SPDX-License-Identifier: Apache-2.0
// Owner-view projection (T085; FR-009, C-012; data-model.md Agent.*, DomainChallenge.state,
// DomainChallenge.attempts_started; contracts/openapi.yaml AgentOwnerView, ChallengeStatus,
// DnsChallenge).
// - A tombstone (DEACTIVATED) renders only agentId, origin (last origin), status, createdAt and
//   deactivatedAt.
// - Challenge metadata never includes the plaintext value; `EXPIRED` is derived from expires_at.
// - The plaintext challenge value appears only in DnsChallenge, which is returned once at issuance.
import { MAX_ATTEMPTS_PER_CHALLENGE, type IssuedChallenge } from '../../domain/challenges/issue.js';
import {
  ATTEMPT_COLUMNS,
  toAttemptView,
  type AttemptRow,
  type AttemptView,
} from '../../domain/verification/attemptView.js';
import type { Queryable } from '../../persistence/db.js';

export interface OwnerAgentRow {
  readonly agent_id: string;
  readonly canonical_origin: string;
  readonly origin_kind: string | null;
  readonly agent_card_url: string | null;
  readonly status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'DEACTIVATED';
  readonly current_challenge_id: string | null;
  readonly ownership_truth_label: string | null;
  readonly created_at: Date;
  readonly updated_at: Date | null;
  readonly activated_at: Date | null;
  readonly last_verified_at: Date | null;
  readonly deactivated_at: Date | null;
}

export const OWNER_AGENT_COLUMNS =
  'agent_id, canonical_origin, origin_kind, agent_card_url, status, current_challenge_id, ownership_truth_label, created_at, updated_at, activated_at, last_verified_at, deactivated_at';

interface ChallengeRow {
  readonly challenge_id: string;
  readonly dns_record_name: string;
  readonly state: string;
  readonly invalidation_reason: string | null;
  readonly expires_at: Date;
  readonly attempts_started: number;
  readonly truth_label: string;
}

export interface ChallengeStatusView {
  readonly challengeId: string;
  readonly recordName: string;
  readonly state: 'OPEN' | 'CONSUMED' | 'INVALIDATED' | 'EXPIRED';
  readonly invalidationReason: string | null;
  readonly expiresAt: string;
  readonly attemptsRemaining: number;
  readonly truthLabel: string;
}

export type OwnerView = Record<string, unknown> & {
  readonly agentId: string;
  readonly status: string;
};

export interface DnsChallengeView {
  readonly challengeId: string;
  readonly recordName: string;
  readonly recordType: 'TXT';
  readonly recordValue: string;
  readonly expiresAt: string;
  readonly attemptsRemaining: number;
  readonly truthLabel: string;
}

function challengeStatus(row: ChallengeRow, now: Date): ChallengeStatusView {
  const expired = row.state === 'OPEN' && row.expires_at <= now;
  return {
    challengeId: row.challenge_id,
    recordName: row.dns_record_name,
    state: expired ? 'EXPIRED' : (row.state as ChallengeStatusView['state']),
    invalidationReason: row.invalidation_reason,
    expiresAt: row.expires_at.toISOString(),
    attemptsRemaining: Math.max(0, MAX_ATTEMPTS_PER_CHALLENGE - row.attempts_started),
    truthLabel: row.truth_label,
  };
}

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

/** Loads the challenge and last attempt for an agent and renders its owner view. */
export async function buildOwnerView(
  client: Queryable,
  agent: OwnerAgentRow,
  now = new Date(),
): Promise<OwnerView> {
  if (agent.status === 'DEACTIVATED') {
    // Tombstone (C-012): only the retained fields plus status.
    return {
      agentId: agent.agent_id,
      origin: agent.canonical_origin,
      status: agent.status,
      createdAt: agent.created_at.toISOString(),
      deactivatedAt: iso(agent.deactivated_at),
    };
  }
  let currentChallenge: ChallengeStatusView | null = null;
  if (agent.current_challenge_id !== null) {
    const { rows } = await client.query<ChallengeRow>(
      `SELECT challenge_id, dns_record_name, state, invalidation_reason, expires_at, attempts_started, truth_label
         FROM domain_challenge WHERE challenge_id = $1`,
      [agent.current_challenge_id],
    );
    if (rows[0]) currentChallenge = challengeStatus(rows[0], now);
  }
  const { rows: attempts } = await client.query<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM verification_attempt WHERE agent_id = $1 ORDER BY queued_at DESC, attempt_id DESC LIMIT 1`,
    [agent.agent_id],
  );
  const lastAttempt: AttemptView | null = attempts[0] ? toAttemptView(attempts[0]) : null;
  return {
    agentId: agent.agent_id,
    origin: agent.canonical_origin,
    originKind: agent.origin_kind,
    agentCardUrl: agent.agent_card_url,
    status: agent.status,
    currentChallenge,
    lastAttempt,
    ownershipTruthLabel: agent.ownership_truth_label,
    createdAt: agent.created_at.toISOString(),
    updatedAt: iso(agent.updated_at),
    activatedAt: iso(agent.activated_at),
    lastVerifiedAt: iso(agent.last_verified_at),
    deactivatedAt: iso(agent.deactivated_at),
  };
}

export async function loadOwnerAgent(
  client: Queryable,
  agentId: string,
): Promise<OwnerAgentRow | null> {
  const { rows } = await client.query<OwnerAgentRow>(
    `SELECT ${OWNER_AGENT_COLUMNS} FROM agent WHERE agent_id = $1`,
    [agentId],
  );
  return rows[0] ?? null;
}

export function dnsChallengeView(issued: IssuedChallenge): DnsChallengeView {
  return {
    challengeId: issued.challengeId,
    recordName: issued.recordName,
    recordType: 'TXT',
    recordValue: issued.recordValue,
    expiresAt: issued.expiresAt.toISOString(),
    attemptsRemaining: issued.attemptsRemaining,
    truthLabel: issued.truthLabel,
  };
}
