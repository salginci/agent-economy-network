// Market Agent request authentication: direct signed requests (D-054, D-064; D-055 specification §9).
// In order: no repeated security header; the signed-request extension is activated (else -32008);
// path and authority match this agent's configured origin (never taken from headers for the signature);
// signature syntax; time window; target; content digest over the raw bytes; the caller's key, read
// fresh from the Registry by the claimed Agent ID; the signature; and last the nonce, committed durably
// before anything is dispatched. Nothing from a failed request reaches business logic.
// Failures: 401 with a fixed body, or 503 when the Registry or replay store cannot answer. Events record
// reason codes and the verified caller only, never a signature, nonce or key.
import type { FastifyReply } from 'fastify';
import { A2A_JSONRPC_PATH } from '../shared/cards.js';
import { appendEvent } from '../shared/events.js';
import type { RegistryClient } from '../shared/registryClient.js';
import {
  SIGNATURE_SCHEME,
  SIGNED_REQUEST_EXTENSION_URI,
  TARGET_AGENT_ID_HEADER,
  AGENT_ID_HEADER,
  SKEW_SECONDS,
  acceptSignatureHeader,
  collectHeaders,
  contentDigest,
  isWithinTime,
  parseSignature,
  verifySignature,
} from '../shared/signatures/httpSignature.js';
import { SIGNATURE_ALGORITHM } from '@aen/registry/crypto/agentKeys';
import type { AgentStore } from '../shared/store/sqlite.js';

/** No state change is committed for a request more than this long after its key lookup started. */
export const REVOCATION_WINDOW_MS = 10_000;

export type AuthRejectReason =
  | 'DUPLICATE_HEADER'
  | 'TARGET_URI_MISMATCH'
  | 'SIGNATURE_MALFORMED'
  | 'SIGNATURE_EXPIRED'
  | 'TARGET_AGENT_MISMATCH'
  | 'CONTENT_DIGEST_MISMATCH'
  | 'KEY_NOT_ACTIVE'
  | 'KEY_MISMATCH'
  | 'SIGNATURE_INVALID'
  | 'REPLAYED';

export interface SignedRequest {
  readonly method: string;
  /** The request target exactly as received (path and any query). */
  readonly target: string;
  /** Unmerged header list (name, value, name, value …). */
  readonly rawHeaders: readonly string[];
  readonly body: Buffer;
}

export type AuthOutcome =
  | {
      readonly ok: true;
      readonly callerAgentId: string;
      readonly headers: Readonly<Record<string, string>>;
      /** Throws once the revocation window has passed. */
      readonly assertFresh: () => void;
    }
  | { readonly ok: false; readonly kind: 'EXTENSION_REQUIRED' }
  | { readonly ok: false; readonly kind: 'REFUSED'; readonly status: 401 | 503 };

export interface Authenticator {
  authenticate(request: SignedRequest): Promise<AuthOutcome>;
}

export class RevocationWindowError extends Error {}

export interface AuthenticatorDependencies {
  readonly registry: RegistryClient;
  readonly store: AgentStore;
  /** This agent's configured identity: the only source of the target URI. */
  readonly agentId: string;
  readonly agentOrigin: string;
  /** Test seams. Real time by default: signatures are not subject to the store's business clock. */
  readonly now?: () => number;
  readonly monotonicNow?: () => number;
}

export function createAuthenticator(deps: AuthenticatorDependencies): Authenticator {
  const now = deps.now ?? (() => Date.now());
  const monotonic = deps.monotonicNow ?? (() => performance.now());
  const origin = new URL(deps.agentOrigin);
  const targetUri = `${origin.origin}${A2A_JSONRPC_PATH}`;
  const defaultPort = origin.protocol === 'https:' ? ':443' : ':80';

  const record = (
    type: 'AUTH_ACCEPTED' | 'AUTH_REJECTED' | 'ACTIVE_CHECK_PASSED' | 'ACTIVE_CHECK_FAILED',
    summary: Record<string, unknown>,
  ) => deps.store.transaction(() => appendEvent(deps.store, { type, summary }));

  const refuse = (reason: AuthRejectReason): AuthOutcome => {
    record('AUTH_REJECTED', { reason });
    return { ok: false, kind: 'REFUSED', status: 401 };
  };
  const unavailable = (): AuthOutcome => ({ ok: false, kind: 'REFUSED', status: 503 });

  /** False when the nonce was already used. */
  function consumeNonce(caller: string, keyId: string, nonce: string, expires: number): boolean {
    return deps.store.transaction((db) => {
      db.prepare('DELETE FROM signed_request_nonce WHERE expires_at < ?').run(
        Math.floor(now() / 1000) - SKEW_SECONDS - 60,
      );
      const inserted = db
        .prepare(
          'INSERT OR IGNORE INTO signed_request_nonce (caller_agent_id, key_id, nonce, expires_at) VALUES (?, ?, ?, ?)',
        )
        .run(caller, keyId, nonce, expires);
      return inserted.changes === 1;
    });
  }

  return {
    async authenticate(request) {
      const headers = collectHeaders(request.rawHeaders);
      if (headers === null) return refuse('DUPLICATE_HEADER');
      const activated = (headers['a2a-extensions'] ?? '').split(',').map((s) => s.trim());
      if (!activated.includes(SIGNED_REQUEST_EXTENSION_URI))
        return { ok: false, kind: 'EXTENSION_REQUIRED' };

      const host = (headers['host'] ?? '').toLowerCase().replace(new RegExp(`${defaultPort}$`), '');
      if (request.method !== 'POST' || request.target !== A2A_JSONRPC_PATH || host !== origin.host)
        return refuse('TARGET_URI_MISMATCH');
      const parsed = parseSignature(headers);
      if (parsed === null) return refuse('SIGNATURE_MALFORMED');
      if (!isWithinTime(parsed, Math.floor(now() / 1000))) return refuse('SIGNATURE_EXPIRED');
      if (headers[TARGET_AGENT_ID_HEADER] !== deps.agentId) return refuse('TARGET_AGENT_MISMATCH');
      if (headers['content-digest'] !== contentDigest(request.body))
        return refuse('CONTENT_DIGEST_MISMATCH');

      const claimed = headers[AGENT_ID_HEADER] as string;
      const started = monotonic();
      const key = await deps.registry.getSigningKey(claimed);
      if (!key.ok) {
        if (key.code === 'NOT_FOUND') return refuse('KEY_NOT_ACTIVE');
        record('ACTIVE_CHECK_FAILED', { reason: key.code });
        return unavailable();
      }
      if (
        key.value.agentId !== claimed ||
        key.value.keyId !== parsed.keyId ||
        key.value.algorithm !== parsed.algorithm ||
        parsed.algorithm !== SIGNATURE_ALGORITHM ||
        key.value.status !== 'ACTIVE'
      )
        return refuse('KEY_MISMATCH');
      if (!verifySignature(parsed, request.method, targetUri, headers, key.value.publicKey))
        return refuse('SIGNATURE_INVALID');

      try {
        if (!consumeNonce(claimed, parsed.keyId, parsed.nonce, parsed.expires))
          return refuse('REPLAYED');
      } catch {
        return unavailable();
      }
      record('AUTH_ACCEPTED', { callerAgentId: claimed });
      record('ACTIVE_CHECK_PASSED', { callerAgentId: claimed });
      return {
        ok: true,
        callerAgentId: claimed,
        headers,
        assertFresh: () => {
          if (monotonic() - started > REVOCATION_WINDOW_MS) throw new RevocationWindowError();
        },
      };
    },
  };
}

/** Fixed bodies; nothing about the cause is revealed beyond the status. */
export function sendAuthFailure(reply: FastifyReply, status: 401 | 503): FastifyReply {
  if (status === 401) {
    return reply
      .code(401)
      .header('www-authenticate', SIGNATURE_SCHEME)
      .header('accept-signature', acceptSignatureHeader())
      .type('application/json')
      .send({ error: 'unauthorized' });
  }
  return reply
    .code(503)
    .header('retry-after', '5')
    .type('application/json')
    .send({ error: 'unavailable' });
}
