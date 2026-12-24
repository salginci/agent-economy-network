# Spike: Google Agent Identity on GKE with the Node.js agents

**Date:** 2026-12-22 · **Code:** [`experiments/gke-agent-identity/`](../../experiments/gke-agent-identity/README.md)

## Result

- **Node.js is viable with unbound ID tokens.** GKE documents them as the option for languages other than
  Java and Python. Only Java and Python get certificate-bound tokens.
- The supported library call works unchanged; no hand-written metadata request is needed.
- Both layers were built and 38 offline tests pass.
- **The proof is not complete.** No token has been issued by Google to this code. One GKE Pod is still needed.

## Versions

| Component | Version |
|---|---|
| Node.js / npm | 26.13.1 / 11.20.0 |
| `google-auth-library` (with `gcp-metadata` 9.3.0, `gaxios` 8.4.0) | 11.4.1 |
| `jose` | 6.3.1 |
| `http-message-signatures` (signer only) | 1.1.2 |
| GKE, new clusters | 1.37.2-gke.1803000+ (Regular, Extended) or 1.37.3-gke.1094000+ (Rapid) |

The existing agents already use `jose` 6.3.1. `google-auth-library` would be a new dependency.

## What Google documents for GKE

- **GA:** the GKE release note of 2026-12-16 says "Agent Identity for GKE is now generally available." No Preview
  banner was found on the three GKE pages.
- A Pod gets an identity from the annotation `iam.gke.io/identity: "spiffe://TRUST_DOMAIN/*"`. Without
  `iam.gke.io/inject-podcertificates`, it has no certificate and the library gets an unbound token.
- Subject: `spiffe://TRUST_DOMAIN/resources/container/projects/N/locations/L/clusters/C/ns/NS/sa/SA`.
- Issuer: `https://sts.googleapis.com/v1/{organizations|projects}/ID/locations/global/workloadIdentityPools/TRUST_DOMAIN`;
  keys at `ISSUER/openid/jwks`.
- Workload Identity Federation for GKE, Linux nodes. No extra IAM grant for agent-to-agent ID tokens.
- Google's own example sends the token as `Authorization: Bearer`. AEN cannot: `Authorization` carries
  `AEN-Signature`, so the token goes in its own header.

## What was built

Request: `Authorization: AEN-Signature`, `AEN-Google-Identity: <token>`, `Content-Digest`, and an RFC 9421
ECDSA P-256 signature over method, target URI, digest, content type, A2A version and extension, target Agent ID,
`Authorization` and the token header, with a nonce and at most 60 s validity. Names and values are spike
placeholders.

The receiver checks, in order: duplicate headers; scheme; signature (local, so unsigned traffic causes no key
fetch); target; token signature, issuer, audience, expiry; no certificate binding; subject format and trust
domain; subject maps to the **same** Agent ID as the signing key; nonce unused. Anything else is a 401 and
nothing is dispatched. Nothing is logged but a reason code.

## Tested (offline, with a fake issuer and fake metadata server)

- Accept: valid token and signature; keys fetched only from the configured issuer.
- Refuse, token: other signing key, `alg: none`, wrong audience, wrong issuer, expired, unknown subject, other
  trust domain, non-SPIFFE subject, certificate-bound, mapped to another agent, keys unreachable.
- Refuse, signature: wrong or unknown key, missing, modified body, modified, removed, re-cased or duplicated
  `Authorization`, swapped or removed token, component left uncovered, expired, future, other URL, other agent.
- Replay: second use refused; one of ten concurrent copies accepted; a refused request keeps its nonce.
- Library: requests `…/service-accounts/default/identity?format=full&audience=…` with `Metadata-Flavor: Google`;
  reuses a fresh token; fetches again within five minutes of expiry.
- Mutation check: removing any of replay, cross-binding, audience, issuer, digest, signature verification or
  `Authorization` coverage makes tests fail.

## Not tested

| Claim | Why it matters |
|---|---|
| The GKE metadata server answers the library's path with an **agent identity** token (SPIFFE `sub`), not a service account token | The main open point |
| Real `sub`, `iss`, `aud`, `alg`, claims and lifetime; verification against Google's JWKS | Documented only |
| Refresh over a real token's lifetime | Tested only with a fake |
| The `node:26.13.1-slim` image and the manifest | Not applied |
| Real A2A SDK and agents, TLS, separate hosts, non-Google receiver | The spike uses a minimal HTTP endpoint |
| JWKS fetch through AEN's SSRF-safe egress | The spike injects a fetch or uses the library default |
| Replay protection across restart or several replicas | The nonce store is in memory |

## Findings to carry into design

1. **The token discloses infrastructure.** The library always asks for `format=full`, so the external seller
   would receive project ID and number, cluster, namespace and Pod name. Getting the standard format needs
   another method; decide whether this is acceptable.
2. **The GKE subject is stable, not per Pod:** cluster, namespace and ServiceAccount. Anyone who can run a Pod
   with that ServiceAccount there gets the identity, and a cluster recreated under the same name would appear to
   yield the same subject (inferred from the format, not tested).
3. **The unbound token is a bearer token.** Its protection here is that it is useless without the signing key
   and is covered by the signature.
4. Certificate-bound tokens are refused rather than accepted unchecked.
5. The token comes from the metadata server through the Google library, not through AEN's egress.
   `GCE_METADATA_HOST` can redirect it, so it must be unset in deployment.

## Deployment still required (needs your approval; costs money)

Local state: no `gcloud` project is configured and there is no `kubectl` context. No Google account was queried,
so whether a suitable cluster exists is **unknown**.

Needed: a project; `container.googleapis.com` enabled; a GKE cluster (Autopilot, or Standard with Workload
Identity Federation) at a version above; permission to deploy to it (`roles/container.developer`). The Agent
Registry API and label are not needed.

Terraform, manifests, image instructions, cost and risks are prepared and **not applied**:
[`experiments/gke-agent-identity/infrastructure/`](../../experiments/gke-agent-identity/infrastructure/README.md).
The owner approved GKE as the demo runtime on 2026-12-22. The first test uses unbound tokens with **no
certificate injection**; certificate-bound tokens are a separate later experiment. `gcp-metadata` 9.3.0 is pinned
so the probe can try the standard token format.

## Recommendations (not decisions)

**OD-9: GKE for the Google Cloud Personal Agent**, subject to the probe passing. It is GA, so FR-042 stays as
written. Cost: a cluster to run and pay for.

**OD-10: require the Google identity on every request from an agent registered under the Google trust
profile.** The requirement must follow from the signer's Agent ID, never from whether the header is present,
so omitting it cannot downgrade. Agents without such a mapping need no token. The spike has only one profile and
always requires it.

**OD-11: a Registry-managed mapping** of (profile, issuer, subject) to one AEN Agent ID.
- One subject maps to at most one agent.
- Only the authenticated owner creates or changes it.
- Verification: a signed request from the workload carrying a token whose audience is the Registry, proving
  control of both the key and the identity.
- A change needs new proof, takes effect by replacing the old entry, and is never silent; deactivation removes it.
- Every create, change and removal is audited, without tokens.
- Verifiers keep their **own allowlist of issuers and trust domains**; the Registry supplies the mapping, not
  the trust anchor (D-056).

**OD-12:** the proposed boundaries fit, with delivery grouped:

| Feature | Owns |
|---|---|
| 001 (Registry) | Key and identity binding, lifecycle, audit |
| 002 | A2A authentication and enforcement |
| 003 | Reuses 002; nothing of its own |
| 004 | Hosting, GKE deployment, bootstrap, live demonstration |

Deliver the 001 and 002 changes through the D-055 prerequisite feature, not by reopening merged features, so
that signatures, key binding and the Google mapping are designed together.

## Sources

- https://docs.cloud.google.com/kubernetes-engine/security/about-agent-identity
- https://docs.cloud.google.com/kubernetes-engine/security/authenticate-agent-identity
- https://docs.cloud.google.com/kubernetes-engine/security/request-agent-identity
- https://docs.cloud.google.com/kubernetes-engine/docs/release-notes
- https://github.com/googleapis/google-auth-library-nodejs (version 11.4.1, as installed)
