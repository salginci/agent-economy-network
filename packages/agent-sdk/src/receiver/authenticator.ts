// SPDX-License-Identifier: Apache-2.0
// Verification of inbound direct signed requests (D-054, D-064, D-065; D-055 specification §9 and §10).
// In order: no repeated security header; the signed-request extension is activated; path and authority
// match this agent's configured origin (never taken from headers for the signature); signature syntax;
// time window; target; content digest over the raw bytes; pre-verification with a held key and
// admission budgets; the caller's key, read fresh from the Registry by the claimed Agent ID; the
// signature; and last the nonce, committed durably before anything is dispatched.
// Nothing from a failed request reaches business logic, and no record holds a signature, nonce or key.
import { SIGNATURE_ALGORITHM } from '@aen/protocol/agentKeys';
import type { RegistryClient } from '../registryClient.js';
import {
  AGENT_ID_HEADER,
  SIGNATURE_SCHEME,
  SIGNED_REQUEST_EXTENSION_URI,
  SKEW_SECONDS,
  TARGET_AGENT_ID_HEADER,
  acceptSignatureHeader,
  collectHeaders,
  contentDigest,
  isWithinTime,
  parseSignature,
  verifySignature,
} from '../signature.js';
import {
  DEFAULT_ADMISSION_LIMITS,
  createAdmissionController,
  type AdmissionLimits,
} from './admission.js';
import { createKeyCache } from './keyCache.js';
import { createRefusalRecorder, type RefusalSummary } from './rejections.js';
import type { NonceStore } from './nonces.js';
import { resolveReceiverLimits, type ReceiverLimits } from './limits.js';
import { createSourceResolver, sourceKey } from './sourceAddress.js';

export const A2A_JSONRPC_PATH = '/a2a/jsonrpc';

/** No state change is committed for a request more than this long after its key lookup started. */
export const REVOCATION_WINDOW_MS = 10_000;

export type AuthRejectReason =
  | 'DUPLICATE_HEADER'
  | 'TARGET_URI_MISMATCH'
  | 'SIGNATURE_MALFORMED'
  | 'SIGNATURE_EXPIRED'
  | 'TARGET_AGENT_MISMATCH'
  | 'CONTENT_DIGEST_MISMATCH'
  | 'ADMISSION_LIMITED'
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
  /** The socket peer address; used only for the unverified per-source budget. */
  readonly remoteAddress?: string | undefined;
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
  | {
      readonly ok: false;
      readonly kind: 'REFUSED';
      readonly status: 401 | 429 | 503;
      readonly retryAfterSeconds?: number;
    };

export interface Authenticator {
  authenticate(request: SignedRequest): Promise<AuthOutcome>;
  /** Writes pending refusal counts. */
  close?(): void;
}

export class RevocationWindowError extends Error {}

/** What the application records. Every member is optional; refusals arrive already rate limited. */
export interface AuthenticatorEvents {
  accepted?(callerAgentId: string): void;
  rejected?(reason: AuthRejectReason): void;
  unavailable?(reason: string): void;
  suppressed?(summary: RefusalSummary): void;
}

export interface AuthenticatorDependencies {
  readonly registry: Pick<RegistryClient, 'getSigningKey'>;
  readonly nonces: NonceStore;
  readonly events?: AuthenticatorEvents;
  /** This agent's configured identity: the only source of the target URI. */
  readonly agentId: string;
  readonly agentOrigin: string;
  /** CIDR ranges whose X-Forwarded-For is believed. Default none. */
  readonly trustedProxies?: readonly string[];
  /** Operator limits (D-066). Validated; unset values take the approved defaults. */
  readonly receiverLimits?: Partial<ReceiverLimits>;
  /** Test seam: the fixed budgets of D-055 §10.3. */
  readonly limits?: Partial<Omit<AdmissionLimits, 'maxSources' | 'maxCallers'>>;
  /** Test seams. Real time by default. */
  readonly now?: () => number;
  readonly monotonicNow?: () => number;
}

export function createAuthenticator(deps: AuthenticatorDependencies): Authenticator {
  const now = deps.now ?? (() => Date.now());
  const monotonic = deps.monotonicNow ?? (() => performance.now());
  const origin = new URL(deps.agentOrigin);
  const targetUri = `${origin.origin}${A2A_JSONRPC_PATH}`;
  const defaultPort = origin.protocol === 'https:' ? ':443' : ':80';
  const bounds = resolveReceiverLimits(deps.receiverLimits);
  const admission = createAdmissionController(
    {
      ...DEFAULT_ADMISSION_LIMITS,
      ...deps.limits,
      maxSources: bounds.maxSourceAddresses,
      maxCallers: bounds.maxCachedCallers,
      establishedPerCaller: {
        ...DEFAULT_ADMISSION_LIMITS.establishedPerCaller,
        perSecond: bounds.callsPerOwnerPerSecond,
        ...deps.limits?.establishedPerCaller,
      },
      reserve: deps.limits?.reserve ?? bounds.reservePercent / 100,
    },
    monotonic,
  );
  const held = createKeyCache(
    { maxEntries: bounds.maxCachedCallers, ttlMs: bounds.cacheIdleSeconds * 1000 },
    monotonic,
  );
  const sourceOf = createSourceResolver(deps.trustedProxies);
  const refusals = createRefusalRecorder({
    writeSummary: (summary) => deps.events?.suppressed?.(summary),
    now,
  });
  /** Verified requests currently being processed: a second copy is a replay. */
  const processing = new Set<string>();

  const refuse = (reason: AuthRejectReason): AuthOutcome => {
    refusals.record(reason, () => deps.events?.rejected?.(reason));
    return { ok: false, kind: 'REFUSED', status: 401 };
  };
  const limited = (retryAfterSeconds: number): AuthOutcome => {
    refusals.record('ADMISSION_LIMITED', () => deps.events?.rejected?.('ADMISSION_LIMITED'));
    return { ok: false, kind: 'REFUSED', status: 429, retryAfterSeconds };
  };
  const unavailable = (reason: string): AuthOutcome => {
    refusals.record(reason, () => deps.events?.unavailable?.(reason));
    return { ok: false, kind: 'REFUSED', status: 503 };
  };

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
      const nonce = { caller: claimed, keyId: parsed.keyId, nonce: parsed.nonce };
      const nonceId = `${claimed} ${parsed.keyId} ${parsed.nonce}`;

      // Pre-verification (§10.2): a held key may only reject, or move the request to the reserved budget.
      const heldKey = held.get(claimed, parsed.keyId);
      if (heldKey !== undefined) {
        if (!verifySignature(parsed, request.method, targetUri, headers, heldKey))
          return refuse('SIGNATURE_INVALID');
        if (processing.has(nonceId)) return refuse('REPLAYED');
        try {
          if (deps.nonces.has(nonce)) return refuse('REPLAYED');
        } catch {
          return unavailable('REPLAY_STORE_UNAVAILABLE');
        }
      }

      const forwarded: string[] = [];
      for (let i = 0; i + 1 < request.rawHeaders.length; i += 2)
        if ((request.rawHeaders[i] as string).toLowerCase() === 'x-forwarded-for')
          forwarded.push(request.rawHeaders[i + 1] as string);
      const admitted = admission.admit({
        established: heldKey !== undefined,
        caller: held.groupOf(claimed),
        source: sourceKey(
          sourceOf(request.remoteAddress, forwarded.length > 0 ? forwarded.join(',') : undefined),
        ),
      });
      if (!admitted.ok) return limited(admitted.retryAfterSeconds);
      if (heldKey !== undefined) processing.add(nonceId);

      try {
        const started = monotonic();
        const key = await deps.registry.getSigningKey(claimed);
        if (!key.ok) {
          if (key.code !== 'NOT_FOUND') return unavailable(key.code);
          held.forget(claimed);
          return refuse('KEY_NOT_ACTIVE');
        }
        if (key.value.agentId === claimed) held.keepOnly(claimed, key.value.keyId);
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
          if (
            !deps.nonces.consume({ ...nonce, expires: parsed.expires }, now() / 1000 - SKEW_SECONDS)
          )
            return refuse('REPLAYED');
        } catch {
          return unavailable('REPLAY_STORE_UNAVAILABLE');
        }
        held.put(claimed, parsed.keyId, key.value.publicKey, key.value.ownerGroup);
        deps.events?.accepted?.(claimed);
        return {
          ok: true,
          callerAgentId: claimed,
          headers,
          assertFresh: () => {
            if (monotonic() - started > REVOCATION_WINDOW_MS) throw new RevocationWindowError();
          },
        };
      } finally {
        admitted.release();
        processing.delete(nonceId);
      }
    },
    close: () => refusals.close(),
  };
}

export interface AuthFailureResponse {
  readonly status: 401 | 429 | 503;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** Fixed bodies; nothing about the cause is revealed beyond the status. */
export function authFailureResponse(
  status: 401 | 429 | 503,
  retryAfterSeconds = 5,
): AuthFailureResponse {
  const json = { 'content-type': 'application/json' };
  if (status === 401)
    return {
      status,
      headers: {
        ...json,
        'www-authenticate': SIGNATURE_SCHEME,
        'accept-signature': acceptSignatureHeader(),
      },
      body: JSON.stringify({ error: 'unauthorized' }),
    };
  return {
    status,
    headers: { ...json, 'retry-after': String(retryAfterSeconds) },
    body: JSON.stringify({ error: status === 429 ? 'rate_limited' : 'unavailable' }),
  };
}
