# Google Agent Identity in the initial demo

**Status:** architecture direction approved (D-058). **Nothing here is implemented or tested.** Google facts
were read from official documentation on 2026-12-22 and must be re-checked before planning.

**GKE update (same date):** the [GKE Node.js spike](GKE_AGENT_IDENTITY_NODEJS_SPIKE.md) is newer than this page on
GKE and Node.js: Agent Identity for GKE is GA, Node.js uses unbound ID tokens, and a GKE subject is tied to
cluster, namespace and ServiceAccount, so redeploying does not create a new one.

## Two different questions

| Question | Answered by |
|---|---|
| Which Google Cloud workload is calling? | Google Agent Identity |
| Which AEN agent sent exactly this request, unaltered? | `AEN-Signature` (RFC 9421), verified against the key bound to the AEN Agent ID |

Neither replaces the other. `AEN-Signature` is the baseline for every agent; Google Agent Identity is the
identity integration of the initial demo, used by the Google Cloud-hosted agent (the Personal Agent, D-053).

## What Google documents

- Each agent gets a SPIFFE identity, `spiffe://TRUST_DOMAIN/resources/SERVICE/RESOURCE_PATH`. The trust domain
  is `agents.global.org-ORGANIZATION_ID.system.id.goog`, or `agents.global.proj-PROJECT_NUMBER.system.id.goog`
  for a project without an organization.
- The agent gets an OIDC ID token for a chosen audience through the Google Auth client library.
- A verifier needs no Google Cloud account. It checks: an RS256 signature against the trust domain's JWKS; `iss`
  equal to the trusted pool URL
  (`https://sts.googleapis.com/v1/organizations/ORGANIZATION_ID/locations/global/workloadIdentityPools/TRUST_DOMAIN`,
  or the `projects/PROJECT_NUMBER` form); `aud`; `iat`; and `exp`. `sub` is the SPIFFE ID.
- By default the token is bound to the agent's X.509 certificate (`cnf.x5t#S256`). A verifier that does not use
  mTLS may ignore that claim, and then **the token works as a bearer token**.
- Certificates last 24 hours and renew automatically.
- Deleting and redeploying a workload creates a **new** principal.

## Launch stage

| Item | Stage | Source |
|---|---|---|
| Agent Identity | GA, 2026-04-22 | IAM release notes |
| Authentication of Cloud Run and GKE agents to external services with their own identity | GA, 2026-11-23 | IAM release notes |
| Enabling Agent Identity on a **Cloud Run** service | **Preview**, 2026-09-01; banner still shown | Cloud Run release notes and documentation |

**This conflicts with Feature 004 FR-042**, which forbids a mandatory Preview dependency, if the Personal Agent
runs on Cloud Run. It is an open decision (Feature 004 OD-9). The launch stage of enabling Agent Identity on
GKE and on Agent Runtime was not established.

## Proposed flow (a proposal, not an approved design)

1. **Deploy** the Personal Agent with Agent Identity. Google assigns its SPIFFE ID.
2. **Associate.** The owner, authenticated to the Registry with a human OIDC identity (OD-1, a separate matter),
   holds an AEN Agent ID with a verified origin, registers the agent's signing public key with proof of
   possession, and registers the mapping: trust profile and SPIFFE subject to that AEN Agent ID.
3. **Discover and bootstrap** (D-058 section 4).
4. **Send.** The agent obtains an ID token whose audience names the receiving agent, puts it in a dedicated
   header, and signs the request so that the header is covered. It cannot go in `Authorization`, which carries
   `AEN-Signature`, and duplicate `Authorization` headers are rejected.
5. **Verify.** The receiver verifies `AEN-Signature`; then the token against its trust profile; then that the
   token's subject maps to **the same** AEN Agent ID as the signing key. Any mismatch is refused with no state
   change.
6. **Record** the trust profile, issuer, subject and mapped AEN Agent ID as evidence. Never the token.

A stolen token alone fails for lack of the signing key, and a stolen signing key alone fails for lack of the
token, **provided** the receiver requires both and the signature covers the token.

A trust profile states the issuer, where its keys come from, the required audience, and the subject-to-Agent-ID
mapping. Keys are fetched only from the configured issuer, never from an address taken from a token, through
SSRF-safe egress.

## Open items and external validation

| Item | Kind |
|---|---|
| Verification per request (proposed) or only when the key is registered | Decision |
| Whether a request without the Google identity is refused | Decision |
| Where the subject mapping is stored (Registry or verifier configuration) and who may change it, including after recreation | Decision; bears on OD-8 |
| Which feature delivers the integration | Decision |
| Runtime for the Personal Agent, given FR-042 and the Preview stage above | Decision |
| Header name, audience value and whether to keep certificate binding | Profile design |
| Whether the Node.js auth library obtains an Agent Identity ID token; the documentation shows only Python, and the agents run on Node.js | External validation |
| Whether Agent Runtime runs Node.js; only Python examples were found | External validation |
| ID token lifetime, full claim list and revocation: not documented on the pages read | External validation |
| Whether application code can sign with the Google-provisioned certificate key: not documented, so the AEN signing key is assumed separate | External validation |

## Sources

- https://docs.cloud.google.com/iam/docs/agent-identity-overview
- https://docs.cloud.google.com/iam/docs/auth-agent-own-identity-external
- https://docs.cloud.google.com/iam/docs/release-notes
- https://docs.cloud.google.com/run/docs/release-notes
- https://docs.cloud.google.com/run/docs/ai/agent-platform-features
- https://docs.cloud.google.com/docs/authentication/get-id-token
