// SPDX-License-Identifier: Apache-2.0
// Opaque, tamper-proof discovery cursor (T075; R-09, D-017).
// Format: base64url(JSON payload) "." base64url(HMAC-SHA256(payload)). The payload holds a version,
// the last agent_id of the previous page and a digest of the normalized filters, so a cursor can
// neither be forged nor replayed with different filters. Any problem → 400 INVALID_CURSOR with no
// detail about which check failed.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ProblemError } from '../../api/problems.js';
import { isUuid } from '../ids.js';

export const CURSOR_VERSION = 1;
export const MAX_CURSOR_LENGTH = 512;

export interface DiscoveryFilters {
  /** Exact A2A skill id (case-sensitive). */
  readonly skillId?: string;
  /** Lowercased tag. */
  readonly tag?: string;
}

interface CursorPayload {
  readonly v: number;
  readonly a: string;
  readonly f: string;
}

/**
 * Digest of the normalized filters a cursor is bound to. `scope` separates cursor families (public
 * discovery vs one owner's listing) so a cursor from one can never be replayed against the other.
 */
export function filterDigest(filters: DiscoveryFilters, scope = 'discovery'): string {
  const canonical = JSON.stringify([scope, filters.skillId ?? null, filters.tag ?? null]);
  return createHash('sha256').update(canonical).digest('base64url').slice(0, 22);
}

function sign(payload: string, key: Buffer): Buffer {
  return createHmac('sha256', key).update(payload).digest();
}

export function encodeCursor(
  afterAgentId: string,
  filters: DiscoveryFilters,
  key: Buffer,
  scope = 'discovery',
): string {
  const payload: CursorPayload = {
    v: CURSOR_VERSION,
    a: afterAgentId,
    f: filterDigest(filters, scope),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body, key).toString('base64url')}`;
}

/** Returns the agent_id to continue after, or throws 400 INVALID_CURSOR. */
export function decodeCursor(
  cursor: string,
  filters: DiscoveryFilters,
  key: Buffer,
  scope = 'discovery',
): string {
  const invalid = (): never => {
    throw new ProblemError('INVALID_CURSOR');
  };
  if (cursor.length === 0 || cursor.length > MAX_CURSOR_LENGTH) return invalid();
  const parts = cursor.split('.');
  if (
    parts.length !== 2 ||
    !/^[A-Za-z0-9_-]+$/.test(parts[0] ?? '') ||
    !/^[A-Za-z0-9_-]+$/.test(parts[1] ?? '')
  ) {
    return invalid();
  }
  const [body, signature] = parts as [string, string];
  const given = Buffer.from(signature, 'base64url');
  // Only the canonical encoding is accepted. Otherwise the unused trailing bits of base64url would let
  // one cursor be spelled several ways (no forgery, but the token would not be unique).
  if (given.toString('base64url') !== signature) return invalid();
  if (Buffer.from(body, 'base64url').toString('base64url') !== body) return invalid();
  const expected = sign(body, key);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return invalid();
  let payload: Partial<CursorPayload>;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<CursorPayload>;
  } catch {
    return invalid();
  }
  if (
    payload.v !== CURSOR_VERSION ||
    !isUuid(payload.a) ||
    payload.f !== filterDigest(filters, scope)
  ) {
    return invalid();
  }
  return payload.a;
}
