// SPDX-License-Identifier: Apache-2.0
// PostgreSQL access helpers (T019; D-016). Uses the approved `pg` client.
import pg from 'pg';

export type IsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export interface PoolOptions {
  readonly connectionString: string;
  readonly max?: number;
  readonly statementTimeoutMs?: number;
  readonly applicationName?: string;
}

export function createPool(options: PoolOptions): pg.Pool {
  return new pg.Pool({
    connectionString: options.connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? 'aen-registry',
    statement_timeout: options.statementTimeoutMs ?? 10_000,
  });
}

export type ServiceRole = 'api' | 'worker';

/** The only fields a pool error log may carry (R1 of the post-US5 analysis). */
export interface PoolErrorLogEntry {
  readonly serviceRole: ServiceRole;
  readonly component: 'postgres_pool';
  readonly event: 'idle_client_error';
  readonly errorCode: string;
}

const POOL_ERROR_LOGGER = Symbol.for('aen.registry.poolErrorLogger');

/**
 * Reduces an error to a safe, bounded code: a PostgreSQL SQLSTATE (for example 57P01) or a Node
 * system error code (for example ECONNRESET). Anything else becomes UNKNOWN. The error's message,
 * stack, client, host, connection string or query are never read into the log.
 */
export function safePoolErrorCode(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && (/^[0-9A-Z]{5}$/.test(code) || /^E[A-Z0-9_]{1,30}$/.test(code)))
    return code;
  return 'UNKNOWN';
}

/**
 * Registers one `error` listener on the pool. pg-pool emits `error` when an idle client fails (for
 * example the server terminates its connection). Without a listener Node treats that as an
 * uncaught exception and the process crashes. pg-pool has already removed the failed client by the
 * time the event fires; the listener only logs, synchronously and without throwing. Query errors are
 * not emitted here: they keep rejecting their promises as before. Idempotent per pool.
 */
export function attachPoolErrorLogger(
  pool: pg.Pool,
  logger: { error(entry: PoolErrorLogEntry, message: string): void },
  serviceRole: ServiceRole,
): pg.Pool {
  const marked = pool as pg.Pool & { [POOL_ERROR_LOGGER]?: true };
  if (marked[POOL_ERROR_LOGGER] === true) return pool;
  pool.on('error', (error: unknown) => {
    try {
      logger.error(
        {
          serviceRole,
          component: 'postgres_pool',
          event: 'idle_client_error',
          errorCode: safePoolErrorCode(error),
        },
        'idle database client error',
      );
    } catch {
      // A failing logger must never turn a recoverable idle-client error into a crash.
    }
  });
  marked[POOL_ERROR_LOGGER] = true;
  return pool;
}

export type Queryable = Pick<pg.PoolClient, 'query'>;

export interface TransactionOptions {
  readonly isolationLevel?: IsolationLevel;
}

/**
 * Runs `fn` inside one transaction on a dedicated client. Commits on success and rolls back on any
 * error, which is re-thrown unchanged. There is no automatic retry.
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${options.isolationLevel ?? 'READ COMMITTED'}`);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The connection may already be broken; the original error is what matters.
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Selects rows and locks them for the rest of the current transaction (`FOR UPDATE`).
 * `sql` must be a complete SELECT statement without a locking clause.
 */
export async function selectForUpdate<R extends pg.QueryResultRow>(
  client: Queryable,
  sql: string,
  params: readonly unknown[],
  options: { readonly skipLocked?: boolean } = {},
): Promise<R[]> {
  if (/\bFOR\s+(UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)\b/i.test(sql)) {
    throw new Error('selectForUpdate: sql must not already contain a locking clause');
  }
  const lock = options.skipLocked === true ? ' FOR UPDATE SKIP LOCKED' : ' FOR UPDATE';
  const result = await client.query<R>(sql + lock, params as unknown[]);
  return result.rows;
}

/** PostgreSQL SQLSTATE codes the Registry maps explicitly. */
export const SqlState = {
  UniqueViolation: '23505',
  ForeignKeyViolation: '23503',
  CheckViolation: '23514',
  NotNullViolation: '23502',
  SerializationFailure: '40001',
  DeadlockDetected: '40P01',
  InsufficientPrivilege: '42501',
} as const;

export type DatabaseErrorKind =
  | 'unique_violation'
  | 'foreign_key_violation'
  | 'check_violation'
  | 'not_null_violation'
  | 'serialization_failure'
  | 'insufficient_privilege'
  | 'other';

export interface ClassifiedDatabaseError {
  readonly kind: DatabaseErrorKind;
  /** Constraint name, for internal mapping and redacted logs only. Never sent to clients. */
  readonly constraint: string | undefined;
}

function isPgError(error: unknown): error is pg.DatabaseError {
  return error instanceof Error && typeof (error as { code?: unknown }).code === 'string';
}

export function classifyDatabaseError(error: unknown): ClassifiedDatabaseError | null {
  if (!isPgError(error)) return null;
  const constraint = error.constraint ?? undefined;
  switch (error.code) {
    case SqlState.UniqueViolation:
      return { kind: 'unique_violation', constraint };
    case SqlState.ForeignKeyViolation:
      return { kind: 'foreign_key_violation', constraint };
    case SqlState.CheckViolation:
      return { kind: 'check_violation', constraint };
    case SqlState.NotNullViolation:
      return { kind: 'not_null_violation', constraint };
    case SqlState.SerializationFailure:
    case SqlState.DeadlockDetected:
      return { kind: 'serialization_failure', constraint };
    case SqlState.InsufficientPrivilege:
      return { kind: 'insufficient_privilege', constraint };
    default:
      return { kind: 'other', constraint };
  }
}

/** True when `error` is a unique violation, optionally of a specific named constraint or index. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const classified = classifyDatabaseError(error);
  if (classified?.kind !== 'unique_violation') return false;
  return constraint === undefined || classified.constraint === constraint;
}
