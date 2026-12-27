// SPDX-License-Identifier: Apache-2.0
// The `aen-a2a-v1` RFC 9421 profile (D-055 specification §5 and §9; D-064). Pure functions: no I/O,
// no key lookup, no replay state. The parser accepts only the strict serialization of this one profile.
import { createHash, randomBytes, type KeyObject } from 'node:crypto';
import { SIGNATURE_ALGORITHM, signP256, verifyP256, type PublicJwk } from '@aen/protocol/agentKeys';
import type { AgentSigner } from './keyStore.js';

export const SIGNATURE_SCHEME = 'AEN-Signature';
export const SIGNATURE_LABEL = 'aen';
export const SIGNATURE_TAG = 'aen-a2a-v1';
export const SIGNED_REQUEST_EXTENSION_URI = 'urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82';
export const AGENT_ID_HEADER = 'aen-agent-id';
export const TARGET_AGENT_ID_HEADER = 'aen-target-agent-id';
export const WORKLOAD_IDENTITY_HEADER = 'aen-google-identity';
export const LIFETIME_SECONDS = 60;
export const SKEW_SECONDS = 5;

const BASE_COMPONENTS = [
  '@method',
  '@target-uri',
  'authorization',
  'content-type',
  'content-digest',
  'a2a-version',
  'a2a-extensions',
  AGENT_ID_HEADER,
  TARGET_AGENT_ID_HEADER,
] as const;

/** Header fields that must appear exactly once if they appear at all (§5.5). */
const SINGLE_HEADERS = [
  'authorization',
  'content-type',
  'content-digest',
  'content-encoding',
  'a2a-version',
  'a2a-extensions',
  AGENT_ID_HEADER,
  TARGET_AGENT_ID_HEADER,
  WORKLOAD_IDENTITY_HEADER,
  'signature-input',
  'signature',
  'host',
];

export const contentDigest = (body: Buffer | string): string =>
  `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;

export function acceptSignatureHeader(): string {
  const list = BASE_COMPONENTS.map((c) => `"${c}"`).join(' ');
  return `${SIGNATURE_LABEL}=(${list});created;expires;nonce;keyid;alg="${SIGNATURE_ALGORITHM}";tag="${SIGNATURE_TAG}"`;
}

function signatureBase(
  components: readonly string[],
  method: string,
  targetUri: string,
  headers: Readonly<Record<string, string>>,
  signatureParams: string,
): string {
  const lines = components.map((c) => {
    const value = c === '@method' ? method : c === '@target-uri' ? targetUri : headers[c];
    return `"${c}": ${value ?? ''}`;
  });
  lines.push(`"@signature-params": ${signatureParams}`);
  return lines.join('\n');
}

export interface SignInput {
  readonly method: 'POST';
  readonly url: string;
  readonly body: string;
  readonly a2aExtensions: string;
  /** Only tests send anything but 1.0. */
  readonly a2aVersion?: string;
  readonly agentId: string;
  readonly targetAgentId: string;
  readonly keyId: string;
  readonly privateKey: KeyObject;
  /** Unix seconds. */
  readonly now: number;
}

/** All headers of one signed request. Each call uses a new nonce and new times (§12). */
type Unsigned = Omit<SignInput, 'privateKey'>;

/** The headers and the signature base they describe. */
function prepare(input: Unsigned) {
  const headers: Record<string, string> = {
    authorization: SIGNATURE_SCHEME,
    'content-type': 'application/json',
    'content-digest': contentDigest(input.body),
    'a2a-version': input.a2aVersion ?? '1.0',
    'a2a-extensions': [SIGNED_REQUEST_EXTENSION_URI, input.a2aExtensions].filter(Boolean).join(','),
    [AGENT_ID_HEADER]: input.agentId,
    [TARGET_AGENT_ID_HEADER]: input.targetAgentId,
  };
  const list = BASE_COMPONENTS.map((c) => `"${c}"`).join(' ');
  const params =
    `(${list});created=${input.now};expires=${input.now + LIFETIME_SECONDS}` +
    `;nonce="${randomBytes(16).toString('base64url')}";keyid="${input.keyId}"` +
    `;alg="${SIGNATURE_ALGORITHM}";tag="${SIGNATURE_TAG}"`;
  const base = signatureBase(BASE_COMPONENTS, input.method, input.url, headers, params);
  const signed = (signature: Uint8Array): Record<string, string> => ({
    ...headers,
    'signature-input': `${SIGNATURE_LABEL}=${params}`,
    signature: `${SIGNATURE_LABEL}=:${Buffer.from(signature).toString('base64')}:`,
  });
  return { base, signed };
}

export function signRequest(input: SignInput): Record<string, string> {
  const { base, signed } = prepare(input);
  return signed(signP256(input.privateKey, base));
}

/** The same request signed by a `KeyStore`'s signer, which may be remote. */
export async function signRequestWith(
  input: Unsigned & { readonly signer: AgentSigner },
): Promise<Record<string, string>> {
  const { base, signed } = prepare(input);
  const signature = await input.signer.sign(base);
  if (signature.length !== 64) throw new Error('The signer must return 64 bytes (r||s, not DER)');
  return signed(signature);
}

/** Header values from the unmerged list, trimmed; null when a single-valued field is repeated. */
export function collectHeaders(rawHeaders: readonly string[]): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = (rawHeaders[i] as string).toLowerCase();
    if (!SINGLE_HEADERS.includes(name)) continue;
    if (name in out) return null;
    out[name] = (rawHeaders[i + 1] as string).replace(/^[ \t]+|[ \t]+$/g, '');
  }
  return out;
}

export interface ParsedSignature {
  readonly components: readonly string[];
  readonly created: number;
  readonly expires: number;
  readonly nonce: string;
  readonly keyId: string;
  readonly algorithm: string;
  readonly signature: Buffer;
  /** The `@signature-params` value, in the received order. */
  readonly signatureParams: string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PARAMETER_SYNTAX: Readonly<Record<string, RegExp>> = {
  created: /^(0|[1-9][0-9]{0,14})$/,
  expires: /^(0|[1-9][0-9]{0,14})$/,
  nonce: /^"[A-Za-z0-9_-]{22,64}"$/,
  keyid: new RegExp(`^"${UUID}"$`),
  alg: /^"[a-z0-9-]{1,64}"$/,
  tag: new RegExp(`^"${SIGNATURE_TAG}"$`),
};
const SIGNATURE_INPUT =
  /^aen=(\(("[@a-z0-9-]+"(?: "[@a-z0-9-]+")*)\)((?:;[a-z]+=(?:[0-9]+|"[A-Za-z0-9_-]+"))+))$/;
const SIGNATURE = /^aen=:([A-Za-z0-9+/]{86}==):$/;

/** Steps 5 of §9.1: scheme, the single `aen` signature, the component set, parameters and syntax. */
export function parseSignature(headers: Readonly<Record<string, string>>): ParsedSignature | null {
  if (headers['authorization']?.toLowerCase() !== SIGNATURE_SCHEME.toLowerCase()) return null;
  if (headers['content-type'] !== 'application/json') return null;
  if (headers['content-encoding'] !== undefined) return null;
  const input = SIGNATURE_INPUT.exec(headers['signature-input'] ?? '');
  const signature = SIGNATURE.exec(headers['signature'] ?? '');
  if (input === null || signature === null) return null;

  const components = (input[2] as string).split(' ').map((c) => c.slice(1, -1));
  const required: string[] = [...BASE_COMPONENTS];
  if (headers[WORKLOAD_IDENTITY_HEADER] !== undefined) required.push(WORKLOAD_IDENTITY_HEADER);
  if (
    components.length !== required.length ||
    new Set(components).size !== components.length ||
    !required.every((c) => components.includes(c)) ||
    !components.every((c) => c.startsWith('@') || headers[c] !== undefined)
  )
    return null;

  const params = new Map<string, string>();
  for (const part of (input[3] as string).slice(1).split(';')) {
    const at = part.indexOf('=');
    const name = part.slice(0, at);
    const value = part.slice(at + 1);
    if (params.has(name) || PARAMETER_SYNTAX[name]?.test(value) !== true) return null;
    params.set(name, value);
  }
  if (params.size !== Object.keys(PARAMETER_SYNTAX).length) return null;
  const text = (name: string): string => (params.get(name) as string).replace(/^"|"$/g, '');
  return {
    components,
    created: Number(text('created')),
    expires: Number(text('expires')),
    nonce: text('nonce'),
    keyId: text('keyid'),
    algorithm: text('alg'),
    signature: Buffer.from(signature[1] as string, 'base64'),
    signatureParams: input[1] as string,
  };
}

/** §9.3. */
export function isWithinTime(parsed: ParsedSignature, nowSeconds: number): boolean {
  const lifetime = parsed.expires - parsed.created;
  return (
    lifetime > 0 &&
    lifetime <= LIFETIME_SECONDS &&
    parsed.created <= nowSeconds + SKEW_SECONDS &&
    nowSeconds < parsed.expires + SKEW_SECONDS
  );
}

export function verifySignature(
  parsed: ParsedSignature,
  method: string,
  targetUri: string,
  headers: Readonly<Record<string, string>>,
  publicKey: PublicJwk,
): boolean {
  const base = signatureBase(parsed.components, method, targetUri, headers, parsed.signatureParams);
  return verifyP256(publicKey, base, parsed.signature);
}
