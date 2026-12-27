// SPDX-License-Identifier: Apache-2.0
// Row builders for integration tests. They insert directly with SQL so schema tests do not depend
// on application services that later phases implement.
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { uuidv7 } from '../../src/domain/ids.js';

export const APP_ROLE = 'aen_registry_app';

export interface AgentRow {
  readonly agentId: string;
  readonly origin: string;
}

let originCounter = 0;

export async function insertPendingAgent(
  db: pg.Pool | pg.PoolClient,
  overrides: { origin?: string; ownerSubject?: string } = {},
): Promise<AgentRow> {
  const agentId = uuidv7();
  originCounter += 1;
  const origin =
    overrides.origin ??
    `https://agent-${originCounter}-${randomBytes(3).toString('hex')}.shop-demo.net`;
  await db.query(
    `INSERT INTO agent (agent_id, owner_issuer, owner_subject, canonical_origin, origin_kind, agent_card_url, status)
     VALUES ($1, 'https://issuer.aen-test.invalid', $2, $3, 'PRODUCTION', $3 || '/.well-known/agent-card.json', 'PENDING_VERIFICATION')`,
    [agentId, overrides.ownerSubject ?? 'owner-1', origin],
  );
  return { agentId, origin };
}

export async function activateAgent(db: pg.Pool | pg.PoolClient, agentId: string): Promise<void> {
  await db.query(
    `UPDATE agent SET status = 'ACTIVE', card_snapshot = '{"name":"test"}', card_digest = 'digest',
       a2a_protocol_version = '1.0.1', ownership_truth_label = 'SIMULATED',
       activated_at = now(), last_verified_at = now(), updated_at = now()
     WHERE agent_id = $1`,
    [agentId],
  );
}

export async function insertChallenge(
  db: pg.Pool | pg.PoolClient,
  agentId: string,
  overrides: { state?: string; attemptsStarted?: number } = {},
): Promise<string> {
  const challengeId = uuidv7();
  const state = overrides.state ?? 'OPEN';
  await db.query(
    `INSERT INTO domain_challenge
       (challenge_id, agent_id, bound_origin, dns_record_name, value_hash, expires_at, attempts_started,
        state, invalidation_reason, invalidated_at, truth_label)
     VALUES ($1, $2, 'https://x.shop-demo.net', '_aen-verification.x.shop-demo.net', $3,
             now() + interval '60 minutes', $4, $5,
             CASE WHEN $5 = 'INVALIDATED' THEN 'SUPERSEDED' END,
             CASE WHEN $5 = 'INVALIDATED' THEN now() END, 'SIMULATED')`,
    [
      challengeId,
      agentId,
      createHash('sha256').update(challengeId).digest(),
      overrides.attemptsStarted ?? 0,
      state,
    ],
  );
  return challengeId;
}

export async function insertQueuedAttempt(
  db: pg.Pool | pg.PoolClient,
  agentId: string,
  challengeId: string | null,
): Promise<string> {
  const attemptId = uuidv7();
  await db.query(
    `INSERT INTO verification_attempt (attempt_id, agent_id, challenge_id, checked_origin, status, truth_label)
     VALUES ($1, $2, $3, 'https://x.shop-demo.net', 'QUEUED', 'SIMULATED')`,
    [attemptId, agentId, challengeId],
  );
  return attemptId;
}

/** Runs `fn` with the session switched to the application role (to test grants). */
export async function asAppRole<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SET ROLE ${APP_ROLE}`);
    return await fn(client);
  } finally {
    await client.query('RESET ROLE');
    client.release();
  }
}

export interface ActiveAgentSpec {
  readonly name?: string;
  readonly skills?: readonly { id: string; tags: readonly string[] }[];
}

/**
 * Inserts an ACTIVE agent with a realistic technical card snapshot and skill index directly via SQL
 * (for discovery and pagination tests that need many agents). Tags are stored lowercased (C-004).
 */
export async function insertActiveAgent(
  db: pg.Pool | pg.PoolClient,
  spec: ActiveAgentSpec = {},
): Promise<AgentRow> {
  const agent = await insertPendingAgent(db);
  const skills = spec.skills ?? [{ id: 'general', tags: ['general'] }];
  const snapshot = {
    name: spec.name ?? 'Discovery Fixture',
    description: 'Fixture for discovery tests',
    version: '1.0.0',
    supportedInterfaces: [
      { url: `${agent.origin}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
    ],
    capabilities: { streaming: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['application/json'],
    skills: skills.map((s) => ({ id: s.id, name: s.id, description: '', tags: [...s.tags] })),
  };
  await db.query(
    `UPDATE agent SET status = 'ACTIVE', card_snapshot = $2::jsonb, card_digest = 'fixture-digest',
       a2a_protocol_version = '1.0.1', ownership_truth_label = 'SIMULATED', activated_at = now(),
       last_verified_at = now(), updated_at = now() WHERE agent_id = $1`,
    [agent.agentId, JSON.stringify(snapshot)],
  );
  for (const s of skills) {
    await db.query(`INSERT INTO agent_skill (agent_id, skill_id, tags) VALUES ($1, $2, $3)`, [
      agent.agentId,
      s.id,
      s.tags.map((t) => t.toLowerCase()),
    ]);
  }
  return agent;
}

/** Turns an agent into a five-field tombstone, as deactivation (US5) does. */
export async function tombstone(db: pg.Pool | pg.PoolClient, agentId: string): Promise<void> {
  await db.query(`DELETE FROM agent_skill WHERE agent_id = $1`, [agentId]);
  await db.query(
    `UPDATE agent SET status = 'DEACTIVATED', deactivated_at = now(), current_challenge_id = NULL, origin_kind = NULL,
       agent_card_url = NULL, card_snapshot = NULL, card_digest = NULL, a2a_protocol_version = NULL,
       ownership_truth_label = NULL, updated_at = NULL, activated_at = NULL, last_verified_at = NULL WHERE agent_id = $1`,
    [agentId],
  );
}
