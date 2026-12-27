// SPDX-License-Identifier: Apache-2.0
// SSRF-safe Agent Card fetch core (T055/T056; FR-006, FR-022, R-05, R-06, D-014).
// - Fetches only `<canonical-origin>/.well-known/agent-card.json`.
// - Resolves the host ONCE per fetch and validates EVERY address with the policy; a single forbidden
//   address fails the fetch (no picking a "good" one). The connection is pinned to the validated
//   address through the connector's lookup, so the HTTP client never re-resolves (DNS rebinding).
// - After connecting, the socket's remote address must equal the pinned address and still pass the
//   policy; otherwise the socket is destroyed.
// - Uses a dedicated undici Agent: no global dispatcher, no proxy environment variables, no
//   redirects (any 3xx fails), TLS hostname verification, strict timeouts and size limits.
import type { LookupAddress } from 'node:dns';
import type { Socket } from 'node:net';
import { Agent, buildConnector, request } from 'undici';
import { canonicalAddress, type AddressPolicy } from './addressPolicy.js';
import { EgressError, type EgressResultCode } from './errors.js';

export const AGENT_CARD_PATH = '/.well-known/agent-card.json';
export const USER_AGENT = 'AEN-Registry-Verifier/0.0.0';

export interface FetchLimits {
  readonly connectTimeoutMs: number;
  readonly headersTimeoutMs: number;
  readonly totalTimeoutMs: number;
  readonly maxBodyBytes: number;
  readonly maxHeaderBytes: number;
}

/** Research R-05 limits. */
export const DEFAULT_FETCH_LIMITS: FetchLimits = {
  connectTimeoutMs: 3_000,
  headersTimeoutMs: 5_000,
  totalTimeoutMs: 10_000,
  maxBodyBytes: 256 * 1024,
  maxHeaderBytes: 16 * 1024,
};

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type AddressResolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface FetchTarget {
  readonly canonicalOrigin: string;
  readonly host: string;
}

export interface FetchCoreOptions {
  readonly scheme: 'https' | 'http';
  readonly resolve: AddressResolver;
  readonly policy: AddressPolicy;
  /** Result code used when the policy rejects an address or the connected peer. */
  readonly forbiddenCode: Extract<
    EgressResultCode,
    'DESTINATION_FORBIDDEN' | 'LOCALHOST_NOT_LOOPBACK'
  >;
  readonly limits: FetchLimits;
  /** Extra trusted CA certificates (tests only; production uses the system trust store). */
  readonly ca?: string | Buffer;
  /**
   * Test seam only: TCP port to connect to instead of the URL's port. The request URL, Host header
   * and TLS server name are unchanged, so local fixtures can stand in for port 443.
   */
  readonly connectPortOverride?: number;
}

export interface FetchedCard {
  readonly body: Buffer;
  readonly contentType: string;
}

/** Checks the connected peer against the pinned address and the policy. */
export function verifyPeer(
  socket: Pick<Socket, 'remoteAddress'>,
  pinned: ResolvedAddress,
  policy: AddressPolicy,
): boolean {
  const remote = socket.remoteAddress;
  if (remote === undefined) return false;
  const remoteCanonical = canonicalAddress(remote);
  return (
    remoteCanonical !== null &&
    remoteCanonical === canonicalAddress(pinned.address) &&
    policy.classify(remote).allowed
  );
}

const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** Maps a transport failure to a bounded egress code (also used by pinnedRequest, Feature 002). */
export function mapError(error: unknown): EgressError {
  if (error instanceof EgressError) return error;
  const e = error as { code?: string; name?: string; cause?: unknown };
  const code = e.code ?? '';
  if (e.name === 'AbortError' || e.name === 'TimeoutError') return new EgressError('TIMEOUT');
  if (
    [
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_BODY_TIMEOUT',
      'ETIMEDOUT',
    ].includes(code)
  ) {
    return new EgressError('TIMEOUT');
  }
  if (code === 'UND_ERR_RES_EXCEEDED_MAX_SIZE' || code === 'UND_ERR_HEADERS_OVERFLOW') {
    return new EgressError('RESPONSE_TOO_LARGE');
  }
  if (
    TLS_ERROR_CODES.has(code) ||
    code.startsWith('ERR_TLS_') ||
    code.startsWith('ERR_SSL_') ||
    code.startsWith('CERT_')
  ) {
    return new EgressError('TLS_FAILED');
  }
  if (e.cause !== undefined && e.cause !== error) return mapError(e.cause);
  return new EgressError('CONNECT_FAILED');
}

function isJsonMediaType(contentType: string): boolean {
  const media = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return media === 'application/json' || /^application\/[a-z0-9.+-]+\+json$/.test(media);
}

/** Fetches and size-limits the Agent Card body. Throws EgressError with a bounded code. */
export async function fetchAgentCardBody(
  target: FetchTarget,
  options: FetchCoreOptions,
): Promise<FetchedCard> {
  const url = `${target.canonicalOrigin}${AGENT_CARD_PATH}`;
  if (!url.startsWith(`${options.scheme}://`)) throw new EgressError(options.forbiddenCode);

  // 1. Resolve once and validate every address.
  let addresses: ResolvedAddress[];
  try {
    addresses = await options.resolve(target.host);
  } catch {
    throw new EgressError('CONNECT_FAILED');
  }
  if (addresses.length === 0) throw new EgressError('CONNECT_FAILED');
  for (const a of addresses) {
    if (!options.policy.classify(a.address).allowed) throw new EgressError(options.forbiddenCode);
  }
  const pinned = addresses[0] as ResolvedAddress;

  // 2. Pinned connector: the lookup never re-resolves; the peer is re-checked after connect.
  const pinnedLookup = (
    hostname: string,
    lookupOptions: { all?: boolean } | number,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ): void => {
    if (hostname.toLowerCase() !== target.host) {
      callback(Object.assign(new Error('Unexpected lookup'), { code: 'ENOTFOUND' }), '');
      return;
    }
    if (typeof lookupOptions === 'object' && lookupOptions.all === true)
      callback(null, [{ ...pinned }]);
    else callback(null, pinned.address, pinned.family);
  };
  const baseConnector = buildConnector({
    timeout: options.limits.connectTimeoutMs,
    lookup: pinnedLookup as never,
    autoSelectFamily: false,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    maxCachedSessions: 0,
    ...(options.ca !== undefined ? { ca: options.ca } : {}),
  });
  let peerRejected = false;
  const connector: buildConnector.connector = (connectOptions, callback) => {
    const effective =
      options.connectPortOverride !== undefined
        ? { ...connectOptions, port: String(options.connectPortOverride) }
        : connectOptions;
    baseConnector(effective, (err, socket) => {
      if (err !== null || socket === null) {
        callback(err ?? new Error('connect failed'), null);
        return;
      }
      if (!verifyPeer(socket, pinned, options.policy)) {
        peerRejected = true;
        socket.destroy();
        callback(new EgressError(options.forbiddenCode), null);
        return;
      }
      callback(null, socket);
    });
  };
  const dispatcher = new Agent({
    connect: connector,
    headersTimeout: options.limits.headersTimeoutMs,
    bodyTimeout: options.limits.totalTimeoutMs,
    maxHeaderSize: options.limits.maxHeaderBytes,
    maxResponseSize: options.limits.maxBodyBytes,
    connections: 1,
    pipelining: 0,
  });

  try {
    const response = await request(url, {
      dispatcher,
      method: 'GET',
      headers: { accept: 'application/json', 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(options.limits.totalTimeoutMs),
    });
    const { statusCode } = response;
    if (statusCode >= 300 && statusCode < 400) {
      response.body.destroy();
      throw new EgressError('REDIRECT_NOT_ALLOWED');
    }
    if (statusCode !== 200) {
      response.body.destroy();
      throw new EgressError('HTTP_STATUS_NOT_OK');
    }
    const rawType = response.headers['content-type'];
    const contentType = Array.isArray(rawType) ? (rawType[0] ?? '') : (rawType ?? '');
    if (!isJsonMediaType(contentType)) {
      response.body.destroy();
      throw new EgressError('CONTENT_TYPE_INVALID');
    }
    const declared = Number(response.headers['content-length']);
    if (Number.isFinite(declared) && declared > options.limits.maxBodyBytes) {
      response.body.destroy();
      throw new EgressError('RESPONSE_TOO_LARGE');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += buf.length;
      if (size > options.limits.maxBodyBytes) {
        response.body.destroy();
        throw new EgressError('RESPONSE_TOO_LARGE');
      }
      chunks.push(buf);
    }
    return { body: Buffer.concat(chunks), contentType };
  } catch (error) {
    if (peerRejected) throw new EgressError(options.forbiddenCode);
    throw mapError(error);
  } finally {
    await dispatcher.destroy().catch(() => undefined);
  }
}
