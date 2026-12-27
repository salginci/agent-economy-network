// SPDX-License-Identifier: Apache-2.0
// Origin normalization (T040; FR-021, FR-022, R-04, D-013; data-model.md Agent.canonical_origin,
// Agent.origin_kind).
//   1. Raw structure check, before WHATWG parsing can silently normalize paths, queries or user info.
//   2. WHATWG URL parse, IP-literal rejection, trailing-dot removal.
//   3. Strict UTS #46 (tr46 6.x) re-validation of the raw host; it must equal the parsed hostname.
//   4. Scheme and port rules: production `https://<host>` (443 only); local development
//      `http://localhost[:port]` only when explicitly enabled (FR-022).
// Hostname eligibility (FR-023) is checked separately by eligibility.ts.
import { isIP } from 'node:net';
import { toASCII, type Tr46Options } from 'tr46';
import type { OriginInvalidReason } from './reasons.js';

export type OriginKind = 'PRODUCTION' | 'LOCAL_DEV';

export interface NormalizedOrigin {
  /** Canonical form: `https://<ascii-host>` or `http://localhost[:port]`. */
  readonly canonicalOrigin: string;
  readonly originKind: OriginKind;
  readonly scheme: 'https' | 'http';
  /** Lowercase ASCII (A-label) hostname without a trailing dot. */
  readonly host: string;
  readonly port: string;
}

export type NormalizeResult =
  | { readonly ok: true; readonly origin: NormalizedOrigin }
  | { readonly ok: false; readonly reason: OriginInvalidReason };

export interface NormalizeOptions {
  readonly localDevelopmentEnabled: boolean;
}

/** Strict UTS #46 profile from research R-04 (nontransitional, STD3, DNS length checks). */
export const STRICT_IDNA_OPTIONS: Tr46Options = {
  transitionalProcessing: false,
  useSTD3ASCIIRules: true,
  checkHyphens: true,
  checkBidi: true,
  checkJoiners: true,
  verifyDNSLength: true,
  ignoreInvalidPunycode: false,
};

const MAX_INPUT_LENGTH = 2048;
/** Whitespace, ASCII control characters (0x00–0x1F), DEL and backslash are never valid. */
function hasForbiddenChars(value: string): boolean {
  if (/[\s\\]/u.test(value)) return true;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) > 0x7f) return true;
  return false;
}

const fail = (reason: OriginInvalidReason): NormalizeResult => ({ ok: false, reason });

/** Splits `host[:port]` from a raw authority; IPv6 literals are recognized by their brackets. */
function splitHostPort(authority: string): { host: string; port: string } {
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    return { host: authority.slice(0, end + 1), port: authority.slice(end + 2) };
  }
  const colon = authority.lastIndexOf(':');
  return colon === -1
    ? { host: authority, port: '' }
    : { host: authority.slice(0, colon), port: authority.slice(colon + 1) };
}

export function normalizeOrigin(input: unknown, options: NormalizeOptions): NormalizeResult {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_INPUT_LENGTH) {
    return fail('MALFORMED');
  }
  if (hasForbiddenChars(input)) return fail('MALFORMED');

  // 1. Raw structure.
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(input);
  if (!schemeMatch?.[1]) return fail('MALFORMED');
  const scheme = schemeMatch[1].toLowerCase();
  if (scheme !== 'https' && scheme !== 'http') return fail('SCHEME_NOT_ALLOWED');
  const rest = input.slice(schemeMatch[0].length);
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const tail = authorityEnd === -1 ? '' : rest.slice(authorityEnd);
  if (authority.includes('@')) return fail('USERINFO');
  if (tail.includes('?') || tail.includes('#')) return fail('QUERY_OR_FRAGMENT');
  if (tail !== '' && tail !== '/') return fail('PATH_NOT_ALLOWED');
  if (authority === '') return fail('MALFORMED');
  const raw = splitHostPort(authority);
  if (raw.port !== '' && !/^\d{1,5}$/.test(raw.port)) return fail('MALFORMED');

  // 2. WHATWG parse and IP literals.
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return fail(hasNonAscii(raw.host) ? 'IDNA_INVALID' : 'MALFORMED');
  }
  const parsedHost = url.hostname;
  if (parsedHost.startsWith('[') || isIP(parsedHost) !== 0 || isIP(raw.host) !== 0) {
    return fail('IP_LITERAL');
  }
  const host = parsedHost.replace(/\.$/, '');
  if (host === '') return fail('MALFORMED');

  // 3. Strict UTS #46 on the raw host must reproduce the parser's hostname exactly.
  const strict = toASCII(raw.host.replace(/\.$/, ''), STRICT_IDNA_OPTIONS);
  if (strict === null || strict !== host) return fail('IDNA_INVALID');

  // 4. Scheme and port rules.
  if (scheme === 'http') {
    if (host === 'localhost') {
      if (!options.localDevelopmentEnabled) return fail('LOCALHOST_NOT_ENABLED');
      // WHATWG drops the default port 80, so http://localhost:80 → http://localhost.
      const canonicalOrigin = url.port === '' ? 'http://localhost' : `http://localhost:${url.port}`;
      return {
        ok: true,
        origin: { canonicalOrigin, originKind: 'LOCAL_DEV', scheme, host, port: url.port },
      };
    }
    if (host.endsWith('.localhost')) return fail('HOSTNAME_RESERVED');
    return fail('SCHEME_NOT_ALLOWED');
  }
  // WHATWG drops the default port 443; any remaining port is non-default and rejected.
  if (url.port !== '') return fail('PORT_NOT_ALLOWED');
  return {
    ok: true,
    origin: {
      canonicalOrigin: `https://${host}`,
      originKind: 'PRODUCTION',
      scheme,
      host,
      port: '',
    },
  };
}

/** The standard A2A v1.0.1 Agent Card location for a canonical origin (FR-003). */
export function agentCardUrlFor(canonicalOrigin: string): string {
  return `${canonicalOrigin}/.well-known/agent-card.json`;
}
