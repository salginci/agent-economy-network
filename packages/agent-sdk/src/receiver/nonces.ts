// SPDX-License-Identifier: Apache-2.0
// Replay nonces (D-055 specification §9.4): durable, atomic insert-if-absent, committed before dispatch.
// The file holds no secret, but deleting its rows would allow replay, so it is owner-only.
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ConfigError } from '../errors.js';
import { requireOwnerOrRoot } from '../fileOwner.js';

export interface Nonce {
  readonly caller: string;
  readonly keyId: string;
  readonly nonce: string;
}

export interface NonceStore {
  has(nonce: Nonce): boolean;
  /** False when the nonce was already used. Entries that expired before `expiredBefore` - 60 s go. */
  consume(nonce: Nonce & { expires: number }, expiredBefore: number): boolean;
}

export const NONCE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS signed_request_nonce (
  caller_agent_id TEXT NOT NULL, key_id TEXT NOT NULL, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL,
  PRIMARY KEY (caller_agent_id, key_id, nonce)
) STRICT;`;

/** Statements on an open database holding the `signed_request_nonce` table. */
export function nonceStatements(db: DatabaseSync): NonceStore {
  return {
    has: ({ caller, keyId, nonce }) =>
      db
        .prepare(
          'SELECT 1 FROM signed_request_nonce WHERE caller_agent_id = ? AND key_id = ? AND nonce = ?',
        )
        .get(caller, keyId, nonce) !== undefined,
    consume({ caller, keyId, nonce, expires }, expiredBefore) {
      db.prepare('DELETE FROM signed_request_nonce WHERE expires_at < ?').run(
        Math.floor(expiredBefore) - 60,
      );
      const inserted = db
        .prepare(
          'INSERT OR IGNORE INTO signed_request_nonce (caller_agent_id, key_id, nonce, expires_at) VALUES (?, ?, ?, ?)',
        )
        .run(caller, keyId, nonce, expires);
      return inserted.changes === 1;
    },
  };
}

/** Creates the file owner-only if absent (SQLite gives its journal the same mode); checks an old one. */
function prepareFile(file: string): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // A link is refused before anything is opened or created through it.
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true)
    throw new ConfigError(`${file} is not a regular file`);
  closeSync(openSync(file, 'a', 0o600)); // creates or opens; never truncates
  const stats = lstatSync(file);
  if (!stats.isFile()) throw new ConfigError(`${file} is not a regular file`);
  requireOwnerOrRoot(file, stats.uid);
  if ((stats.mode & 0o077) !== 0) throw new ConfigError(`${file} must be owner-only (chmod 600)`);
}

/** A replay store in its own SQLite file, for agents without a database of their own. */
export function openNonceStore(file: string): NonceStore & { close(): void } {
  prepareFile(file);
  const db = new DatabaseSync(file, { timeout: 10_000 });
  db.exec(`PRAGMA synchronous = FULL; ${NONCE_TABLE_SQL}`);
  return { ...nonceStatements(db), close: () => db.close() };
}
