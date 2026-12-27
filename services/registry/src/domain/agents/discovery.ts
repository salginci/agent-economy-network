// SPDX-License-Identifier: Apache-2.0
// Discovery query (T076; FR-007, FR-008, C-004, R-09; data-model.md Agent.agent_id,
// AgentSkill.skill_id, AgentSkill.tags).
// Keyset pagination on agent_id (UUIDv7, immutable) over ACTIVE agents only, ascending.
// Filters: exact skill id; exact lowercased tag. When both are given, an agent must have the skill
// AND carry the tag on some skill. Page size defaults to 20, maximum 50.
// Consistency (R-09): each page is read independently. A traversal never returns an agent twice and
// keeps a stable order; agents activated mid-traversal appear only if their agent_id sorts after the
// cursor; agents that stop being ACTIVE disappear from later pages. No total count.
import type { Queryable } from '../../persistence/db.js';
import {
  PUBLIC_PROFILE_COLUMNS,
  type PublicProfileRow,
} from '../../api/projections/publicProfile.js';
import type { DiscoveryFilters } from './cursor.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

export interface DiscoveryPage {
  readonly rows: PublicProfileRow[];
  /** agent_id to encode in the next cursor, or null on the last page. */
  readonly nextAfter: string | null;
}

export async function discoverActiveAgents(
  client: Queryable,
  filters: DiscoveryFilters,
  options: { readonly limit: number; readonly after: string | null },
): Promise<DiscoveryPage> {
  const limit = Math.min(Math.max(options.limit, 1), MAX_PAGE_SIZE);
  const columns = PUBLIC_PROFILE_COLUMNS.split(',')
    .map((c) => `a.${c.trim()}`)
    .join(', ');
  const { rows } = await client.query<PublicProfileRow>(
    `SELECT ${columns}
       FROM agent a
      WHERE a.status = 'ACTIVE'
        AND ($1::uuid IS NULL OR a.agent_id > $1::uuid)
        AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM agent_skill s WHERE s.agent_id = a.agent_id AND s.skill_id = $2))
        AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM agent_skill s WHERE s.agent_id = a.agent_id AND s.tags @> ARRAY[$3::text]))
      ORDER BY a.agent_id
      LIMIT $4`,
    [options.after, filters.skillId ?? null, filters.tag ?? null, limit + 1],
  );
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return { rows: page, nextAfter: hasMore ? (page.at(-1)?.agent_id ?? null) : null };
}
