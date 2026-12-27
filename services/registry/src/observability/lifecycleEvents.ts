// SPDX-License-Identifier: Apache-2.0
// Allowlisted lifecycle event writer (T025; FR-012, FR-025, C-014, D-018).
// Inserts exactly the data-model.md LifecycleEvent columns, inside the caller's transaction. Any key
// outside the allowlist is rejected, so no secret, challenge material, body or address can be
// written into the audit trail by mistake.
import { uuidv7 } from '../domain/ids.js';
import type { Queryable } from '../persistence/db.js';

export const LIFECYCLE_EVENT_TYPES = [
  'AGENT_REGISTERED',
  'CHALLENGE_ISSUED',
  'CHALLENGE_INVALIDATED',
  'VERIFICATION_REQUESTED',
  'VERIFICATION_STARTED',
  'VERIFICATION_FAILED',
  'AGENT_ACTIVATED',
  'ORIGIN_CHANGED',
  'AGENT_DEACTIVATED',
] as const;
export type LifecycleEventType = (typeof LIFECYCLE_EVENT_TYPES)[number];

export const AGENT_STATUSES = ['PENDING_VERIFICATION', 'ACTIVE', 'DEACTIVATED'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const ATTEMPT_STATUSES = [
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'ATTEMPT_ABANDONED',
] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export const TRUTH_LABELS = ['LIVE', 'SIMULATED', 'EXPLORATORY', 'FUTURE'] as const;
export type TruthLabel = (typeof TRUTH_LABELS)[number];

export type ActorType = 'OWNER' | 'SYSTEM';

export interface LifecycleEventInput {
  readonly agentId: string;
  readonly eventType: LifecycleEventType;
  readonly actorType: ActorType;
  readonly truthLabel: TruthLabel;
  readonly fromStatus?: AgentStatus;
  readonly toStatus?: AgentStatus;
  readonly attemptId?: string;
  readonly attemptNumber?: number;
  readonly attemptStatus?: AttemptStatus;
  readonly resultCode?: string;
}

const ALLOWED_KEYS = new Set<string>([
  'agentId',
  'eventType',
  'actorType',
  'truthLabel',
  'fromStatus',
  'toStatus',
  'attemptId',
  'attemptNumber',
  'attemptStatus',
  'resultCode',
]);

const RESULT_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

export class LifecycleEventValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'LifecycleEventValidationError';
  }
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new LifecycleEventValidationError(`Invalid ${field}`);
  }
  return value as T;
}

function validate(input: LifecycleEventInput): void {
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key))
      throw new LifecycleEventValidationError(`Field not allowed: ${key}`);
  }
  oneOf(input.eventType, LIFECYCLE_EVENT_TYPES, 'eventType');
  oneOf(input.actorType, ['OWNER', 'SYSTEM'] as const, 'actorType');
  oneOf(input.truthLabel, TRUTH_LABELS, 'truthLabel');
  if (input.fromStatus !== undefined) oneOf(input.fromStatus, AGENT_STATUSES, 'fromStatus');
  if (input.toStatus !== undefined) oneOf(input.toStatus, AGENT_STATUSES, 'toStatus');
  if (input.attemptStatus !== undefined)
    oneOf(input.attemptStatus, ATTEMPT_STATUSES, 'attemptStatus');
  if (input.resultCode !== undefined && !RESULT_CODE.test(input.resultCode)) {
    throw new LifecycleEventValidationError('Invalid resultCode');
  }
  if (
    input.attemptNumber !== undefined &&
    (!Number.isInteger(input.attemptNumber) || input.attemptNumber < 1 || input.attemptNumber > 5)
  ) {
    throw new LifecycleEventValidationError('Invalid attemptNumber');
  }
  const concernsAttempt =
    input.attemptId !== undefined ||
    input.attemptNumber !== undefined ||
    input.attemptStatus !== undefined ||
    input.resultCode !== undefined;
  if (concernsAttempt && (input.attemptId === undefined || input.attemptStatus === undefined)) {
    throw new LifecycleEventValidationError('Attempt events require attemptId and attemptStatus');
  }
  if (
    (input.fromStatus === undefined) !== (input.toStatus === undefined) &&
    input.eventType !== 'AGENT_REGISTERED'
  ) {
    throw new LifecycleEventValidationError(
      'Status transitions require both fromStatus and toStatus',
    );
  }
}

/** Writes one lifecycle event inside the caller's transaction and returns its event_id. */
export async function writeLifecycleEvent(
  client: Queryable,
  input: LifecycleEventInput,
): Promise<string> {
  validate(input);
  const eventId = uuidv7();
  await client.query(
    `INSERT INTO lifecycle_event
       (event_id, agent_id, event_type, actor_type, from_status, to_status,
        attempt_id, attempt_number, attempt_status, result_code, truth_label)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      eventId,
      input.agentId,
      input.eventType,
      input.actorType,
      input.fromStatus ?? null,
      input.toStatus ?? null,
      input.attemptId ?? null,
      input.attemptNumber ?? null,
      input.attemptStatus ?? null,
      input.resultCode ?? null,
      input.truthLabel,
    ],
  );
  return eventId;
}
