// D-056, direction 2: AEN (Node) client -> independent SDK server with library verifier.
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { signRequest, acceptSignature, BUYER, EXT, SCHEME } from './aen.mjs';
const [port, keyFile] = process.argv.slice(2);
const keys = JSON.parse(readFileSync(keyFile));
const base = `http://127.0.0.1:${port}`, url = `${base}/a2a/jsonrpc`; // local configuration, never from the card
let total = 0, failed = 0;
const check = (name, ok, detail = '') => { total += 1; if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`); };

const card = await (await fetch(`${base}/.well-known/agent-card.json`)).json();
const ext = card.capabilities.extensions.filter((e) => e.uri === EXT && e.required);
check('AEN client reads required extension', ext.length === 1);
check('AEN client reads AEN-Signature as a required scheme',
  card.securitySchemes?.aenSignedRequest?.httpAuthSecurityScheme?.scheme === SCHEME && 'aenSignedRequest' in (card.securityRequirements?.[0]?.schemes ?? {}));
check('card interface equals the configured address', card.supportedInterfaces[0].url === url);
const { coveredComponents: covered, agentId } = ext[0].params;
check('card lists authorization as covered', covered.includes('authorization'));

const body = (m, id = 1) => JSON.stringify({ jsonrpc: '2.0', id, method: 'SendMessage', params: { message: { messageId: m, role: 'ROLE_USER', parts: [{ text: 'x' }] } } });
const sig = (b, o = {}) => signRequest({ url, body: b, key: keys[BUYER].priv, keyId: BUYER, target: agentId, authorization: SCHEME, comps: covered, ...o });
const plain = { 'content-type': 'application/json', 'a2a-version': '1.0' };
const post = async (headers, b) => { const r = await fetch(url, { method: 'POST', headers, body: b }); const t = await r.text(); return { r, json: t.startsWith('{') ? JSON.parse(t) : {} }; };
const dispatched = async () => (await (await fetch(`${base}/experiment/dispatched`)).json()).dispatched;

const b = body('ok'), h = sig(b);
const first = await post(h, b);
check('activated and signed: accepted', first.r.status === 200 && first.json.result?.message?.parts?.[0]?.text === 'ok-from-sdk', String(first.r.status));
for (const spelling of ['aen-signature', 'AEN-SIGNATURE', 'aEn-SiGnAtUrE']) {
  const c = body(`case-${spelling}`), res = await post(sig(c, { authorization: spelling }), c);
  check(`validly signed as '${spelling}': accepted`, res.r.status === 200 && res.json.result?.message?.parts?.[0]?.text === 'ok-from-sdk', String(res.r.status));
}
const before = await dispatched();

// fetch() merges repeated header names into one value; node:http sends each array entry as its own field.
const postFields = (headers, content) => new Promise((resolve, fail) => {
  const q = request(url, { method: 'POST', headers }, (res) => { res.resume(); resolve({ r: { status: res.statusCode, headers: { get: (n) => res.headers[n] ?? null } } }); });
  q.on('error', fail); q.end(content);
});
async function reject(name, headers, content, reason, send = post) {
  const { r } = await send(headers, content);
  const got = r.headers.get('x-experiment-reject') ?? '';
  const challenge = r.headers.get('www-authenticate') === SCHEME && r.headers.get('accept-signature') === acceptSignature(covered);
  check(`${name}: 401 ${reason.source}`, r.status === 401 && reason.test(got) && challenge, `${r.status} ${got.slice(0, 70)}`);
}
const t = (m) => { const content = body(m); return [sig(content), content]; };
const BAD = /BAD_SCHEME/, INVALID = /InvalidSignature/;
await reject('replay', h, b, /REPLAY/);
await reject('activated, unsigned, no Authorization', { ...plain, 'a2a-extensions': EXT }, body('u'), BAD);
await reject('unsigned with correct Authorization', { ...plain, 'a2a-extensions': EXT, authorization: SCHEME }, body('v'), INVALID);
for (const [label, value] of [['changed to Bearer', 'Bearer x.y.z'], ['with a parameter appended', 'AEN-Signature abc']]) {
  const [hh, c] = t(label); await reject(`Authorization ${label} after signing`, { ...hh, authorization: value }, c, BAD);
}
{ const [hh, c] = t('case'); await reject('Authorization changed case after signing (coverage)', { ...hh, authorization: 'aen-signature' }, c, INVALID); }
{ const [hh, c] = t('rm'); delete hh.authorization; await reject('Authorization removed after signing', hh, c, BAD); }
{ const c = body('w'); await reject('wrong Authorization value, validly signed', sig(c, { authorization: 'Other-Scheme' }), c, BAD); }
const DUPLICATE = /DUPLICATE_AUTHORIZATION/;
for (const [i, [name, values]] of [['second Authorization field added', [SCHEME, 'Bearer x']], ['Bearer field placed first', ['Bearer x', SCHEME]],
  ['same field twice', [SCHEME, SCHEME]], ['two casings', [SCHEME, 'aen-signature']]].entries()) {
  const [hh, c] = t(`dup${i}`); await reject(`duplicate: ${name}`, { ...hh, authorization: values }, c, DUPLICATE, postFields);
}
{ const c = body('dupc'); await reject('duplicate: signature valid over the combined value', { ...sig(c, { authorization: `${SCHEME}, ${SCHEME}` }), authorization: [SCHEME, SCHEME] }, c, DUPLICATE, postFields); }
{ const c = body('comma'); await reject('one field holding two values', sig(c, { authorization: `${SCHEME}, Bearer x` }), c, BAD); }
{ const c = body('nc'); await reject('header present but not covered', sig(c, { comps: covered.filter((x) => x !== 'authorization') }), c, INVALID); }
{ const c = body('cov'); await reject('signed over another value, then corrected (proves coverage)', { ...sig(c, { authorization: 'Other-Scheme' }), authorization: SCHEME }, c, INVALID); }
{ const [hh] = t('t1'); const other = body('t2'); const digest = sig(other)['content-digest']; await reject('body and digest replaced', { ...hh, 'content-digest': digest }, other, INVALID); }
{ const [hh] = t('t3'); await reject('body replaced, old digest', hh, body('t4'), INVALID); }
{ const [hh, c] = t('t5'); await reject('a2a-version changed', { ...hh, 'a2a-version': '0.3' }, c, INVALID); }
{ const [hh, c] = t('t6'); await reject('a2a-extensions changed', { ...hh, 'a2a-extensions': `${EXT},urn:x` }, c, INVALID); }
{ const [hh, c] = t('t7'); await reject('target Agent ID changed', { ...hh, 'aen-target-agent-id': BUYER }, c, INVALID); }
{ const [hh, c] = t('t8'); const s = hh.signature, i = s.indexOf(':') + 1;
  await reject('signature bytes changed', { ...hh, signature: s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1) }, c, INVALID); }

const now = Math.floor(Date.now() / 1000);
for (const [name, o, reason] of [['expired', { created: now - 600 }, INVALID], ['future-dated', { created: now + 600 }, INVALID],
  ['unknown keyid', { keyId: agentId }, INVALID], ['wrong private key', { key: keys.other.priv }, INVALID],
  ['digest not covered', { comps: covered.filter((x) => x !== 'content-digest') }, INVALID]]) {
  const c = body(name); await reject(name, sig(c, o), c, name === 'unknown keyid' ? new RegExp(agentId) : reason);
}

async function extensionFirst(name, headers, content, wantId = 1) {
  const { r, json } = await post(headers, content);
  check(`${name}: -32008 before authentication`, r.status === 200 && json.error?.code === -32008 && json.id === wantId && !r.headers.has('www-authenticate'), `${r.status} id=${JSON.stringify(json.id)}`);
}
await extensionFirst('not activated, unsigned', plain, body('o1'));
await extensionFirst('not activated, wrong Authorization', { ...plain, authorization: 'Bearer x' }, body('o2'));
{ const c = body('o3'); await extensionFirst('not activated, broken signature', { ...sig(c, { extensions: null }), signature: 'aen=:AAAA:' }, c); }
{ const c = body('o4'); await extensionFirst('unsupported extension version', sig(c, { extensions: EXT.replace('/v1', '/v2') }), c); }
await extensionFirst('non-scalar id is not echoed', plain, body('o5', { a: 1 }), null);
const big = await post(plain, 'x'.repeat(70000));
check('oversized unauthenticated body: 413', big.r.status === 413, String(big.r.status));
const after = await dispatched();
check('no rejected request was dispatched', before === 4 && after === 4, `${before} -> ${after}`);
console.log(`${total - failed}/${total} checks passed`);
if (failed || !total) process.exitCode = 1;
