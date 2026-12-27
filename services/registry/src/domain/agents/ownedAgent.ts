// SPDX-License-Identifier: Apache-2.0
// Owner-scoped agent lookup (plan.md §5 information-leak rules, G3b).
// Owner operations look the agent up by (agent_id, owner_issuer, owner_subject) BEFORE any rate
// limit or lifecycle-state check. Unknown and non-owned IDs both yield null → the same 404.
// Agent rows are locked with FOR NO KEY UPDATE (never plain FOR UPDATE): it still serializes every
// agent writer (registration follow-ups, verification, activation, origin change, renewal,
// deactivation), but does not block the KEY SHARE locks taken by foreign-key checks. Writers that
// lock an attempt row first and then insert a lifecycle event (worker failure path, lease reaper)
// therefore cannot deadlock with a transaction that holds the agent row (T083).
import type { Principal } from '../../auth/principal.js';
import type { Queryable } from '../../persistence/db.js';
import { parseAgentId } from '../ids.js';

export interface OwnedAgentRow {
  readonly agent_id: string;
  readonly status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'DEACTIVATED';
}

export async function findOwnedAgent(
  client: Queryable,
  rawAgentId: unknown,
  principal: Principal,
  options: { readonly forUpdate?: boolean } = {},
): Promise<OwnedAgentRow | null> {
  const agentId = parseAgentId(rawAgentId);
  if (agentId === null) return null;
  const { rows } = await client.query<OwnedAgentRow>(
    `SELECT agent_id, status FROM agent
      WHERE agent_id = $1 AND owner_issuer = $2 AND owner_subject = $3${options.forUpdate === true ? ' FOR NO KEY UPDATE' : ''}`,
    [agentId, principal.issuer, principal.subject],
  );
  return rows[0] ?? null;
}
