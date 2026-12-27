// SPDX-License-Identifier: Apache-2.0
// The durable payment records, audit events and the seller's order gates (Feature 009 T004). One record per
// role and order; every state change appends one event in the same transaction. The file is owner-only: it
// holds signed authorizations until they are final.
import { chmodSync, closeSync, lstatSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { PaymentPayload, PaymentTruthLabel } from '@aen/agent-sdk';
import { PaymentError } from './network.js';
import { FINAL, OUTSTANDING, canTransition, type PaymentState, type Role } from './states.js';

export interface Evidence {
  readonly transaction: string;
  readonly blockNumber: string;
  readonly blockHash: string;
  readonly confirmations: string;
  readonly verifiedAt: string;
  readonly truthLabel: PaymentTruthLabel;
}

export interface PaymentRecord {
  readonly role: Role;
  readonly paymentId: string;
  readonly orderId: string;
  readonly negotiationId: string;
  readonly contextId: string;
  readonly negotiationTaskId: string;
  readonly productId: string;
  readonly orderPlacedAt: string;
  /** The chain head when terms were seen: where a search for the transfer starts. */
  readonly fromBlock: string;
  readonly buyerAgentId: string;
  readonly sellerAgentId: string;
  readonly payTo: string;
  readonly payer?: string;
  readonly amountCents: number;
  readonly nonce?: string;
  readonly validBefore: number;
  /** The signed payload. Sensitive: never logged, removed once the state is final. */
  readonly authorization?: PaymentPayload;
  /** A transaction the facilitator named. Not evidence of anything. */
  readonly claimedTransaction?: string;
  /** Why the facilitator refused or could not be relied on: a short code of its own. Not evidence. */
  readonly facilitatorReason?: string;
  /** Since when chain checks have been failing or incomplete. Held, which does not mean unpaid. */
  readonly verificationPendingSince?: string;
  readonly state: PaymentState;
  readonly reason?: string;
  readonly evidence?: Evidence;
  readonly truthLabel: PaymentTruthLabel;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type NewPayment = Omit<PaymentRecord, 'paymentId' | 'state' | 'createdAt' | 'updatedAt'>;
type Patch = Partial<
  Pick<
    PaymentRecord,
    | 'payer'
    | 'payTo'
    | 'nonce'
    | 'authorization'
    | 'claimedTransaction'
    | 'facilitatorReason'
    | 'reason'
    | 'evidence'
    | 'fromBlock'
  >
>;

export interface PaymentEvent {
  readonly at: string;
  readonly type: string;
  readonly role: Role;
  readonly paymentId: string | null;
  readonly orderId: string;
  readonly negotiationId: string | null;
  readonly state: string | null;
  readonly reason: string | null;
  readonly transaction: string | null;
  readonly facilitatorReason?: string;
  readonly truthLabel: string;
}

export type GateState = 'OPEN' | 'PAYMENT_HELD' | 'CANCELED';
export interface Gate {
  readonly orderId: string;
  readonly state: GateState;
  /** Unix seconds: when the unpaid order expires. */
  readonly expiresAt: number;
}

const EVENT_TYPE: Record<PaymentState, string> = {
  REQUIRED: 'PAYMENT_TERMS_ISSUED',
  REFUSED: 'PAYMENT_REFUSED',
  AUTHORIZED: 'PAYMENT_AUTHORIZED',
  SUBMITTED: 'PAYMENT_SUBMITTED',
  UNKNOWN: 'PAYMENT_UNKNOWN',
  FAILED: 'PAYMENT_FAILED',
  SETTLED: 'PAYMENT_SETTLED',
  EXPIRED: 'PAYMENT_EXPIRED',
};

export function openPaymentStore(file: string, now: () => number = Date.now) {
  closeSync(openSync(file, 'a', 0o600));
  if (!lstatSync(file).isFile()) throw new PaymentError('STORE_UNSAFE', `${file} is not a file`);
  chmodSync(file, 0o600);
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = 5000;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS payments (
      role TEXT NOT NULL, order_id TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (role, order_id));
    CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, event TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS gates (
      order_id TEXT PRIMARY KEY, state TEXT NOT NULL, expires_at INTEGER NOT NULL);`);

  let depth = 0;
  /** Runs `fn` in one write transaction; nested calls join it. */
  function transaction<T>(fn: () => T): T {
    if (depth > 0) return fn();
    db.exec('BEGIN IMMEDIATE');
    depth++;
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    } finally {
      depth--;
    }
  }

  const iso = () => new Date(now()).toISOString();
  const get = (role: Role, orderId: string): PaymentRecord | undefined => {
    const row = db
      .prepare('SELECT record FROM payments WHERE role = ? AND order_id = ?')
      .get(role, orderId);
    return row === undefined ? undefined : (JSON.parse(row['record'] as string) as PaymentRecord);
  };
  const list = (role: Role): PaymentRecord[] =>
    db
      .prepare('SELECT record FROM payments WHERE role = ?')
      .all(role)
      .map((row) => JSON.parse(row['record'] as string) as PaymentRecord);

  function append(event: Omit<PaymentEvent, 'at'>): void {
    db.prepare('INSERT INTO events (event) VALUES (?)').run(
      JSON.stringify({ at: iso(), ...event }),
    );
  }
  const eventOf = (r: PaymentRecord, type: string) => ({
    type,
    role: r.role,
    paymentId: r.paymentId,
    orderId: r.orderId,
    negotiationId: r.negotiationId,
    state: r.state,
    reason: r.reason ?? null,
    transaction: r.evidence?.transaction ?? null,
    truthLabel: r.truthLabel,
    ...((r.state === 'FAILED' || r.state === 'UNKNOWN') && r.facilitatorReason !== undefined
      ? { facilitatorReason: r.facilitatorReason }
      : {}),
  });
  function write(record: PaymentRecord): void {
    db.prepare(
      'INSERT INTO payments (role, order_id, record) VALUES (?, ?, ?) ON CONFLICT (role, order_id) DO UPDATE SET record = excluded.record',
    ).run(record.role, record.orderId, JSON.stringify(record));
  }
  const gate = (orderId: string): Gate | undefined => {
    const row = db.prepare('SELECT * FROM gates WHERE order_id = ?').get(orderId);
    return row === undefined
      ? undefined
      : { orderId, state: row['state'] as GateState, expiresAt: row['expires_at'] as number };
  };

  return {
    transaction,
    get,
    list,

    /** Stores a new REQUIRED record, or returns the one that already exists for this role and order. */
    create(input: NewPayment): PaymentRecord {
      return transaction(() => {
        const existing = get(input.role, input.orderId);
        if (existing !== undefined) return existing;
        const at = iso();
        const record: PaymentRecord = {
          ...input,
          paymentId: randomUUID(),
          state: 'REQUIRED',
          createdAt: at,
          updatedAt: at,
        };
        write(record);
        append(eventOf(record, EVENT_TYPE.REQUIRED));
        return record;
      });
    },

    /** Moves a record along a listed transition; `from`, when given, must be its current state. */
    move(
      role: Role,
      orderId: string,
      to: PaymentState,
      patch: Patch = {},
      from?: readonly PaymentState[],
    ): PaymentRecord {
      return transaction(() => {
        const current = get(role, orderId);
        if (current === undefined) throw new PaymentError('NO_PAYMENT');
        if (
          !canTransition(role, current.state, to) ||
          (from !== undefined && !from.includes(current.state))
        )
          throw new PaymentError('ILLEGAL_TRANSITION', `${current.state} to ${to}`);
        const next: Record<string, unknown> = { ...current, state: to, updatedAt: iso() };
        // A reason belongs to the state that set it.
        delete next['reason'];
        // An earlier attempt's transaction says nothing about a new one.
        if (to === 'SUBMITTED') {
          delete next['claimedTransaction'];
          delete next['facilitatorReason'];
        }
        Object.assign(next, patch);
        if (FINAL.includes(to)) {
          delete next['authorization'];
          delete next['verificationPendingSince'];
        }
        const record = next as unknown as PaymentRecord;
        write(record);
        append(eventOf(record, EVENT_TYPE[to]));
        return record;
      });
    },

    /** Stores the signed payload once. It is never replaced. */
    setAuthorization(role: Role, orderId: string, authorization: PaymentPayload): PaymentRecord {
      return transaction(() => {
        const current = get(role, orderId);
        if (current === undefined || current.authorization !== undefined)
          throw new PaymentError('AUTHORIZATION_EXISTS');
        const record = { ...current, authorization, updatedAt: iso() };
        write(record);
        return record;
      });
    },

    setVerificationPending(role: Role, orderId: string, pending: boolean): void {
      transaction(() => {
        const current = get(role, orderId);
        if (current === undefined || FINAL.includes(current.state)) return;
        if (pending === (current.verificationPendingSince !== undefined)) return;
        const next: Record<string, unknown> = { ...current };
        if (pending) next['verificationPendingSince'] = iso();
        else delete next['verificationPendingSince'];
        write(next as unknown as PaymentRecord);
      });
    },

    note(role: Role, orderId: string, claimedTransaction: string): void {
      transaction(() => {
        const current = get(role, orderId);
        if (current !== undefined && !FINAL.includes(current.state))
          write({ ...current, claimedTransaction, updatedAt: iso() });
      });
    },

    /** Cents that count against the rolling 24-hour limit. */
    countedCents(): number {
      const since = now() - 24 * 60 * 60 * 1000;
      return list('buyer')
        .filter(
          (r) =>
            OUTSTANDING.includes(r.state) ||
            (r.state === 'SETTLED' && Date.parse(r.evidence?.verifiedAt ?? r.updatedAt) > since),
        )
        .reduce((sum, r) => sum + r.amountCents, 0);
    },

    /** An audit event that is not a payment state change. */
    record(event: Omit<PaymentEvent, 'at'>): void {
      transaction(() => append(event));
    },
    events(orderId?: string): PaymentEvent[] {
      return db
        .prepare('SELECT event FROM events ORDER BY seq')
        .all()
        .map((row) => JSON.parse(row['event'] as string) as PaymentEvent)
        .filter((e) => orderId === undefined || e.orderId === orderId);
    },

    gate,
    /** Created when the order is placed; an existing gate is never reset. */
    openGate(orderId: string, expiresAt: number): Gate {
      return transaction(() => {
        db.prepare('INSERT OR IGNORE INTO gates VALUES (?, ?, ?)').run(orderId, 'OPEN', expiresAt);
        return gate(orderId) as Gate;
      });
    },
    /** Compare and set: true only if the gate was in `from`. */
    setGate(orderId: string, from: GateState, to: GateState): boolean {
      return transaction(
        () =>
          db
            .prepare('UPDATE gates SET state = ? WHERE order_id = ? AND state = ?')
            .run(to, orderId, from).changes === 1,
      );
    },

    close: () => db.close(),
  };
}

export type PaymentStore = ReturnType<typeof openPaymentStore>;
