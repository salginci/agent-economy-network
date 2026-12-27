# M3: Google Agent Identity validation spike

**Date:** 2026-12-24. **Outcome: CONDITIONAL PASS** (section 9).
**Status:** evidence and proposals. Nothing here is an accepted decision, and no `services/` code changed.
Builds on the [2026-12-22 spike](GKE_AGENT_IDENTITY_NODEJS_SPIKE.md). Direction: D-058. Contract: D-064.

## 1. What exists

| Item | State |
|---|---|
| `AEN-Signature` requests, Registry keys, replay protection (M2) | Implemented and tested locally |
| `aen-google-identity` header | **Partly implemented:** a receiver refuses it if repeated or not covered by the signature. Its value is never read. The sender cannot attach it: `signRequest` signs a fixed component list |
| Token acquisition, verification and subject mapping | Only in `experiments/gke-agent-identity`, on fake issuer and metadata server, with a placeholder signing profile that predates M2 |
| Identity-to-Agent-ID mapping, provider interface | Specified as a requirement (D-055 §11); not designed or implemented |
| GKE manifests and Terraform | Written, never applied; the image has never been built |
| A token issued by Google to AEN code | **None** |

## 2. Can Node.js obtain an Agent Identity token?

**Documented yes; not yet observed.**

| # | Question | Documented (Google) | Source code | Observed |
|---|---|---|---|---|
| 1 | Mechanism | `/identity` endpoint of the GKE metadata server, for Pods annotated `iam.gke.io/identity` | | No |
| 2 | Metadata server supports it | Yes | | No |
| 3, 4 | Node.js and `google-auth-library` | "Libraries for other languages request the full format by default"; "For other languages, use unbound ID tokens" | `Compute.fetchIdToken` requests `service-accounts/default/identity?format=full&audience=…` | Fake server only |
| 5 | Agent, not service account | `sub` is the SPIFFE ID; `iss` is the agent identity pool. Workload Identity Federation alone gives no ID token without service account impersonation | | **No: the gate** |
| 6 | Claims | `iss`, `sub`, `aud` (array), `iat`, `exp`; `cnf` only if bound; `gcp_workload`, `container` in full format; others may appear and must be ignored | | No |
| 7 | Lifetime, refresh | 1 hour | Library refetches within 5 minutes of expiry | Refetch on fake server; real refresh no |
| 8 | No long-lived credential | Metadata server; no key file. Without certificate injection, no private key is mounted | | No |

**Certificate binding.** Confirmed: automatic bound tokens exist only in the Python (≥ 2.61.0) and Java
(≥ 1.55.0) libraries. The newest Node library, 11.4.1, contains no agent identity or binding code. Node gets an
**unbound** token, which Google documents as a supported choice for calls over non-mTLS connections. It is a
bearer token: whoever holds it can present it until it expires. AEN's protection is that it is useless without
the mapped agent's signing key (section 4).

**Other findings**

- A successful request proves nothing about the identity. The verifier must pin the issuer and trust domain
  from configuration and check signature, audience, expiry and subject.
- The library does not URL-encode the audience, so an audience must not contain `&`, `#` or a query.
- All Pods with the same cluster, namespace and ServiceAccount share one identity. **Each AEN agent needs its
  own Kubernetes ServiceAccount.**
- The library always asks for the full format, which tells the receiver project, cluster, namespace and Pod
  names. The probe reports whether `gcp-metadata` can obtain the standard format.

**Experiment** (`experiments/gke-agent-identity/probe.mjs`). It requests the token with the library, names the
kind of principal (`agent-identity`, `google-service-account`, `other`), verifies it against the expected
issuer's keys and never prints it. Changes in M3: the principal kind; exit code 2 with `REQUIRES_GKE` off
Google Cloud; refusal if the metadata address is overridden; an extra claim is now reported instead of failing
the run. On the development Mac it returns `REQUIRES_GKE`, so **real GKE is required**. `npm test`: 40 of 40
pass, offline.

## 3. Where the identity mapping lives

A mapping is `(trust profile, issuer, subject) → one Agent ID`. No option may take it from a request header:
`aen-agent-id` only says which mapping to look up.

| | A. Registry | B. Receiver configuration | C. Signed Agent Card |
|---|---|---|---|
| Trust boundary | Registry, already trusted for signing keys | Each receiver's operator | The agent's own key: self-asserted |
| Who changes it | The authenticated AEN owner of the agent | Whoever deploys the receiver | The agent |
| Verification | Owner authentication; later, proof from the workload | Out of band | Proves only that the agent claims it |
| Revocation | Delete the mapping; effective on the next request | Reconfigure every receiver | Card refresh, controlled by the claimant |
| Many Google agents | One record each | Every receiver lists every sender | One per card |
| Google dependency | Data only | Data only | Data only |
| AWS or on-prem agents | No record, or another profile | Same, per receiver | Same |

**Proposal: A, with the issuer allowlist in receiver configuration.** The Registry says which subject belongs
to an agent; the receiver says which issuers and trust domains it accepts at all. So a Registry record cannot
introduce a new issuer, and Google identity adds no second lookup service: the requirement can come back with
the signing key the receiver already reads fresh on every request. C is rejected: it lets an agent establish
its own trust.

For the first demo: only the owner sets the mapping, one subject maps to at most one agent, deactivation
removes it, and changes are audited. **Not enough for an open Registry:** an owner could record someone else's
subject and block its real user. Before outside owners can register, require a proof: a request signed by the
agent carrying a token whose audience is the Registry.

B is the smaller build (no migration or API) and is a reasonable fallback if only two fixed agents will ever
use Google identity.

## 4. Fit with `AEN-Signature`

| Topic | Proposal |
|---|---|
| Obtained | In the sending agent's runtime, through a credential source; cached by the library |
| Transport | `aen-google-identity`, covered by the signature (already in D-064). `Authorization` stays `AEN-Signature`; Google's examples use `Bearer`, which AEN does not |
| Audience | The exact URL the request is sent to, never a value taken from elsewhere in a card. Both sides derive it from configuration |
| Order at the receiver | Existing checks through signature verification → token signature, issuer, audience, expiry → subject equals the mapping of the **verified** caller → nonce commit → dispatch |
| Requirement | From the caller's mapping. No mapping: the header is ignored and never logged. Mapping: a missing token is refused |
| Binding to the request | The signature covers the token, so it cannot be swapped on a signed request. Google does not bind the token to the request or to AEN's key |
| Replay, expiry | Request replay stays with the nonce and 60-second signature. The token is reused across requests for up to an hour |
| Refusals | Bad or missing token: the same fixed 401. Keys unobtainable: 503, nonce not consumed |
| Revocation | A Google token cannot be withdrawn. Removing the mapping or deactivating the agent is the control |

**Remaining risk:** someone with an agent's AEN private key and an unexpired token of the same agent passes
both checks. A receiver sees tokens, but only ones naming itself as audience.

## 5. Provider-neutral interface

```ts
type Principal = { profile: string; issuer: string; subject: string };

interface WorkloadCredentialSource {          // sender side, one per provider
  credential(audience: string): Promise<string>;
}
interface WorkloadIdentityVerifier {          // receiver side, one per trust profile
  readonly profile: string;                   // e.g. 'google-agent-identity'
  verify(credential: string, audience: string): Promise<
    | { status: 'VERIFIED'; principal: Principal }
    | { status: 'REFUSED'; reason: string }   // fixed reason codes, never token content
    | { status: 'UNAVAILABLE' }>;
}
```

The core, not the provider, compares `principal` with the required one, so no provider can choose an Agent ID.
Google specifics (`sts.googleapis.com` issuer, SPIFFE subject, JWKS) stay inside one adapter. An external agent
with no requirement uses `AEN-Signature` alone; another provider adds an adapter and a profile.

**Open point:** the header name `aen-google-identity` is provider-specific and part of D-064. Keep it for this
demo. A second provider needs either its own header or a generic one, which changes the signed profile.

The receiver fetches keys only from `<configured issuer>/openid/jwks`, never from an address in a token, and
accepts only asymmetric algorithms that match the key.

## 6. Required tests

| # | Case | Expected | Local (fake issuer) | GKE |
|---|---|---|---|---|
| 1 | Valid token and signature | Accepted | Yes | Yes |
| 2 | Invalid token signature | 401 | Yes | |
| 3 | Wrong issuer or trust domain | 401 | Yes | |
| 4 | Wrong audience | 401 | Yes | Yes |
| 5 | Expired token | 401 | Yes | |
| 6 | Service account token or unmapped principal | 401 | Yes | |
| 7 | Valid token mapped to another Agent ID | 401 | Yes | |
| 8 | Missing token, Google required | 401 | Yes | |
| 9 | Token swapped after signing; another agent's token signed with own key | 401 | Yes | |
| 10 | Good token with bad signature, and good signature with bad token | 401 | Yes | Yes |
| 11 | Issuer keys unavailable | 503, nonce unused; cached keys still work | Yes | |
| 12 | Agent with no requirement, with and without the header | Accepted on signature alone | Yes | |
| 13 | Mapping removed or agent deactivated | Refused on the next request | Yes | |
| 14 | No token, claim or subject in logs on refusal | Holds | Yes | Yes |
| 15 | Existing M2 suites and local demo, no Google configuration | Unchanged | Yes | |
| 16 | Real issuance, claims, JWKS through AEN egress, refresh after an hour | As documented | No | Yes |

Cases 1–15 are to be written in `services/`; the spike covers several only against its own placeholder code.

## 7. Plan

| Phase | Work | Needs |
|---|---|---|
| 0 | Run the probe in one GKE Pod (section 8) | Owner approval, small cost |
| 1 | Specify: mapping, interface, requirement rule, refusal codes (Spec Kit) | Phase 0 passed; owner decisions |
| 2 | Verifier and Google adapter with fake issuer; optional token in `signRequest`; receiver step; tests 1–15 | Phase 1 |
| 3 | Registry mapping storage and owner API | Phase 1 |
| 4 | Credential source, hosted deployment with one ServiceAccount per agent, test 16 | Phases 2 and 3; separate approval |

**Decisions needed before phase 1:** where the mapping lives (section 3); whether a mapped agent must present a
token on every request (left open by D-058); audience value; full or standard token format.

## 8. GKE validation prerequisites

- A Google Cloud project with billing (none is configured on the development machine); its organization ID, if any.
- `gcloud`, `kubectl`, `gke-gcloud-auth-plugin`, Terraform and Docker.
- `container.googleapis.com` and the other APIs listed in the
  [environment notes](../../experiments/gke-agent-identity/infrastructure/README.md). Agent Registry is not needed.
- Autopilot cluster, or Standard with Workload Identity Federation, at 1.37.2-gke.1803000 or later.
- One namespace, one ServiceAccount, one Pod annotated `iam.gke.io/identity`, **without** certificate injection.
- Outbound access from the Pod to `sts.googleapis.com`; token-exchange quota.
- Cost estimate, read on 2026-12-22 and not re-checked: $0.04–0.47 for a 2–4 hour run; delete afterwards.

**Test plan:** build the image; apply; deploy the Pod; read `probe.log`. Pass means `passed: true`, principal
kind `agent-identity`, `sub` equal to the subject predicted from the deployment, issuer keys reachable, token
unbound, and the library returning the same identity. A `google-service-account` or failed token request is a
fail. Optionally leave the Pod 70 minutes to observe one refresh. Then destroy and confirm nothing remains.

## 9. Recommendation: CONDITIONAL PASS

The design is sound and the current documentation describes exactly the path Node.js needs. It has not been
observed: no token has been issued by Google to this code.

**Next smallest action:** phase 0, one Pod running the existing probe, then teardown. Do not start phases 2–4
before its result.

## References (read 2026-12-24)

- https://docs.cloud.google.com/kubernetes-engine/security/about-agent-identity (token format, claims, language limitations)
- https://docs.cloud.google.com/kubernetes-engine/security/authenticate-agent-identity (ID tokens, unbound use, validation)
- https://docs.cloud.google.com/kubernetes-engine/security/request-agent-identity (annotations, versions, quota)
- https://docs.cloud.google.com/docs/authentication/token-types (agent identity ID token, 1-hour lifetime)
- https://docs.cloud.google.com/iam/docs/auth-agent-own-identity-external (discovery and JWKS verification)
- https://docs.cloud.google.com/iam/docs/release-notes, https://docs.cloud.google.com/kubernetes-engine/docs/release-notes (general availability)
- Source: `google-auth-library` 11.4.1 (`auth/computeclient.js`, `auth/idtokenclient.js`), `gcp-metadata` 9.3.0
