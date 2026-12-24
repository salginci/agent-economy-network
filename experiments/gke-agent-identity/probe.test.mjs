// Offline test of the live probe: FAKE issuer and FAKE metadata server. Checks the probe's own logic and
// that it never prints a token.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { AUDIENCE, expectations, preflight, principalKind, runProbe } from './probe.mjs';

const TD = 'agents.global.org-000000000000.system.id.goog';
const expected = {
  issuer: `https://sts.googleapis.com/v1/organizations/000000000000/locations/global/workloadIdentityPools/${TD}`,
  trustDomain: TD,
  subject: `spiffe://${TD}/resources/container/projects/111111111111/locations/europe-west3/clusters/aen-identity-lab/ns/aen-spike/sa/aen-spike-agent`,
};

describe('live probe logic (offline)', () => {
  let server, keys, jwksStatus = 200, extra = {}, sub = expected.subject, issued = [], output = [];
  const mint = async (claims) => {
    const jwt = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(expected.issuer)
      .setSubject(sub).setAudience([AUDIENCE]).setIssuedAt().setExpirationTime('1h').sign(keys.privateKey);
    issued.push(jwt);
    return jwt;
  };
  const run = async () => {
    output = [];
    const jwks = JSON.stringify({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256' }] });
    return runProbe({
      expected, fetchImpl: async () => new Response('{}', { status: jwksStatus }), log: (o) => output.push(o), adcSource: () => mint({ container: {} }), standardSource: () => mint({}),
      fetchJwks: async () => new Response(jwks, { headers: { 'content-type': 'application/json' } }),
    });
  };
  before(async () => {
    keys = await generateKeyPair('RS256', { extractable: true });
    server = createServer(async (req, res) => {
      res.writeHead(200, { 'metadata-flavor': 'Google' });
      res.end(await mint({ gcp_workload: { resource_type: 'Pod' }, ...extra }));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    process.env.GCE_METADATA_HOST = `127.0.0.1:${server.address().port}`;
  });
  after(async () => { delete process.env.GCE_METADATA_HOST; await new Promise((r) => server.close(r)); });

  it('passes for the expected identity and prints no token', async () => {
    const { passed, checks } = await run();
    assert.equal(passed, true, JSON.stringify(checks));
    const text = JSON.stringify(output);
    for (const jwt of issued) for (const part of jwt.split('.')) assert.ok(part.length < 20 || !text.includes(part));
    assert.deepEqual(output[0].connectivity, { discovery: 200, jwks: 200 });
    assert.equal(output[1].unverifiedPrincipal.kind, 'agent-identity');
    assert.equal(output[2].token.format, 'full');
    assert.equal(output[3].standardFormatViaGcpMetadata.format, 'standard');
  });
  it('fails for another subject or a bound token, and only reports an extra claim', async () => {
    sub = `${expected.subject}-other`;
    assert.equal((await run()).checks.expectedSubject, false);
    sub = expected.subject;
    extra = { cnf: { 'x5t#S256': 'x' } };
    assert.equal((await run()).checks.unbound, false);
    extra = { email: 'a@b.iam.gserviceaccount.com' };
    assert.equal((await run()).passed, true);
    assert.deepEqual(output[2].token.unexpected, ['email']);
    extra = {};
  });
  it('fails when the issuer keys endpoint is not reachable', async () => {
    jwksStatus = 503;
    assert.equal((await run()).checks.jwksReachable, false);
    jwksStatus = 200;
  });
  it('does not mistake a service account token for an agent identity', () => {
    assert.equal(principalKind({ iss: 'https://accounts.google.com', sub: '1234567890' }), 'google-service-account');
    assert.equal(principalKind({ iss: 'https://accounts.google.com', sub: expected.subject }), 'google-service-account');
    assert.equal(principalKind({ iss: expected.issuer, sub: '1234567890' }), 'other');
    assert.equal(principalKind({ iss: expected.issuer, sub: expected.subject }), 'agent-identity');
  });
  it('asks for GKE, and refuses a redirected metadata server, before requesting anything', async () => {
    assert.deepEqual(await preflight({}, async () => false), { ready: false, reason: 'REQUIRES_GKE' });
    assert.deepEqual(await preflight({ GCE_METADATA_HOST: 'x' }, async () => true), { ready: false, reason: 'METADATA_OVERRIDDEN' });
    assert.deepEqual(await preflight({}, async () => true), { ready: true });
  });
  it('requires operator-supplied expectations', () => {
    assert.throws(() => expectations({ EXPECTED_ISSUER: 'https://evil.example', EXPECTED_SUBJECT: 's', TRUST_DOMAIN: 't' }));
  });
});
