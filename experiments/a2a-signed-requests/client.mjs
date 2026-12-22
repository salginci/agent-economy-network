// AEN-side client against the independent SDK server: positive and negative cases.
import { readFileSync } from 'node:fs';
import { signRequest, BUYER, EXT, MARKET } from './aen.mjs';
const [port, keyFile] = process.argv.slice(2);
const keys = JSON.parse(readFileSync(keyFile)), url = `http://127.0.0.1:${port}/a2a/jsonrpc`;
const body = (id) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { messageId: id, role: 'ROLE_USER', parts: [{ data: { n: 1 } }] } } });
const sig = (b, o = {}) => signRequest({ url, body: b, key: keys[BUYER].priv, keyId: BUYER, ...o });
let failed = 0;
async function call(name, expect, headers, b) {
  const r = await fetch(url, { method: 'POST', headers, body: b });
  const t = await r.text();
  let got = String(r.status);
  if (r.status === 200) { const j = JSON.parse(t); got = j.error ? `rpc ${j.error.code}` : 'ok'; }
  if (got !== expect) failed += 1;
  console.log(`${got === expect ? 'PASS' : 'FAIL'}  ${name}: ${got}${got === 'ok' ? ` (A2A-Extensions echo: ${r.headers.get('a2a-extensions') ? 'yes' : 'no'})` : ''}`);
}
const b = body('m1'), h = sig(b);
await call('signed, extension activated', 'ok', h, b);
await call('exact replay', '401', h, b);
await call('unsigned', '401', { 'content-type': 'application/json', 'a2a-version': '1.0' }, b);
await call('bearer token only', '401', { 'content-type': 'application/json', 'a2a-version': '1.0', authorization: 'Bearer x.y.z' }, b);
await call('altered body', '401', sig(b), body('m2'));
await call('altered body with bad digest', '401', { ...sig(b), 'content-digest': 'sha-256=:AAAA:' }, body('m2'));
await call('altered a2a-extensions header', '401', { ...sig(b), 'a2a-extensions': `${EXT},urn:x` }, b);
await call('wrong target agent', '401', sig(b, { target: BUYER }), b);
await call('expired', '401', sig(b, { created: Math.floor(Date.now() / 1000) - 600 }), b);
await call('future-dated', '401', sig(b, { created: Math.floor(Date.now() / 1000) + 600 }), b);
await call('wrong private key', '401', sig(b, { key: keys.other.priv }), b);
await call('unknown keyid', '401', sig(b, { keyId: MARKET }), b);
await call('algorithm substitution', '401', sig(b, { alg: 'hmac-sha256' }), b);
await call('digest not covered', '401', sig(b, { comps: ['@method', '@target-uri', 'content-type', 'a2a-version', 'a2a-extensions', 'aen-target-agent-id'] }), b);
await call('signed, extension NOT activated', 'rpc -32008', sig(b, { extensions: null }), b);
if (failed) process.exitCode = 1;
