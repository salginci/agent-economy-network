// THROWAWAY SPIKE (D-058). Not AEN production code, not a contract. Nothing in services/ imports it.
// Two layers on one request: AEN-Signature (RFC 9421) and a Google Agent Identity OIDC ID token.
// Never log tokens or key material from here.
import { createHash, randomBytes, sign as ecSign, verify as ecVerify } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { Compute, IdTokenClient } from 'google-auth-library';
import { httpbis } from 'http-message-signatures';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';

// Placeholders, not decisions: header names, label, tag, lifetimes, component list.
export const SCHEME = 'AEN-Signature';
export const TOKEN_HEADER = 'aen-google-identity';
export const EXT = 'https://example.invalid/aen-spike/signed-requests/v1';
export const COVERED = ['@method', '@target-uri', 'content-digest', 'content-type', 'a2a-version',
  'a2a-extensions', 'aen-target-agent-id', 'authorization', TOKEN_HEADER];
const TAG = 'aen-a2a', MAX_AGE = 60, SKEW = 5, MAX_BODY = 65536;

const digest = (body) => `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;

/**
 * Unbound ID token from the metadata server, through the supported library. `Compute` is used directly so
 * that no key file or developer ADC file can be picked up instead. Cached and refreshed by IdTokenClient.
 */
export function createTokenSource(audience) {
  const client = new IdTokenClient({ targetAudience: audience, idTokenProvider: new Compute() });
  return async () => (await client.getRequestHeaders()).get('authorization').replace(/^Bearer /, '');
}

export async function signRequest({ url, body, agentId, targetAgentId, privateKey, token, now = Date.now(), nonce = randomBytes(16).toString('base64url') }) {
  const headers = {
    'content-type': 'application/json', 'a2a-version': '1.0', 'a2a-extensions': EXT,
    'aen-target-agent-id': targetAgentId, authorization: SCHEME, [TOKEN_HEADER]: token,
    'content-digest': digest(body),
  };
  const signed = await httpbis.signMessage({
    key: { id: agentId, alg: 'ecdsa-p256-sha256', sign: async (data) => ecSign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' }) },
    name: 'aen', fields: COVERED, params: ['created', 'expires', 'nonce', 'keyid', 'alg', 'tag'],
    paramValues: { created: new Date(now), expires: new Date(now + MAX_AGE * 1000), nonce, tag: TAG },
  }, { method: 'POST', url, headers });
  return Object.fromEntries(Object.entries(signed.headers).map(([k, v]) => [k.toLowerCase(), v]));
}

/** Strict verifier for exactly this profile. Returns { params } or { reason }. */
function verifySignature({ method, url, headers, body }, keys, now) {
  const input = /^aen=(\(("[^"]+"(?: "[^"]+")*)\)((?:;[a-z]+=(?:\d+|"[^"\\]*"))+))$/.exec(headers['signature-input'] ?? '');
  const signature = /^aen=:([A-Za-z0-9+/]+={0,2}):$/.exec(headers.signature ?? '');
  if (!input || !signature) return { reason: 'NO_SIGNATURE' };
  const components = [...input[2].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  if (new Set(components).size !== components.length || COVERED.some((c) => !components.includes(c))) return { reason: 'MISSING_COMPONENT' };
  const pairs = [...input[3].matchAll(/;([a-z]+)=(?:(\d+)|"([^"\\]*)")/g)].map((m) => [m[1], m[2] === undefined ? m[3] : Number(m[2])]);
  const p = Object.fromEntries(pairs);
  if (Object.keys(p).length !== pairs.length) return { reason: 'BAD_PARAMETERS' };
  if (p.tag !== TAG || (p.alg !== undefined && p.alg !== 'ecdsa-p256-sha256')) return { reason: 'BAD_PARAMETERS' };
  if (typeof p.nonce !== 'string' || p.nonce.length < 16 || p.nonce.length > 128) return { reason: 'BAD_PARAMETERS' };
  const seconds = now / 1000;
  if (!(Number.isInteger(p.created) && Number.isInteger(p.expires) && p.created <= seconds + SKEW && seconds < p.expires && p.expires > p.created && p.expires - p.created <= MAX_AGE)) return { reason: 'SIGNATURE_EXPIRED_OR_FUTURE' };
  const publicKey = keys.get(p.keyid);
  if (!publicKey) return { reason: 'UNKNOWN_KEY' };
  if (headers['content-digest'] !== digest(body)) return { reason: 'DIGEST_MISMATCH' };
  const lines = components.map((c) => {
    const v = c === '@method' ? method : c === '@target-uri' ? url : headers[c];
    return v === undefined ? undefined : `"${c}": ${v}`;
  });
  if (lines.includes(undefined)) return { reason: 'MISSING_COMPONENT' };
  const base = Buffer.from([...lines, `"@signature-params": ${input[1]}`].join('\n'));
  if (!ecVerify('sha256', base, { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature[1], 'base64'))) return { reason: 'BAD_SIGNATURE' };
  return { params: p };
}

/**
 * profile: { issuer, trustDomain, audience, subjects: Map<spiffeId, agentId> }, all from configuration.
 * Keys are only ever fetched from `${profile.issuer}/openid/jwks`, never from an address in a token.
 */
export function createReceiver({ agentId, publicUrl, keys, profile, fetchJwks, clock = Date.now }) {
  const jwks = createRemoteJWKSet(new URL(`${profile.issuer}/openid/jwks`), fetchJwks ? { [customFetch]: fetchJwks } : {});
  const spiffe = /^spiffe:\/\/([a-z0-9._-]+)\/resources\/container\/projects\/\d+\/locations\/[a-z0-9-]+\/clusters\/[a-z0-9-]+\/ns\/[a-z0-9-]+\/sa\/[a-z0-9.-]+$/;
  const seen = new Map(); // in memory only: lost on restart, not shared between instances

  return async function verify({ method, headers, distinct, body }) {
    for (const h of ['authorization', TOKEN_HEADER, 'signature', 'signature-input', 'content-digest', 'content-type', 'a2a-version', 'a2a-extensions', 'aen-target-agent-id'])
      if ((distinct?.[h]?.length ?? 1) > 1) return { ok: false, reason: 'DUPLICATE_HEADER' };
    if (headers.authorization?.toLowerCase() !== SCHEME.toLowerCase()) return { ok: false, reason: 'BAD_SCHEME' };
    if (!headers[TOKEN_HEADER]) return { ok: false, reason: 'NO_IDENTITY_TOKEN' };

    // Layer 1: AEN-Signature. Local, so an unsigned request never causes a key fetch.
    const sig = verifySignature({ method, url: publicUrl, headers, body }, keys, clock());
    if (sig.reason) return { ok: false, reason: sig.reason };
    if (headers['aen-target-agent-id'] !== agentId) return { ok: false, reason: 'WRONG_TARGET' };

    // Layer 2: Google identity. Nothing in the payload is trusted before the signature check passes.
    let payload;
    try {
      ({ payload } = await jwtVerify(headers[TOKEN_HEADER], jwks, {
        algorithms: ['RS256', 'ES256'], issuer: profile.issuer, audience: profile.audience,
        requiredClaims: ['sub', 'iat', 'exp', 'aud', 'iss'], maxTokenAge: '1h', clockTolerance: 60,
        currentDate: new Date(clock()),
      }));
    } catch (e) {
      const reason = e.code === 'ERR_JWT_EXPIRED' ? 'TOKEN_EXPIRED'
        : e.claim === 'iss' ? 'TOKEN_ISSUER' : e.claim === 'aud' ? 'TOKEN_AUDIENCE' : 'TOKEN_INVALID';
      return { ok: false, reason };
    }
    // A certificate-bound token cannot be checked without mTLS, so it is refused rather than downgraded.
    if (payload.cnf !== undefined) return { ok: false, reason: 'TOKEN_BOUND_UNVERIFIABLE' };
    if (spiffe.exec(payload.sub)?.[1] !== profile.trustDomain) return { ok: false, reason: 'SUBJECT_FORMAT_OR_TRUST_DOMAIN' };
    const mapped = profile.subjects.get(payload.sub);
    if (!mapped) return { ok: false, reason: 'SUBJECT_UNMAPPED' };
    if (mapped !== sig.params.keyid) return { ok: false, reason: 'IDENTITY_MISMATCH' };

    // Replay: check and record with no await in between, so concurrent copies cannot both pass.
    const nowSeconds = clock() / 1000;
    for (const [k, expires] of seen) if (expires <= nowSeconds) seen.delete(k);
    const key = `${sig.params.keyid} ${sig.params.nonce}`;
    if (seen.has(key)) return { ok: false, reason: 'REPLAY' };
    seen.set(key, sig.params.expires);
    return { ok: true, agentId: mapped, subject: payload.sub, issuer: payload.iss };
  };
}

/** Minimal A2A-shaped Market endpoint: nothing is dispatched unless both layers pass. */
export function serveMarket(verifierFor, log = () => {}) {
  let verify, dispatched = 0;
  const server = createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
    req.on('end', async () => {
      const send = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
      if (size > MAX_BODY) return send(413, { error: 'too_large' });
      const body = Buffer.concat(chunks);
      const result = await verify({ method: req.method, headers: req.headers, distinct: req.headersDistinct, body }).catch(() => ({ ok: false, reason: 'VERIFIER_ERROR' }));
      log(result);
      if (!result.ok) return send(401, { error: 'unauthorized' }, { 'www-authenticate': SCHEME });
      dispatched += 1;
      send(200, { jsonrpc: '2.0', id: JSON.parse(body).id, result: { message: { messageId: 'r1', role: 'ROLE_AGENT', parts: [{ text: 'ok' }] } } });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}/a2a/jsonrpc`;
    verify = verifierFor(url);
    resolve({ url, dispatched: () => dispatched, close: () => new Promise((r) => server.close(r)) });
  }));
}

/** Raw POST (fetch would merge duplicate headers). */
export const post = (url, headers, body) => new Promise((resolve, reject) => {
  const req = httpRequest(url, { method: 'POST', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', reject);
  req.end(body);
});

export const sendMessageBody = () => JSON.stringify({ jsonrpc: '2.0', id: randomBytes(8).toString('hex'), method: 'SendMessage', params: { message: { messageId: randomBytes(8).toString('hex'), role: 'ROLE_USER', parts: [{ text: 'quote' }] } } });
