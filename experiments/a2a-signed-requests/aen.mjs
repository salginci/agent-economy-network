// THROWAWAY A2A interop experiment. Not AEN production code. "AEN side": no dependencies.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
export const EXT = 'https://example.invalid/aen-experiment/signed-requests/v1';
export const BUYER = '01900000-0000-7000-8000-00000000000a', MARKET = '01900000-0000-7000-8000-00000000000b';
const REQUIRED = ['@method','@target-uri','content-digest','content-type','a2a-version','a2a-extensions','aen-target-agent-id'];
const TAG = 'aen-a2a', MAX_AGE = 60, SKEW = 5;
// Server variants, selected by environment (experiment only). Neither set: the original experiment.
//   AEN_SCHEME=1          declare AEN-Signature; require one Authorization field naming it (case-insensitive,
//                         D-057), signature-covered (experimental condition)
//   AEN_EXT_FIRST=1       answer ExtensionSupportRequiredError before authentication
// Both set is the D-056 design.
const MAX_BODY = 65536;
export const SCHEME = 'AEN-Signature';
const withScheme = process.env.AEN_SCHEME === '1', extensionFirst = process.env.AEN_EXT_FIRST === '1';
const covered = () => (withScheme ? [...REQUIRED, 'authorization'] : REQUIRED);
export const card = (port) => ({
  ...(withScheme ? {
    securitySchemes: { aenSignedRequest: { httpAuthSecurityScheme: { scheme: SCHEME,
      description: `AEN custom HTTP scheme; proof is an RFC 9421 signature. See extension ${EXT}` } } },
    securityRequirements: [{ schemes: { aenSignedRequest: { list: [] } } }] } : {}),
  name: 'Exp Market', description: 'experiment', version: '0.0.0',
  supportedInterfaces: [{ url: `http://127.0.0.1:${port}/a2a/jsonrpc`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  capabilities: { streaming: false, pushNotifications: false, extensions: [{ uri: EXT, required: true,
    description: 'EXPERIMENT: every request is signed (RFC 9421). Not an A2A SecurityScheme.',
    params: { agentId: MARKET, coveredComponents: covered(), algorithm: 'ecdsa-p256-sha256', maxAgeSeconds: MAX_AGE, tag: TAG } }] },
  defaultInputModes: ['application/json'], defaultOutputModes: ['application/json'],
  skills: [{ id: 'exp', name: 'exp', description: 'exp', tags: ['exp'] }],
});
export function makeKeys(file) {
  const out = {};
  for (const id of [BUYER, 'other']) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    out[id === 'other' ? 'other' : id] = { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }), pub: publicKey.export({ type: 'spki', format: 'pem' }) };
  }
  writeFileSync(file, JSON.stringify(out));
}
const digest = (body) => `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;
const value = (c, method, url, h) => c === '@method' ? method : c === '@target-uri' ? url : h[c];
const base = (comps, method, url, h, params) =>
  comps.map((c) => `"${c}": ${value(c, method, url, h)}`).join('\n') + `\n"@signature-params": ${params}`;

export function signRequest({ url, body, key, keyId, target = MARKET, extensions = EXT, authorization, created = Math.floor(Date.now() / 1000), comps = REQUIRED, alg = 'ecdsa-p256-sha256', nonce = randomBytes(16).toString('base64url') }) {
  const h = { 'content-type': 'application/json', 'a2a-version': '1.0', 'aen-target-agent-id': target, 'content-digest': digest(body) };
  if (extensions) h['a2a-extensions'] = extensions;
  if (authorization !== undefined) h.authorization = authorization;
  const covered = comps.filter((c) => c.startsWith('@') || h[c] !== undefined);
  const params = `(${covered.map((c) => `"${c}"`).join(' ')});created=${created};keyid="${keyId}";alg="${alg}";expires=${created + MAX_AGE};nonce="${nonce}";tag="${TAG}"`;
  const sig = sign('sha256', Buffer.from(base(covered, 'POST', url, h, params)), { key: createPrivateKey(key), dsaEncoding: 'ieee-p1363' });
  return { ...h, 'signature-input': `aen=${params}`, signature: `aen=:${sig.toString('base64')}:` };
}

export function makeVerifier(keys, publicUrl) {
  const seen = new Set();
  return (method, headers, raw) => {
    const si = /^([a-z0-9_-]+)=(\(([^)]*)\)(.*))$/.exec(headers['signature-input'] ?? '');
    const sg = /^([a-z0-9_-]+)=:([A-Za-z0-9+/=]+):$/.exec(headers['signature'] ?? '');
    if (!si || !sg || si[1] !== sg[1]) return 'NO_SIGNATURE';
    const comps = [...si[3].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const p = Object.fromEntries(si[4].split(';').filter(Boolean).map((kv) => { const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1).replace(/^"|"$/g, '')]; }));
    for (const c of covered()) if (c !== 'a2a-extensions' && !comps.includes(c)) return 'MISSING_COMPONENT';
    if (headers['a2a-extensions'] !== undefined && !comps.includes('a2a-extensions')) return 'MISSING_COMPONENT';
    if (p.tag !== TAG) return 'BAD_TAG';
    if (p.alg !== undefined && p.alg !== 'ecdsa-p256-sha256') return 'ALG_NOT_ALLOWED';
    const now = Date.now() / 1000, created = Number(p.created), expires = Number(p.expires);
    if (!(created <= now + SKEW && now < expires && expires - created <= MAX_AGE)) return 'EXPIRED_OR_FUTURE';
    const pub = keys[p.keyid]?.pub;
    if (!pub) return 'UNKNOWN_KEY';
    if (headers['aen-target-agent-id'] !== MARKET) return 'WRONG_TARGET';
    if (headers['content-digest'] !== digest(raw)) return 'DIGEST_MISMATCH';
    const data = Buffer.from(base(comps, method, publicUrl, headers, si[2]));
    if (!verify('sha256', data, { key: createPublicKey(pub), dsaEncoding: 'ieee-p1363' }, Buffer.from(sg[2], 'base64'))) return 'BAD_SIGNATURE';
    if (!p.nonce || seen.has(p.keyid + p.nonce)) return 'REPLAY';
    seen.add(p.keyid + p.nonce);
    return null;
  };
}

export const acceptSignature = (comps) => `aen=(${comps.map((c) => `"${c}"`).join(' ')});created;expires;nonce;keyid;tag="${TAG}"`;

export function serve(port, keys) {
  let check, dispatched = 0;
  const server = createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
    req.on('end', () => {
      const send = (status, obj, extra = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...extra }); res.end(JSON.stringify(obj)); };
      if (req.url === '/.well-known/agent-card.json') return send(200, card(server.address().port));
      if (req.url === '/experiment/dispatched') return send(200, { dispatched });
      if (size > MAX_BODY) return send(413, { error: 'too large' });
      const raw = Buffer.concat(chunks);
      const activated = (req.headers['a2a-extensions'] ?? '').split(',').map((s) => s.trim()).includes(EXT);
      const unsupported = (id) => send(200, { jsonrpc: '2.0', id, error: { code: -32008, message: `Required extensions not requested: ${EXT}` } });
      if (extensionFirst && !activated) {
        let id = null;
        try { id = JSON.parse(raw).id ?? null; } catch {}
        if (typeof id !== 'string' && typeof id !== 'number') id = null;
        console.error('REJECT EXTENSION_NOT_ACTIVATED');
        return unsupported(id);
      }
      // Count the fields received: req.headers would silently keep only the first Authorization (D-057).
      const auth = req.headersDistinct.authorization ?? [];
      const scheme = auth.length > 1 ? 'DUPLICATE_AUTHORIZATION' : auth[0]?.toLowerCase() !== SCHEME.toLowerCase() ? 'BAD_SCHEME' : null;
      const fail = (withScheme ? scheme : null) ?? check(req.method, req.headers, raw);
      if (fail) { console.error('REJECT', fail); return send(401, { error: 'unauthorized' }, {
        'www-authenticate': SCHEME, 'x-experiment-reject': fail, // test diagnostic only, never in a real profile
        'accept-signature': acceptSignature(covered()) }); }
      const rpc = JSON.parse(raw);
      if (!activated) return unsupported(rpc.id);
      console.error('ACCEPT', rpc.method);
      dispatched += 1;
      send(200, { jsonrpc: '2.0', id: rpc.id, result: { message: { messageId: 'r1', role: 'ROLE_AGENT', parts: [{ text: 'ok-from-aen' }] } } }, { 'a2a-extensions': EXT });
    });
  });
  return server.listen(port, '127.0.0.1', () => {
    check = makeVerifier(keys, `http://127.0.0.1:${server.address().port}/a2a/jsonrpc`);
    console.log(`LISTENING ${server.address().port}`);
  });
}
const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'keys') makeKeys(a);
if (cmd === 'serve') serve(Number(a), JSON.parse(readFileSync(b)));
