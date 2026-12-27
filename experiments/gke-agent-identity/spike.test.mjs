// Offline tests. The issuer, its keys and the metadata server are FAKES on loopback; the SPIFFE values are
// invented. They prove our code and the library's request behaviour, not anything Google does.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createReceiver, createTokenSource, post, sendMessageBody, serveMarket, signRequest, SCHEME, TOKEN_HEADER } from './aen-gke.mjs';

const TD = 'agents.global.org-000000000000.system.id.goog';
const ISS = `https://sts.googleapis.com/v1/organizations/000000000000/locations/global/workloadIdentityPools/${TD}`;
const SUB = `spiffe://${TD}/resources/container/projects/111111111111/locations/europe-west1/clusters/c1/ns/aen/sa/personal`;
const AUD = 'https://market.example';
const BUYER = '01900000-0000-7000-8000-00000000000a', MARKET = '01900000-0000-7000-8000-00000000000b', OTHER = '01900000-0000-7000-8000-00000000000c';
const ec = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });
const buyer = ec(), other = ec();
let google, attacker, jwksBody, market, last, fetched = [];

const token = (claims = {}, { key = google, iss = ISS, aud = AUD, sub = SUB, iat = Math.floor(Date.now() / 1000), life = 3600 } = {}) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1', typ: 'JWT' }).setIssuer(iss).setSubject(sub).setAudience([aud]).setIssuedAt(iat).setExpirationTime(iat + life).sign(key.privateKey);

before(async () => {
  google = await generateKeyPair('RS256', { extractable: true });
  attacker = await generateKeyPair('RS256', { extractable: true });
  jwksBody = JSON.stringify({ keys: [{ ...(await exportJWK(google.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
});
beforeEach(async () => {
  await market?.close();
  market = await serveMarket((publicUrl) => createReceiver({
    agentId: MARKET, publicUrl,
    keys: new Map([[BUYER, buyer.publicKey], [OTHER, other.publicKey]]),
    profile: { issuer: ISS, trustDomain: TD, audience: AUD, subjects: new Map([[SUB, BUYER]]) },
    fetchJwks: async (url) => { fetched.push(url); return new Response(jwksBody, { headers: { 'content-type': 'application/json' } }); },
  }), (r) => { last = r; });
});
after(() => market.close());

const build = async (o = {}) => {
  const body = o.body ?? sendMessageBody();
  const headers = await signRequest({ url: o.url ?? market.url, body, agentId: BUYER, targetAgentId: MARKET, privateKey: buyer.privateKey, token: o.token ?? (await token()), ...o.sign });
  return { headers, body };
};
async function rejected({ headers, body }, reason) {
  const before_ = market.dispatched();
  assert.equal(await post(market.url, headers, body), 401);
  assert.equal(last.reason, reason);
  assert.equal(market.dispatched(), before_, 'nothing dispatched');
}

describe('both layers', () => {
  it('accepts a valid token with a valid signature, fetching keys only from the trusted issuer', async () => {
    fetched = [];
    const r = await build();
    assert.equal(await post(market.url, r.headers, r.body), 200);
    assert.deepEqual([last.agentId, last.subject, market.dispatched()], [BUYER, SUB, 1]);
    assert.deepEqual(fetched, [`${ISS}/openid/jwks`]);
  });
});

describe('invalid Google identity with a valid signature', () => {
  const cases = [
    ['signed by another key', () => token({}, { key: attacker }), 'TOKEN_INVALID'],
    ['unsigned (alg none)', async () => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${(await token()).split('.')[1]}.`, 'TOKEN_INVALID'],
    ['wrong audience', () => token({}, { aud: 'https://elsewhere.example' }), 'TOKEN_AUDIENCE'],
    ['wrong issuer', () => token({}, { iss: `${ISS}x` }), 'TOKEN_ISSUER'],
    ['expired token', () => token({}, { iat: Math.floor(Date.now() / 1000) - 7200 }), 'TOKEN_EXPIRED'],
    ['unknown SPIFFE identity', () => token({}, { sub: SUB.replace('/sa/personal', '/sa/stranger') }), 'SUBJECT_UNMAPPED'],
    ['other trust domain', () => token({}, { sub: SUB.replace(TD, 'agents.global.org-999.system.id.goog') }), 'SUBJECT_FORMAT_OR_TRUST_DOMAIN'],
    ['not a GKE SPIFFE ID', () => token({}, { sub: '1234567890' }), 'SUBJECT_FORMAT_OR_TRUST_DOMAIN'],
    ['certificate-bound token without mTLS', () => token({ cnf: { 'x5t#S256': 'x' } }), 'TOKEN_BOUND_UNVERIFIABLE'],
  ];
  for (const [name, make, reason] of cases) it(name, async () => rejected(await build({ token: await make() }), reason));
  it('token mapped to a different agent than the signing key', async () =>
    rejected(await build({ sign: { agentId: OTHER, privateKey: other.privateKey } }), 'IDENTITY_MISMATCH'));
});

describe('valid Google identity with an invalid AEN-Signature', () => {
  const altered = (change) => async () => { const r = await build(); change(r); return r; };
  const cases = [
    ['signed with the wrong key', () => build({ sign: { privateKey: other.privateKey } }), 'BAD_SIGNATURE'],
    ['unknown signing key id', () => build({ sign: { agentId: 'nobody' } }), 'UNKNOWN_KEY'],
    ['no signature', altered((r) => { delete r.headers.signature; }), 'NO_SIGNATURE'],
    ['modified body', altered((r) => { r.body = r.body.replace('quote', 'QUOTE'); }), 'DIGEST_MISMATCH'],
    ['modified Authorization value', altered((r) => { r.headers.authorization = 'Bearer x'; }), 'BAD_SCHEME'],
    ['Authorization case changed (proves it is covered)', altered((r) => { r.headers.authorization = SCHEME.toLowerCase(); }), 'BAD_SIGNATURE'],
    ['Authorization removed', altered((r) => { delete r.headers.authorization; }), 'BAD_SCHEME'],
    ['duplicate Authorization', altered((r) => { r.headers.authorization = [SCHEME, 'Bearer x']; }), 'DUPLICATE_HEADER'],
    ['identity token swapped for another valid one', async () => { const r = await build(); r.headers[TOKEN_HEADER] = await token({ n: 1 }); return r; }, 'BAD_SIGNATURE'],
    ['identity token removed', altered((r) => { delete r.headers[TOKEN_HEADER]; }), 'NO_IDENTITY_TOKEN'],
    ['authorization left out of the covered list', altered((r) => { r.headers['signature-input'] = r.headers['signature-input'].replace(' "authorization"', ''); }), 'MISSING_COMPONENT'],
    ['token header left out of the covered list', altered((r) => { r.headers['signature-input'] = r.headers['signature-input'].replace(` "${TOKEN_HEADER}"`, ''); }), 'MISSING_COMPONENT'],
    ['expired signature', () => build({ sign: { now: Date.now() - 120_000 } }), 'SIGNATURE_EXPIRED_OR_FUTURE'],
    ['signature from the future', () => build({ sign: { now: Date.now() + 120_000 } }), 'SIGNATURE_EXPIRED_OR_FUTURE'],
    ['signed for another URL', () => build({ url: 'http://127.0.0.1:1/a2a/jsonrpc' }), 'BAD_SIGNATURE'],
    ['signed for another agent', () => build({ sign: { targetAgentId: OTHER } }), 'WRONG_TARGET'],
  ];
  for (const [name, make, reason] of cases) it(name, async () => rejected(await make(), reason));
});

describe('dependency failure', () => {
  it('fails closed when the issuer keys cannot be fetched', async () => {
    await market.close();
    market = await serveMarket((publicUrl) => createReceiver({
      agentId: MARKET, publicUrl, keys: new Map([[BUYER, buyer.publicKey]]),
      profile: { issuer: ISS, trustDomain: TD, audience: AUD, subjects: new Map([[SUB, BUYER]]) },
      fetchJwks: async () => { throw new Error('unreachable'); },
    }), (r) => { last = r; });
    await rejected(await build(), 'TOKEN_INVALID');
  });
});

describe('replay', () => {
  it('refuses the same request a second time', async () => {
    const r = await build();
    assert.equal(await post(market.url, r.headers, r.body), 200);
    await rejected(r, 'REPLAY');
  });
  it('accepts exactly one of ten concurrent copies', async () => {
    const r = await build();
    const statuses = await Promise.all(Array.from({ length: 10 }, () => post(market.url, r.headers, r.body)));
    assert.equal(statuses.filter((s) => s === 200).length, 1);
    assert.equal(market.dispatched(), 1);
  });
  it('a refused request does not use up its nonce', async () => {
    const r = await build();
    await rejected({ headers: r.headers, body: `${r.body} ` }, 'DIGEST_MISMATCH');
    assert.equal(await post(market.url, r.headers, r.body), 200);
  });
});

describe('google-auth-library against a fake metadata server', () => {
  let server, requests, life;
  before(async () => {
    server = createServer(async (req, res) => {
      requests.push({ url: req.url, flavor: req.headers['metadata-flavor'] });
      res.writeHead(200, { 'metadata-flavor': 'Google', 'content-type': 'text/plain' });
      res.end(await token({ n: requests.length }, { life }));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    process.env.GCE_METADATA_HOST = `127.0.0.1:${server.address().port}`;
  });
  after(async () => { delete process.env.GCE_METADATA_HOST; await new Promise((r) => server.close(r)); });
  beforeEach(() => { requests = []; life = 3600; });

  it('requests a full-format token for the audience and the result verifies end to end', async () => {
    const jwt = await createTokenSource(AUD)();
    assert.deepEqual(requests, [{ url: `/computeMetadata/v1/instance/service-accounts/default/identity?format=full&audience=${AUD}`, flavor: 'Google' }]);
    const r = await build({ token: jwt });
    assert.equal(await post(market.url, r.headers, r.body), 200);
  });
  it('reuses a token that is not near expiry', async () => {
    const source = createTokenSource(AUD);
    assert.equal(await source(), await source());
    assert.equal(requests.length, 1);
  });
  it('fetches a new token when the cached one is within five minutes of expiry', async () => {
    life = 120;
    const source = createTokenSource(AUD);
    assert.notEqual(await source(), await source());
    assert.equal(requests.length, 2);
  });
});
