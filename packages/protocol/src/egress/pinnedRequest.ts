// SPDX-License-Identifier: Apache-2.0
// Additive JSON request through the reviewed SSRF-safe connector (Feature 002 T010; D-014, D-025,
// D-038). The agents use it for A2A JSON-RPC, Registry reads, token requests and the JWKS fetch.
// It applies the same controls as the Agent Card fetch (fetchAgentCard.ts):
// - the URL scheme must equal the configured scheme;
// - the host is resolved ONCE and EVERY address must pass the policy, and an IP literal is checked
//   directly;
// - the connection is pinned to the validated address, so the client never re-resolves;
// - the connected peer is re-checked;
// - there is no global dispatcher, no proxy environment, no redirects (any 3xx fails), and TLS
//   hostname verification;
// - time and size limits are bounded.
// Differences from the card fetch:
// - any method and path are allowed, with an optional body;
// - non-redirect statuses are returned to the caller;
// - a JSON content type is required only for 2xx responses.
// This module accepts a policy object. Production callers construct only the strict production
// policy (HTTPS) or the loopback-only policy (local HTTP), as the agents' egress factory does.
import { isIP } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { Agent, buildConnector, request } from 'undici';
import type { AddressPolicy } from './addressPolicy.js';
import { EgressError, type EgressResultCode } from './errors.js';
import {
  mapError,
  verifyPeer,
  type AddressResolver,
  type FetchLimits,
  type ResolvedAddress,
} from './fetchAgentCard.js';

export interface PinnedRequestOptions {
  readonly scheme: 'https' | 'http';
  readonly resolve: AddressResolver;
  readonly policy: AddressPolicy;
  readonly forbiddenCode: Extract<
    EgressResultCode,
    'DESTINATION_FORBIDDEN' | 'LOCALHOST_NOT_LOOPBACK'
  >;
  readonly limits: FetchLimits;
  /** Extra trusted CA certificates (tests only; production uses the system trust store). */
  readonly ca?: string | Buffer;
  /** Test seam only: TCP port to connect to instead of the URL's port. */
  readonly connectPortOverride?: number;
  readonly userAgent?: string;
}

export interface PinnedRequestInput {
  readonly url: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly headers?: Readonly<Record<string, string>>;
  /** Request body (already serialized JSON). Sent with `content-type: application/json`. */
  readonly body?: string;
}

export interface PinnedResponse {
  readonly statusCode: number;
  /** Lower-case header names; repeated headers are joined with ", ". */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

export const PINNED_USER_AGENT = 'AEN-Agent/0.0.0';

function isJsonMediaType(contentType: string): boolean {
  const media = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return media === 'application/json' || /^application\/[a-z0-9.+-]+\+json$/.test(media);
}

function flattenHeaders(
  raw: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
  }
  return out;
}

/** Sends one bounded request to a validated, pinned address. Throws EgressError with a bounded code. */
export async function pinnedRequest(
  input: PinnedRequestInput,
  options: PinnedRequestOptions,
): Promise<PinnedResponse> {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new EgressError(options.forbiddenCode);
  }
  if (url.protocol !== `${options.scheme}:` || url.username !== '' || url.password !== '') {
    throw new EgressError(options.forbiddenCode);
  }
  const host = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');

  // 1. Resolve once (or take the literal) and validate every address.
  let addresses: ResolvedAddress[];
  const literal = isIP(host);
  if (literal !== 0) {
    addresses = [{ address: host, family: literal === 6 ? 6 : 4 }];
  } else {
    try {
      addresses = await options.resolve(host);
    } catch {
      throw new EgressError('CONNECT_FAILED');
    }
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
    if (hostname.toLowerCase() !== host) {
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

  const headers: Record<string, string> = {
    accept: 'application/json',
    'user-agent': options.userAgent ?? PINNED_USER_AGENT,
    ...input.headers,
  };
  if (input.body !== undefined) headers['content-type'] = 'application/json';

  try {
    const response = await request(url, {
      dispatcher,
      method: input.method,
      headers,
      ...(input.body !== undefined ? { body: input.body } : {}),
      signal: AbortSignal.timeout(options.limits.totalTimeoutMs),
    });
    const { statusCode } = response;
    if (statusCode >= 300 && statusCode < 400) {
      response.body.destroy();
      throw new EgressError('REDIRECT_NOT_ALLOWED');
    }
    const responseHeaders = flattenHeaders(response.headers);
    const contentType = responseHeaders['content-type'] ?? '';
    if (statusCode >= 200 && statusCode < 300 && !isJsonMediaType(contentType)) {
      response.body.destroy();
      throw new EgressError('CONTENT_TYPE_INVALID');
    }
    const declared = Number(responseHeaders['content-length']);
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
    return { statusCode, headers: responseHeaders, body: Buffer.concat(chunks) };
  } catch (error) {
    if (peerRejected) throw new EgressError(options.forbiddenCode);
    throw mapError(error);
  } finally {
    await dispatcher.destroy().catch(() => undefined);
  }
}
