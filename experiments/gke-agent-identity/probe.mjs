// LIVE checks, to be run INSIDE a GKE Agent Identity pod. NOT YET RUN AGAINST GOOGLE.
// Prints claim names, a few identifiers and results. Never prints a token or key.
import { generateKeyPairSync } from 'node:crypto';
import * as gcpMetadata from 'gcp-metadata';
import { GoogleAuth } from 'google-auth-library';
import { createRemoteJWKSet, customFetch, decodeJwt, jwtVerify } from 'jose';
import { createReceiver, createTokenSource, post, sendMessageBody, serveMarket, signRequest } from './aen-gke.mjs';

export const AUDIENCE = 'https://market.example';
// Google says tokens may carry further claims that a verifier must ignore, so these are only reported.
const DOCUMENTED = ['iss', 'sub', 'aud', 'iat', 'exp', 'gcp_workload', 'container'];

const SPIFFE_AGENT = /^spiffe:\/\/agents\.global\.(org|proj)-\d+\.system\.id\.goog\/resources\//;
const AGENT_ISSUER = /^https:\/\/sts\.googleapis\.com\/v1\/(organizations|projects)\/\d+\/locations\/global\/workloadIdentityPools\/agents\.global\./;

/** What kind of principal a token names. A label for the operator, NOT verification. */
export function principalKind({ iss, sub }) {
  if (AGENT_ISSUER.test(iss ?? '') && SPIFFE_AGENT.test(sub ?? '')) return 'agent-identity';
  if (iss === 'https://accounts.google.com' || iss === 'accounts.google.com') return 'google-service-account';
  return 'other';
}

/** False off Google Cloud: there is then no metadata server, so no token can be requested. */
export async function preflight(env = process.env, isAvailable = gcpMetadata.isAvailable) {
  if (env.GCE_METADATA_HOST || env.GCE_METADATA_IP)
    return { ready: false, reason: 'METADATA_OVERRIDDEN' };
  return (await isAvailable()) ? { ready: true } : { ready: false, reason: 'REQUIRES_GKE' };
}

/** Expectations come from the operator, never from the token being checked. */
export function expectations(env = process.env) {
  const { EXPECTED_ISSUER: issuer, EXPECTED_SUBJECT: subject, TRUST_DOMAIN: trustDomain } = env;
  if (!issuer?.startsWith('https://sts.googleapis.com/v1/') || !subject || !trustDomain)
    throw new Error('Set EXPECTED_ISSUER, EXPECTED_SUBJECT and TRUST_DOMAIN');
  return { issuer, subject, trustDomain };
}

const describe = (claims) => ({
  format: claims.gcp_workload || claims.container ? 'full' : 'standard',
  claimNames: Object.keys(claims).sort(),
});

// Application Default Credentials. In a pod with no key file this is the metadata server.
const adc = async (audience) => (await new GoogleAuth().getIdTokenClient(audience)).idTokenProvider.fetchIdToken(audience);
const standard = (audience) => gcpMetadata.instance({ property: `service-accounts/default/identity?format=standard&audience=${audience}` });

/** Reports whether the issuer's public endpoints answer from where the probe runs. No credential is sent. */
async function reach(url, fetchImpl) {
  try {
    return (await fetchImpl(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' })).status;
  } catch (e) {
    return e.cause?.code ?? e.name;
  }
}

export async function runProbe({ expected, adcSource = adc, standardSource = standard, fetchJwks, fetchImpl = fetch, log = console.log }) {
  const checks = {};
  const check = (name, ok) => { checks[name] = Boolean(ok); };
  // Connectivity first, so a network failure is not mistaken for an identity failure.
  const connectivity = {
    discovery: await reach(`${expected.issuer}/.well-known/openid-configuration`, fetchImpl),
    jwks: await reach(`${expected.issuer}/openid/jwks`, fetchImpl),
  };
  check('jwksReachable', connectivity.jwks === 200);
  log({ connectivity });

  const jwt = await createTokenSource(AUDIENCE)(); // fails here if the metadata server cannot be reached
  check('metadataTokenIssued', true);
  const unverified = decodeJwt(jwt); // shown so a wrong kind of identity can be diagnosed
  log({ unverifiedPrincipal: { kind: principalKind(unverified), iss: unverified.iss, sub: unverified.sub } });

  // Independent verification against the issuer's keys, before any claim is relied on.
  const jwks = createRemoteJWKSet(new URL(`${expected.issuer}/openid/jwks`), fetchJwks ? { [customFetch]: fetchJwks } : {});
  const { payload, protectedHeader } = await jwtVerify(jwt, jwks, {
    algorithms: ['RS256', 'ES256'], issuer: expected.issuer, audience: AUDIENCE,
    requiredClaims: ['iss', 'sub', 'aud', 'iat', 'exp'], clockTolerance: 60,
  });
  check('signatureIssuerAudienceExpiry', true);
  check('agentIdentitySubject', principalKind(payload) === 'agent-identity' && payload.sub.startsWith(`spiffe://${expected.trustDomain}/`));
  check('expectedSubject', payload.sub === expected.subject);
  check('iatAndLifetime', payload.iat <= Date.now() / 1000 + 60 && payload.exp - payload.iat <= 3600);
  check('unbound', payload.cnf === undefined);
  const unexpected = Object.keys(payload).filter((n) => !DOCUMENTED.includes(n));
  check('noCredentialInClaims', !/-----BEGIN|eyJ[A-Za-z0-9_-]{10,}\./.test(JSON.stringify(payload)));
  log({ token: { alg: protectedHeader.alg, iss: payload.iss, sub: payload.sub, aud: payload.aud, lifetimeSeconds: payload.exp - payload.iat, ...describe(payload), unexpected } });

  const viaAdc = decodeJwt(await adcSource(AUDIENCE));
  check('adcSameIdentity', viaAdc.sub === payload.sub && viaAdc.iss === payload.iss);

  // Informational: google-auth-library hardcodes format=full. Ask gcp-metadata for standard instead.
  try {
    const c = decodeJwt(await standardSource(AUDIENCE));
    log({ standardFormatViaGcpMetadata: { ...describe(c), sameSubject: c.sub === payload.sub } });
  } catch (e) {
    log({ standardFormatViaGcpMetadata: { error: e.name } });
  }

  // The existing receiver and signer, unchanged. The AEN key is generated here and never leaves memory.
  const BUYER = 'probe-buyer', MARKET = 'probe-market';
  const key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  let result;
  const market = await serveMarket((publicUrl) => createReceiver({
    agentId: MARKET, publicUrl, keys: new Map([[BUYER, key.publicKey]]), fetchJwks,
    profile: { issuer: expected.issuer, trustDomain: expected.trustDomain, audience: AUDIENCE, subjects: new Map([[expected.subject, BUYER]]) },
  }), (r) => { result = r; });
  try {
    const request = async () => {
      const body = sendMessageBody();
      return { body, headers: await signRequest({ url: market.url, body, agentId: BUYER, targetAgentId: MARKET, privateKey: key.privateKey, token: jwt }) };
    };
    const r = await request();
    check('receiverAccepts', (await post(market.url, r.headers, r.body)) === 200);
    check('receiverRefusesReplay', (await post(market.url, r.headers, r.body)) === 401 && result.reason === 'REPLAY');
    const bad = await request();
    check('receiverRefusesAlteredAuthorization', (await post(market.url, { ...bad.headers, authorization: 'Bearer x' }, bad.body)) === 401);
    const altered = await request();
    check('receiverRefusesAlteredBody', (await post(market.url, altered.headers, `${altered.body} `)) === 401);
  } finally {
    await market.close();
  }
  const passed = Object.values(checks).every(Boolean);
  log({ checks, passed });
  return { passed, checks };
}

if (import.meta.main) {
  preflight().then(async ({ ready, reason }) => {
    if (!ready) { console.log({ result: reason }); process.exit(2); }
    const { passed } = await runProbe({ expected: expectations() });
    process.exit(passed ? 0 : 1);
  }).catch((e) => { console.log({ probeError: { name: e.name, code: e.code, message: e.message } }); process.exit(1); });
}
