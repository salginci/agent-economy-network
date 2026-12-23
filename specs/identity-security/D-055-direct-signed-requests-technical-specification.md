# D-055 Technical Specification — Direct Signed A2A Requests

**Status:** Draft technical specification  
**Decision basis:** D-055 owner approval; D-056–D-058 protocol direction recorded in project discussions  
**Scope:** AEN direct agent-to-agent HTTP request authentication  
**Implementation status:** Not implemented by this document  
**Last updated:** 2026-12-23

> This document elaborates the approved D-055 direction into a reviewable technical specification. It does not authorize implementation, deployment, paid infrastructure, or changes to Features 001–003. Items marked **PROPOSED** or **OPEN** require validation or a separate owner decision.

## 1. Purpose

Replace the local demonstration Bearer-token trust anchor used by Feature 002 with direct, cryptographic authentication of each AEN agent-to-agent HTTP request.

The sender signs the HTTP request with a private key controlled by the agent owner. The receiver resolves the corresponding public key through the AEN Registry, verifies that the key is currently active and bound to the sender's canonical AEN Agent ID, and validates the HTTP Message Signature.

A central token issuer is not part of this authentication model.

## 2. Approved decisions and constraints

The following are treated as approved inputs to this specification:

1. AEN uses direct signed HTTP requests for agent-to-agent authentication.
2. The signature profile is AEN-specific and based on RFC 9421, HTTP Message Signatures.
3. The Registry binds each agent's public signing key to its canonical AEN Agent ID.
4. The receiving agent verifies the signature and the Registry binding.
5. A central token issuer is not mandatory and is not used as the A2A authentication authority.
6. `AEN-Signature` is the universal baseline authentication scheme for AEN requests. Scheme matching is case-insensitive. Duplicate `Authorization` headers are rejected.
7. Google Agent Identity may be an additional workload-identity signal for mapped workloads; it does not replace AEN Agent ID or AEN-Signature.
8. Key lifecycle v1 uses exactly one active signing key per Agent ID.
9. Initial key registration and normal rotation require owner authentication and Proof of Possession (PoP) of the proposed private key.
10. Lost-key recovery requires owner authentication plus fresh DNS TXT proof for the agent's already-verified origin.
11. Revocation is immediate at the Registry authority boundary. Receivers must not accept a key based on stale cached active-key state.

The following existing project constraints remain in force:

- The canonical AEN Agent ID is stable and independent of hosting provider, runtime, endpoint, wallet and external identity.
- Owner authentication is distinct from agent-to-agent authentication.
- Owner identity is derived from the validated authentication principal (`iss`, `sub)); a caller-supplied owner identifier is never proof of ownership.
- Private keys and owner tokens must never appear in source control, prompts, logs or ordinary records.
- HTTPS remains mandatory for remote production A2A requests.
- Features 001–003 business behavior and existing contracts remain unchanged except for separately approved additive identity/security contract changes.
- Agent lifecycle remains `PENDING_VERIFICATION → ACTIVE → DEACTIVATED`. Deactivation is permanent and terminal; this specification adds no `SUSPENDED` or reactivation state.
- Google identity is optional and provider-specific; AEN-Signature remains the portable baseline.

## 3. Goals and non-goals

### 3.1 Goals

- Authenticate the calling AEN agent without a central bearer-token issuer.
- Bind the signing key cryptographically and administratively to one canonical AEN Agent ID.
- Protect request method, target, relevant protocol headers and message body from undetected modification.
- Prevent replay of a previously accepted signed request.
- Support initial key registration, normal rotation, lost-key recovery and emergency revocation.
- Make revocation effective for every new verification decision after the Registry commits it.
- Preserve owner control of private keys and runtime.
- Keep the profile interoperable across independently hosted agents.

### 3.2 Non-goals

- Replacing owner OIDC authentication for Registry management operations.
- Replacing TLS or authenticating the server's TLS certificate.
- Defining authorization to perform a business action. A valid signature proves the calling agent identity and request integrity; the receiver still applies agent status, permissions, business rules and policy.
- Defining AP2 payment authorization, x402 payment execution, wallet custody or spending policy.
- Requiring Google Agent Identity, GKE, Cloud Run or any specific hosting provider.
- Signing HTTP responses in v1.
- Defining a general-purpose multi-key, multi-tenant signing service.
- Changing Feature 001's permanent deactivation semantics.

## 4. Trust and identity model

| Element | Authority | Purpose | Must not be confused with |
|---|---|---|---|
| Owner principal | OIDC provider, validated by Registry | Authorizes owner management actions | Agent identity |
| AEN Agent ID | AEN Registry | Stable canonical network identity | Runtime or cloud identity |
| Signing key pair | Generated and controlled by owner | Signs/verifies AEN HTTP requests | Owner login credential |
| Public-key binding | AEN Registry | Associates key ID/public key with Agent ID | Proof that a workload is running in Google Cloud |
| Google Agent Identity | Google, when configured | Additional workload identity evidence | AEN-Signature or canonical Agent ID |
| TLS certificate | Certificate authority / hosting owner | Transport confidentiality and server endpoint authentication | Agent request signature |

### 4.1 Sender identity

The receiver derives the authenticated caller Agent ID from the Registry's active key binding. It must not trust an unsigned caller-supplied Agent ID header or JSON-RPC body field as the source of identity.

The signature's `keyid` identifies the public key record to resolve. The Registry response supplies the canonical Agent ID associated with that key.

### 4.2 Owner credentials

Owner OIDC credentials are used only for owner-authorized Registry operations such as key registration, rotation, recovery and revocation. They are never forwarded to counterpart agents and are never used as A2A bearer credentials.

### 4.3 Google workload identity

When an agent is mapped to Google Agent Identity, the receiver may validate the Google-issued workload identity as an additional signal and compare the verified subject with the Registry's approved mapping. A valid Google token alone never satisfies the AEN-Signature requirement.

## 5. Cryptographic profile

### 5.1 Standards

- RFC 9421 — HTTP Message Signatures.
- RFC 9530 — Digest Fields, using `Content-Digest` for HTTP message content integrity.
- RFC 8032 — Ed25519, if the proposed v1 algorithm is accepted.

### 5.2 Algorithm

**PROPOSED:** Use `ed25519` as the sole v1 signing algorithm.

Rationale:
- It is explicitly defined in RFC 9421's HTTP Signature Algorithms registry.
- It has compact public keys and signatures.
- It avoids ECDSA signature encoding differences.
- It is supported by modern Node.js cryptographic APIs and common key-management tooling.

The receiver must reject algorithms outside the v1 allowlist. Algorithm agility must be introduced through an explicit profile revision, not through accepting arbitrary sender-selected algorithms.

**OPEN:** Confirm Ed25519 compatibility with the intended owner-side key storage options and any future hardware-backed signing requirements before locking the algorithm.

### 5.3 Signature metadata

Each request signature must include RFC 9421 signature parameters:

- `created`
- `expires`
- `nonce`
- `keyid`
- `alg`
- `tag`

**PROPOSED v1 tag:** `aen-a2a-v1`.

The exact `keyid` syntax and relationship to the AEN Agent ID must follow the existing D-056 discovery/wire contract. This document does not redefine that syntax.

### 5.4 Covered HTTP components

For the A2A HTTP+JSON binding, the v1 signature profile must cover at least:

- `@method`
- `@target-uri`
- `content-type`
- `content-digest`
- `a2a-version`, when present
- `a2a-extensions`, when present

The signature must cover every protocol header that can materially change request interpretation. The exact component list is a fixed profile contract; senders cannot weaken it per request.

The `Content-Digest` value is computed over the exact HTTP message content bytes, before JSON parsing, and is itself covered by the HTTP Message Signature. The receiver recomputes and compares the digest before handing the body to the A2A handler.

The `Authorization` field is not included in the covered-component list because it carries the authentication scheme/signature envelope and would create circularity. It must nevertheless be parsed strictly and bound to the expected AEN-Signature profile.

### 5.5 Authorization scheme and signature fields

The AEN authentication scheme is named `AEN-Signature`. Scheme matching is case-insensitive.

The exact relationship between the `Authorization: AEN-Signature` scheme and RFC 9421's `Signature-Input` / `Signature` fields must remain consistent with D-056. This specification requires:

- exactly one Authorization field value;
- exactly one applicable signature label;
- no duplicate or ambiguous signature metadata;
- rejection of malformed, unsupported or conflicting values;
- rejection of duplicate Authorization fields at the HTTP ingress boundary, before a framework or proxy can silently combine them.

The receiver must not fall back to Bearer authentication when AEN-Signature is required.

## 6. Time bounds and replay protection

### 6.1 Signature lifetime

**PROPOSED:** A signed request has a maximum validity window of 60 seconds. The receiver applies a bounded clock-skew allowance. Exact skew and expiry boundary values are **OPEN** and must be pinned in the implementation plan and tests.

A receiver rejects a signature when:
- `created` is missing or too far in the future;
- `expires` is missing, elapsed or beyond the permitted maximum lifetime;
- `expires <= created`;
- the request's timestamp parameters are malformed.

### 6.2 Nonce

Every signed request carries a cryptographically random, single-use nonce. The receiver records successful nonce use under a unique key derived from:

`(callerAgentId, keyId, nonce)`

The nonce must be consumed atomically before any state-changing A2A operation is executed. A repeated nonce is rejected.

### 6.3 Replay-store requirements

The replay store must:
- provide atomic insert-if-absent semantics;
- retain a nonce at least until the signature can no longer be accepted, including clock-skew allowance;
- avoid storing signature secrets or request bodies;
- be safe under concurrent duplicate requests.

**OPEN:** The initial single-instance demo can use the agent's existing durable local store if it provides the required atomic uniqueness. Multiple replicas of the same logical agent require shared replay state or another design that guarantees cross-replica replay rejection. A process-local in-memory cache is insufficient.

### 6.4 Idempotency is separate

HTTP signature replay protection and A2A business idempotency solve different problems. A fresh signature with a new nonce can carry a repeated A2A message ID; existing Feature 002/003 message-id and idempotency rules continue to apply unchanged.

## 7. Registry key lifecycle

### 7.1 Invariants

- Exactly one key may be ACTIVE for an Agent ID.
- A key belongs to exactly one Agent ID.
- A key ID is immutable and never reassigned.
- Private key material is never sent to or stored by the Registry.
- Only an authenticated owner of the agent may initiate key lifecycle operations.
- Initial registration and normal rotation require PoP.
- Recovery requires owner authentication and fresh DNS TXT proof for the already-verified origin.
- A revoked key can never become active again.
- A deactivated agent cannot authenticate, regardless of key status.
- Registry key state is authoritative for verification.

### 7.2 Proposed key record

The active key store may contain:

| Field | Purpose |
|---|---|
| `key_id` | Opaque immutable identifier used by RFC 9421 `keyid` |
| `agent_id` | Canonical AEN Agent ID |
| `algorithm` | Allowlisted signature algorithm |
| `public_key_jwk` | Public key material only |
| `public_key_thumbprint` | Stable fingerprint for audit and comparison |
| `status` | `ACTIVE` or `REVOKED` |
| `created_at` | Registration time |
| `revoked_at` | Revocation time, when applicable |
| `revocation_reason` | Bounded enum, never free-form secret-bearing text |

No private key, seed, recovery secret or owner token is stored in this record.

**OPEN:** Whether revoked public-key records are retained in the key table or moved to a separate restricted audit store must be reconciled with Feature 001's tombstone and audit-retention rules. The deactivated Agent tombstone must remain exactly as defined by D-010.

### 7.3 Initial key registration

Proposed flow:

1. Owner authenticates using the existing Registry owner-authentication mechanism.
2. Owner requests a key-registration challenge for an agent they own.
3. Registry returns a one-time, short-lived challenge bound to the Agent ID, owner principal, operation and candidate key-registration intent.
4. Owner generates the key pair locally and retains the private key.
5. Owner submits the public key and a PoP signed by the candidate private key over the challenge and registration request.
6. Registry validates owner ownership, challenge freshness/one-time use, allowed algorithm and PoP.
7. Registry atomically creates the ACTIVE key binding, provided the agent is eligible and no active key already exists.
8. Registry returns the key ID and public metadata. The private key remains with the owner.

**OPEN:** Challenge lifetime, challenge encoding and exact PoP signature-base construction must be specified in the API contract. The challenge must be domain-separated by operation and Agent ID to prevent cross-agent or cross-operation reuse.

### 7.4 Normal rotation

Proposed flow:

1. Owner authenticates.
2. Owner requests a rotation challenge.
3. Owner creates a new key pair locally.
4. Owner proves possession of the new private key.
5. Owner submits the new public key and expected current key ID.
6. Registry validates the challenge, PoP and expected-current-key precondition.
7. In one database transaction, Registry revokes the old key and activates the new key.
8. There is no overlap period. At commit, only the new key is ACTIVE.

A compare-and-swap precondition prevents concurrent rotations from silently replacing a newer key.

### 7.5 Lost-key recovery

Recovery is used when the owner cannot prove possession of the current private key.

Required proofs:
1. Valid owner authentication for the existing owner principal.
2. Fresh DNS TXT proof at the agent's already-verified origin.
3. Proof of possession of the replacement private key.

Recovery must:
- use a distinct, purpose-bound, one-time DNS challenge;
- leave the canonical Agent ID unchanged;
- leave the agent lifecycle unchanged;
- avoid changing the verified origin or Agent Card;
- revoke the old key and activate the replacement atomically;
- invalidate the recovery challenge after success or expiry.

The recovery TXT challenge must reuse the Registry's reviewed DNS verification and hostname/SSRF safety principles, but must not reuse an activation challenge or alter Feature 001's existing registration challenge semantics.

**PROPOSED:** Use the existing Feature 001 challenge lifetime as the initial recovery lifetime, subject to explicit confirmation in the API contract.

### 7.6 Emergency revocation

An authenticated owner may revoke the active key immediately. If a replacement key is available, the operation may combine revocation and replacement. If the private key is lost or suspected compromised, the owner uses the recovery path to establish a replacement.

After revocation commits:
- Registry key resolution returns the key as revoked/inactive;
- receivers reject requests signed by it;
- the old key cannot be reactivated;
- no grace period is permitted in v1.

### 7.7 Agent deactivation

When Feature 001 permanently deactivates an agent:
- all its active signing keys become unusable immediately;
- public key resolution for the agent must report inactive/deactivated;
- the existing permanent tombstone rules remain unchanged;
- no new Agent lifecycle state is introduced.

The exact retention/deletion behavior for key records must respect D-010 and D-018 and is an open data-model detail.

## 8. Immediate revocation semantics

“Immediate” means:

> Any request whose key-validity decision begins after the Registry has committed revocation must be rejected.

To provide this guarantee in v1, a receiver must obtain an authoritative current key status for every incoming signed request. A cached ACTIVE key result cannot be used to accept a request after a revocation may have occurred.

**PROPOSED v1 behavior:**
- Public key resolution is an online Registry lookup for each request.
- Responses containing key status use non-cacheable HTTP semantics.
- A receiver fails closed if the Registry cannot be reached or cannot establish the key's current status.
- The receiver verifies the signature only against the key returned as ACTIVE and bound to the resolved Agent ID.
- Requests already authenticated before the revocation commit may finish; revocation cannot retroactively undo an operation already authorized or committed.

This provides strong revocation semantics at the cost of Registry availability and per-request latency. A future signed revocation feed or short-lived cached status would change the guarantee and requires a separate decision.

## 9. Proposed Registry API surface

These are proposed additive routes, not an approved final OpenAPI contract:

| Method | Route | Purpose |
|---|---|---|
| POST | `/v1/agents/{agentId}/signing-keys/challenges` | Create initial-registration or rotation challenge |
| POST | `/v1/agents/{agentId}/signing-keys` | Register first key with PoP |
| POST | `/v1/agents/{agentId}/signing-keys/rotations` | Atomically replace current key |
| POST | `/v1/agents/{agentId}/signing-keys/recovery-challenges` | Start owner + DNS TXT recovery |
| POST | `/v1/agents/{agentId}/signing-keys/recoveries` | Recover and replace key with PoP |
| DELETE | `/v1/agents/{agentId}/signing-keys/{keyId}` | Owner-triggered emergency revocation |
| GET | `/v1/signing-keys/{keyId}` | Public authoritative key and status resolution |

All owner routes require the existing owner authentication, derive ownership from the validated principal and preserve Feature 001's uniform non-owner response behavior. Public resolution exposes only public key metadata and current status.

The API must define idempotency, challenge consumption, rate limits, error codes, concurrent rotation behavior, and cache headers before implementation.

## 10. Receiver verification algorithm

For each incoming A2A HTTP request requiring AEN-Signature:

1. Enforce HTTPS for remote production requests.
2. At the HTTP ingress boundary, reject duplicate `Authorization` fields and ambiguous duplicate signature fields.
3. Parse the AEN-Signature scheme case-insensitively; reject unsupported authentication schemes and malformed signature metadata.
4. Require the exact v1 signature label, tag, algorithm and required parameters.
5. Validate `created`, `expires` and nonce shape/time bounds.
6. Resolve `keyid` through the authoritative Registry endpoint.
7. Require the returned key to be ACTIVE and the associated agent to be ACTIVE.
8. Validate the public-key algorithm and key material against the v1 allowlist.
9. Recompute and validate RFC 9530 `Content-Digest` over the raw request body.
10. Reconstruct the RFC 9421 signature base using the fixed AEN component profile.
11. Verify the cryptographic signature.
12. Atomically consume the replay nonce. Reject if already present.
13. Pass the Registry-derived caller Agent ID into the A2A authorization and business layers.
14. Apply existing Feature 002/003 caller-status, negotiation, order and idempotency checks.
15. Record a bounded security outcome event without logging tokens, signatures, private material or request bodies.

Any failure before step 13 prevents the request from reaching state-changing business logic.

## 11. Error behavior

The implementation must use stable, non-secret-revealing errors. Exact HTTP status and response mapping must be aligned with the existing Feature 002 contract.

Required distinguishable internal reasons include:

- missing or unsupported AEN-Signature;
- duplicate Authorization or signature fields;
- malformed signature metadata;
- unsupported algorithm or profile tag;
- unknown key ID;
- revoked key;
- inactive/deactivated agent;
- key-to-Agent-ID binding mismatch;
- expired or not-yet-valid signature;
- invalid content digest;
- invalid signature;
- replayed nonce;
- Registry unavailable / authoritative status unavailable.

Externally returned messages must not reveal whether a non-existent Agent ID or key exists when doing so would create an enumeration oracle. Operational logs may use bounded reason codes.

## 12. Security and abuse cases

The design and tests must cover at least:

- forged signature;
- request body modified after signing;
- method, path, query or authority changed after signing;
- unsigned protocol header changed;
- replay of an otherwise valid request;
- concurrent duplicate nonce submissions;
- duplicate Authorization headers;
- duplicate Signature-Input or Signature fields;
- case variation of AEN-Signature scheme;
- unknown, revoked or wrong-agent key ID;
- key rotation racing with another rotation;
- recovery challenge replay or expiry;
- recovery attempted by a different owner;
- DNS TXT proof at a different origin;
- agent deactivation racing with key use;
- Registry outage during key resolution;
- stale intermediary/proxy behavior;
- clock skew and timestamp boundary conditions;
- replay-cache loss or multi-replica inconsistency.

## 13. Observability and secret handling

Record security outcomes with bounded fields such as:
- caller Agent ID after successful resolution;
- key ID;
- operation category;
- result code;
- timestamp;
- truth label where relevant.

Never record:
- private keys or seed material;
- owner OIDC tokens;
- complete Authorization values;
- signature bytes or PoP payloads;
- DNS TXT challenge values;
- raw request bodies;
- unbounded external error text.

Key lifecycle events should be append-only and separate from Feature 001's existing lifecycle events unless an additive audit contract is explicitly approved. The existing D-018 allowlist must not be silently expanded.

## 14. Acceptance criteria

- **AC-01:** An authenticated owner can register one public key for an owned eligible agent using PoP.
- **AC-02:** A caller cannot register a key for an agent it does not own.
- **AC-03:** A second active key cannot be registered for the same Agent ID.
- **AC-04:** A receiver accepts a valid request signed by the active bound key.
- **AC-05:** A receiver derives the caller Agent ID from Registry key resolution, not from an untrusted request field.
- **AC-06:** Any modification to a covered HTTP component or request content causes verification failure.
- **AC-07:** An expired, future-dated or malformed signature is rejected.
- **AC-08:** A replayed nonce is rejected, including concurrent duplicate submissions.
- **AC-09:** Duplicate Authorization headers are rejected before business handling.
- **AC-10:** AEN-Signature scheme matching is case-insensitive.
- **AC-11:** Normal rotation atomically replaces the old key; no two keys are simultaneously ACTIVE.
- **AC-12:** Lost-key recovery requires both owner authentication and DNS TXT proof for the existing verified origin, plus PoP of the replacement key.
- **AC-13:** Revocation is effective for every new key-validity decision after the Registry commit.
- **AC-14:** Registry unavailability causes fail-closed behavior for requests requiring current key status.
- **AC-15:** Permanent agent deactivation makes all its keys unusable without adding a new lifecycle state.
- **AC-16:** No private key, owner token, challenge secret or signature material is written to logs or ordinary records.
- **AC-17:** Existing Feature 001–003 business contracts and behavior remain unchanged except for separately approved additive security contracts.
- **AC-18:** Google Agent Identity is not required for an otherwise valid AEN-Signature request.

## 15. Open decisions and validation

| ID | Classification | Question | Proposed next step |
|---|---|---|---|
| O-01 | Decision required | Confirm Ed25519 as the sole v1 algorithm | Check Node.js, owner key storage and intended KMS options |
| O-02 | Decision required | Final key ID syntax and exact AEN-Signature wire representation | Reconcile with D-056 and D-057 |
| O-03 | Decision required | Signature max age, clock skew and challenge TTL | Select values and pin boundary tests |
| O-04 | Decision required | Exact fixed covered-component list for A2A HTTP+JSON | Validate through TLS proxy and HTTP/2 test cases |
| O-05 | Decision required | Registry key record retention and separate audit model | Reconcile D-010/D-018 tombstone and retention constraints |
| O-06 | Decision required | Replay-store behavior for multiple replicas | Define single-instance v1 constraint or shared atomic store |
| O-07 | Decision required | Public key resolution response schema and cache directives | Additive Registry OpenAPI contract |
| O-08 | External validation | HTTP library/proxy preserves duplicate-header detection and raw body bytes | Integration test at the actual ingress |
| O-09 | External validation | RFC 9421 implementation interoperability | Cross-language signer/verifier test vectors |
| O-10 | External validation | Google Agent Identity subject mapping | Separate GKE one-Pod proof; not a prerequisite for baseline signature validation |

## 16. Implementation sequence after specification approval

1. Close O-01 through O-07 and align the wire contract with D-056–D-058.
2. Add the additive Registry data model and API contract.
3. Implement PoP, one-active-key enforcement, rotation, recovery and revocation.
4. Implement a shared AEN-Signature verification library/profile.
5. Integrate the verifier into the A2A receiver before Feature 002 business handling.
6. Add replay protection and security audit outcomes.
7. Run unit, integration, concurrency, negative-security and cross-language interoperability tests.
8. Remove the D-036 local token issuer from the external-agent trust path only after the signed-request path is verified.
9. Keep Google Agent Identity mapping as a separate optional workload-identity integration.

No implementation task is authorized by this draft.

## 17. References

- RFC 9421 — HTTP Message Signatures: https://www.rfc-editor.org/rfc/rfc9421
- RFC 9530 — Digest Fields: https://www.rfc-editor.org/rfc/rfc9530
- RFC 8032 — Edwards-Curve Digital Signature Algorithm (EdDSA): https://www.rfc-editor.org/rfc/rfc8032
- A2A v1.0.1 specification and Agent Card security schemes: https://a2a-protocol.org/v1.0.1/specification/
- Existing AEN Feature 001: `specs/001-agent-registration-discovery/`
- Existing AEN Feature 002: `specs/002-a2a-agent-interaction-negotiation/`
- Existing AEN architecture decisions: `docs/decisions/ARCHITECTURE_DECISIONS.md`
