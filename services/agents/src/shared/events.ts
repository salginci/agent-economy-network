// SPDX-License-Identifier: Apache-2.0
// Agent event records (Feature 002 T018; FR-024, FR-025, FR-026; data-model.md §1.5, §3).
// - Each agent appends to its own append-only agent_event table. The truth label is LIVE for every
//   Feature 002 event.
// - Summaries are non-secret: keys and values that look like tokens, credentials or keys are refused
//   before anything is written.
// - Export reads one agent's own store and returns camelCase records (NDJSON for the CLI).
import { newId } from './ids.js';
import { DatabaseSync } from 'node:sqlite';
import {
  EVENT_TYPES,
  TRUTH_LABELS,
  type AgentRole,
  type EventType,
  type TruthLabel,
} from './eventTypes.js';
import type { AgentStore } from './store/sqlite.js';

export class EventError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'EventError';
  }
}

export interface EventInput {
  readonly type: EventType;
  readonly negotiationId?: string | null;
  /** Feature 003: the order an event belongs to, when there is one. */
  readonly orderId?: string | null;
  readonly messageId?: string | null;
  readonly summary: Readonly<Record<string, unknown>>;
  /** Always LIVE in Feature 002; any other value is refused. */
  readonly truthLabel?: TruthLabel;
}

export interface ExportedEvent {
  readonly seq: number;
  readonly eventId: string;
  readonly occurredAt: string;
  readonly agentRole: AgentRole;
  readonly agentId: string;
  readonly negotiationId: string | null;
  readonly orderId: string | null;
  readonly messageId: string | null;
  readonly eventType: EventType;
  readonly truthLabel: TruthLabel;
  readonly summary: Record<string, unknown>;
}

const SECRET_KEY =
  /^(authorization|token|accesstoken|bearer|credential|ownercredential|aen_owner_credential|password|secret|privatekey|private_key|jws|jwt|d)$/i;
const JWS_SHAPE = /[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const BEARER = /\bbearer\s+\S+/i;
const PEM = /-----BEGIN [A-Z ]*KEY-----/;
const MOCK_PRINCIPAL = /\bmock\.[A-Za-z0-9_-]{16,}/;

/** Throws if a summary could carry a token, credential or key (FR-026). Never echoes the value. */
export function assertNonSecretSummary(value: unknown, pathLabel = 'summary'): void {
  if (typeof value === 'string') {
    if (
      JWS_SHAPE.test(value) ||
      BEARER.test(value) ||
      PEM.test(value) ||
      MOCK_PRINCIPAL.test(value)
    ) {
      throw new EventError(`${pathLabel} contains a token-, credential- or key-shaped value`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNonSecretSummary(v, `${pathLabel}[${i}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k)) throw new EventError(`${pathLabel}.${k} is a secret-shaped field`);
      assertNonSecretSummary(v, `${pathLabel}.${k}`);
    }
  }
}

/**
 * Appends one event. Runs on the store's connection, so inside a caller's transaction it commits or
 * rolls back with that transaction.
 */
export function appendEvent(store: AgentStore, input: EventInput): ExportedEvent {
  if (!(EVENT_TYPES as readonly string[]).includes(input.type))
    throw new EventError('Unknown event type');
  const truthLabel = input.truthLabel ?? 'LIVE';
  if (!(TRUTH_LABELS as readonly string[]).includes(truthLabel)) {
    throw new EventError('Feature 002 events are always LIVE');
  }
  assertNonSecretSummary(input.summary);
  const eventId = newId();
  const occurredAt = store.nowIso();
  const summaryJson = JSON.stringify(input.summary);
  const row = store.db
    .prepare(
      `INSERT INTO agent_event (event_id, occurred_at, agent_role, agent_id, negotiation_id, order_id, message_id,
         event_type, truth_label, summary_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
    )
    .get(
      eventId,
      occurredAt,
      store.role,
      store.agentId,
      input.negotiationId ?? null,
      input.orderId ?? null,
      input.messageId ?? null,
      input.type,
      truthLabel,
      summaryJson,
    ) as { seq: number };
  return {
    seq: row.seq,
    eventId,
    occurredAt,
    agentRole: store.role,
    agentId: store.agentId,
    negotiationId: input.negotiationId ?? null,
    orderId: input.orderId ?? null,
    messageId: input.messageId ?? null,
    eventType: input.type,
    truthLabel,
    summary: { ...input.summary },
  };
}

interface EventRow {
  seq: number;
  event_id: string;
  occurred_at: string;
  agent_role: AgentRole;
  agent_id: string;
  negotiation_id: string | null;
  order_id: string | null;
  message_id: string | null;
  event_type: EventType;
  truth_label: TruthLabel;
  summary_json: string;
}

export interface EventFilter {
  readonly negotiationId?: string;
  /** Feature 003: only the events of one order. */
  readonly orderId?: string;
}

function readEvents(db: DatabaseSync, filter: EventFilter = {}): ExportedEvent[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.negotiationId !== undefined) {
    where.push('negotiation_id = ?');
    params.push(filter.negotiationId);
  }
  if (filter.orderId !== undefined) {
    where.push('order_id = ?');
    params.push(filter.orderId);
  }
  const sql = `SELECT * FROM agent_event${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY seq`;
  const rows = db.prepare(sql).all(...params) as unknown as EventRow[];
  return rows.map((r) => ({
    seq: r.seq,
    eventId: r.event_id,
    occurredAt: r.occurred_at,
    agentRole: r.agent_role,
    agentId: r.agent_id,
    negotiationId: r.negotiation_id,
    orderId: r.order_id,
    messageId: r.message_id,
    eventType: r.event_type,
    truthLabel: r.truth_label,
    summary: JSON.parse(r.summary_json) as Record<string, unknown>,
  }));
}

export function exportEvents(store: AgentStore, filter: EventFilter = {}): ExportedEvent[] {
  return readEvents(store.db, filter);
}

/**
 * Exports through a read-only connection, after checking the store belongs to the configured agent
 * (D-043). Used by the `events export` CLI, which must never write.
 */
export function exportEventsReadOnly(options: {
  path: string;
  role: AgentRole;
  agentId: string;
  negotiationId?: string;
  orderId?: string;
}): ExportedEvent[] {
  const db = new DatabaseSync(options.path, { readOnly: true, timeout: 10_000 });
  try {
    const identity = db
      .prepare('SELECT agent_role, agent_id FROM store_identity WHERE id = 1')
      .get() as { agent_role: string; agent_id: string } | undefined;
    if (identity?.agent_role !== options.role || identity.agent_id !== options.agentId) {
      throw new EventError('This store does not belong to the configured agent (D-043)');
    }
    return readEvents(db, {
      ...(options.negotiationId !== undefined ? { negotiationId: options.negotiationId } : {}),
      ...(options.orderId !== undefined ? { orderId: options.orderId } : {}),
    });
  } finally {
    db.close();
  }
}

export function toNdjson(events: readonly ExportedEvent[]): string {
  return events.map((e) => JSON.stringify(e)).join('\n') + (events.length > 0 ? '\n' : '');
}
