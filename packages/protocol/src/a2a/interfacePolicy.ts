// SPDX-License-Identifier: Apache-2.0
// supportedInterfaces authority policy (T060; FR-024, C-011, C-015, D-015). An AEN trust policy, not
// an A2A requirement. Every interface URL must:
//   - use `https` (production) or `http` on the exact localhost authority (local development);
//     `ws`, `wss`, `grpc://` and every other scheme are rejected;
//   - use the verified hostname (after the same strict IDNA processing as origins) and the same
//     effective port as the canonical origin;
//   - carry no user information and no fragment. Paths and queries are allowed.
// The binding (JSONRPC, GRPC, HTTP+JSON) comes from `protocolBinding`; a gRPC interface is an HTTPS
// URL with `protocolBinding: GRPC`. Interface URLs are never fetched.
import { toASCII } from 'tr46';
import type { CardInterface } from './validateCard.js';
import type { NormalizedOrigin } from '../origin/normalize.js';
import { STRICT_IDNA_OPTIONS } from '../origin/normalize.js';

export type InterfacePolicyResult =
  { readonly ok: true } | { readonly ok: false; readonly code: 'CARD_INTERFACE_NOT_ALLOWED' };

const DEFAULT_PORTS: Readonly<Record<string, string>> = { 'https:': '443', 'http:': '80' };

function rawHostOf(url: string): string | null {
  const match = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(url);
  const authority = match?.[1];
  if (authority === undefined || authority.includes('@')) return null;
  if (authority.startsWith('[')) return null; // IP literals never match a hostname origin
  const colon = authority.lastIndexOf(':');
  return (colon === -1 ? authority : authority.slice(0, colon)).replace(/\.$/, '');
}

export function checkInterfaceUrl(rawUrl: string, origin: NormalizedOrigin): boolean {
  if (/[\s\\]/u.test(rawUrl) || rawUrl.includes('#')) return false;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const allowedScheme = origin.originKind === 'LOCAL_DEV' ? 'http:' : 'https:';
  if (url.protocol !== allowedScheme) return false;
  if (url.username !== '' || url.password !== '' || url.hash !== '') return false;
  const rawHost = rawHostOf(rawUrl);
  if (rawHost === null) return false;
  const strictHost = toASCII(rawHost, STRICT_IDNA_OPTIONS);
  if (
    strictHost === null ||
    strictHost !== url.hostname.replace(/\.$/, '') ||
    strictHost !== origin.host
  )
    return false;
  const effectivePort = url.port === '' ? DEFAULT_PORTS[url.protocol] : url.port;
  const originPort = origin.port === '' ? DEFAULT_PORTS[allowedScheme] : origin.port;
  return effectivePort === originPort;
}

export function checkSupportedInterfaces(
  interfaces: readonly CardInterface[],
  origin: NormalizedOrigin,
): InterfacePolicyResult {
  return interfaces.every((i) => checkInterfaceUrl(i.url, origin))
    ? { ok: true }
    : { ok: false, code: 'CARD_INTERFACE_NOT_ALLOWED' };
}
