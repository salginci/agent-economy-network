# D-055 Technical Specification — Direct Signed A2A Requests

**Status:** Revised draft — not an implementation baseline  
**Decision basis:** Approved D-055 direction, owner-approved Signing Key Lifecycle v1, and owner decisions H-05/H-07 from the second security review; D-054–D-058 reconciliation is required  
**Scope:** AEN direct agent-to-agent HTTP request authentication  
**Implementation status:** Not implemented by this document  
**Last updated:** 2026-12-24

> This document elaborates the approved D-055 direction into a reviewable technical specification. It does not authorize implementation, deployment, paid infrastructure, or changes to Features 001–003. Items marked **PROPOSED** or **OPEN** require validation or a separate owner decision. The current Git branch does not contain the D-053–D-058 decision records or the latest Feature 004 working changes reviewed by Claude. Therefore this revision records the review findings and approved lifecycle rule, but remains blocked from implementation-baseline status until it is reconciled against those authoritative project changes.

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
9. Initial key registration requires owner authentication and Proof of Possession (PoP) of the proposed private key.
10. Normal key rotation requires owner authentication, a signature/PoP from the currently active private key, and PoP of the replacement private key.
11. **H-05 — APPROVED:** Recovery requires owner authentication, fresh DNS TXT proof for the agent's already-verified origin, and PoP of the replacement private key. These three proofs alone determine recovery eligibility; the Registry does not require the owner to prove that the current key is unavailable.
12. Emergency revocation requires owner authentication and takes effect immediately at the Registry authority boundary.
13. Exactly one key may be ACTIVE per Agent ID. Rotation and recovery revoke the previous key and activate the replacement in one atomic transaction, with no overlap.
14. Receivers must not accept a key based on stale cached active-key state.
15. **H-07 — APPROVED:** Key-resolution rate limiting uses a separate policy and budget from general Registry discovery. Concrete thresholds, concurrency controls, trusted client-address handling and measurable acceptance criteria must be specified and validated before implementation.

The following existing project constraints remain in force:

- The canonical AEN Agent ID is stable and independent of hosting provider, runtime, endpoint, wallet and external identity.
- Owner authentication is distinct from agent-to-agent authentication.
- Owner identity is derived from the validated authentication principal (`iss`, `sub`); a caller-supplied owner identifier is never proof of ownership.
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

The sender MUST include its claimed caller Agent ID in a covered component. The receiver resolves the active key using that claimed caller Agent ID (the D-054 lookup direction), then verifies that the returned key record's immutable `keyid`, Agent ID, key algorithm and active status all match the signed request. The Registry-derived Agent ID—not an unsigned request field—is passed to business authorization.

The request MUST also carry a covered target Agent ID. The receiver compares it with its own configured canonical AEN Agent ID and rejects a mismatch before business dispatch. The target identity is never inferred from an untrusted `Host` or `Forwarded` header.

The signed `@target-uri` MUST be reconstructed from the receiver's configured, Registry-verified origin and the fixed A2A JSON-RPC path. The receiver MUST NOT build its verification target from the request's untrusted authority headers.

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

**OPEN — owner decision required:** Select the sole v1 signing algorithm. The existing A2A signed-request experiment used `ecdsa-p256-sha256`; the draft previously proposed Ed25519, which would require renewed interoperability validation. Claude's review recommends using the algorithm with existing interoperability evidence unless there is a concrete requirement for Ed25519.

Whichever algorithm is selected, the receiver MUST derive the expected algorithm from the Registry-bound public key and reject any `alg` parameter that differs. The receiver MUST reject algorithms outside the single v1 allowlist. Algorithm agility requires an explicit profile revision; senders cannot select arbitrary algorithms per request.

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

For the A2A JSON-RPC HTTP binding, the v1 signature profile MUST cover:

- `@method`
- `@target-uri`
- `authorization` (the received scheme value; the signature proof itself is carried separately in RFC 9421 signature fields)
- `content-type`
- `content-digest`
- `a2a-version`
- `a2a-extensions`
- the AEN caller Agent ID component
- the AEN target Agent ID component
- any configured workload-identity assertion header when that optional profile is enabled

The caller and target Agent ID component names, the exact extension URI, signature label, `keyid` syntax, and complete component ordering MUST be fixed by the reconciled D-056 wire contract before implementation. This draft intentionally does not invent those identifiers. Every component above is mandatory for the baseline profile; senders cannot weaken coverage per request. The endpoint binding is JSON-RPC at the fixed `/a2a/jsonrpc` path. All A2A JSON-RPC operations sent over this endpoint, including `SendMessage`, `GetTask` and `CancelTask`, require signing.

The `Content-Digest` value is computed over the exact HTTP message content bytes, before JSON parsing, and is itself covered by the HTTP Message Signature. The receiver recomputes and compares the digest before handing the body to the A2A handler.

The `Authorization` field contains only the authentication scheme, while the cryptographic proof is carried in the RFC 9421 `Signature-Input` and `Signature` fields. There is no circular dependency in covering the received `Authorization` value. The receiver MUST verify the exact received scheme value as part of the signature base and MUST parse it strictly.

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
- Initial registration is permitted only when the Agent ID has never had a signing-key record. If any key record exists, a replacement must use normal rotation or lost-key recovery; revocation must never reopen the first-registration path.
- A key belongs to exactly one Agent ID.
- A public-key thumbprint is globally unique across all current and historical key records; a revoked or compromised public key cannot be re-registered under another key ID or Agent ID.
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

**REQUIRED:** Every key record, including revoked and compromised keys, must remain in durable historical storage permanently. Moving records to a separate restricted audit store is permitted only if uniqueness checks and first-registration eligibility checks cover that store atomically. The deactivated Agent tombstone remains exactly as defined by D-010.

### 7.3 Initial key registration

Proposed flow:

1. Owner authenticates using the existing Registry owner-authentication mechanism.
2. Owner requests a key-registration challenge for an agent they own.
3. Registry returns a one-time, short-lived challenge bound to the Agent ID, owner principal, operation and candidate key-registration intent.
4. Owner generates the key pair locally and retains the private key.
5. Owner submits the public key and a PoP signed by the candidate private key over the challenge and registration request.
6. Registry validates owner ownership, challenge freshness/one-time use, allowed algorithm and PoP.
7. Registry atomically creates the ACTIVE key binding only if the Agent ID has no current or historical signing-key record and the agent is eligible. Existing revoked-key history makes this initial-registration operation ineligible; use the recovery operation instead.
8. Registry returns the key ID and public metadata. The private key remains with the owner.

**OPEN:** Challenge lifetime, challenge encoding and exact PoP signature-base construction must be specified in the API contract. The challenge must be domain-separated by operation and Agent ID to prevent cross-agent or cross-operation reuse.

### 7.4 Normal rotation — APPROVED

Normal rotation is available only while the owner can prove possession of the currently ACTIVE private key.

Required proofs:
1. Valid owner authentication for the existing owner principal.
2. A signature/PoP by the currently ACTIVE private key over a one-time, operation-bound Registry challenge and the rotation request.
3. PoP by the replacement private key over the same transaction context, with distinct domain separation for the replacement-key proof.

Flow:
1. Owner authenticates and requests a rotation challenge for the Agent ID and expected current key ID.
2. Owner generates the replacement key pair locally.
3. Owner signs the rotation authorization with the current private key and proves possession of the replacement private key.
4. Registry verifies owner ownership, challenge freshness and one-time use, current-key signature, replacement-key PoP, key algorithm, and expected-current-key precondition.
5. In one database transaction, Registry revokes the old key, inserts/activates the replacement key, consumes the challenge, and appends the key lifecycle event.
6. At transaction commit, only the replacement key is ACTIVE. There is no overlap or grace period.

A compare-and-swap precondition prevents concurrent rotations from silently replacing a newer key. An owner token alone MUST NOT authorize normal rotation.

### 7.5 Lost-key recovery

Recovery is used when the owner cannot safely use or prove possession of the current private key, including a lost, destroyed or suspected-compromised key. A suspected-compromised key MUST NOT use normal rotation merely because the owner still has a copy; the owner must revoke it and use the DNS-protected recovery path.

Required proofs:
1. Valid owner authentication for the existing owner principal.
2. Fresh DNS TXT proof at the agent's already-verified origin.
3. Proof of possession of the replacement private key.

Recovery must:
- require a distinct, purpose-bound, one-time DNS challenge at the existing verified origin;
- leave the canonical Agent ID, verified origin, Agent Card and agent lifecycle unchanged;
- require PoP of the replacement private key;
- revoke the old key and activate the replacement atomically;
- invalidate the recovery challenge after success, expiry, origin change, owner change or agent deactivation;
- recheck owner, agent ACTIVE status, verified origin and expected key state at the final commit boundary.

An owner token alone MUST NOT authorize lost-key recovery. The Registry accepts recovery when, and only when, all three required proofs validate. The presence of an ACTIVE key does not by itself prevent recovery. This supports recovery after loss, suspected compromise, or another circumstance in which the owner elects the DNS-protected recovery path. Eligibility is determined by the proofs, not by an unverifiable assertion about current-key availability.

The recovery TXT challenge must reuse the Registry's reviewed DNS verification and hostname/SSRF safety principles, but must not reuse an activation challenge or alter Feature 001's existing registration challenge semantics.

**PROPOSED:** Use the existing Feature 001 challenge lifetime as the initial recovery lifetime, subject to explicit confirmation in the API contract.

### 7.6 Emergency revocation

An authenticated owner may revoke the active key immediately without proving possession of that key. Emergency revocation is a denial-of-use operation, not a key replacement operation. If a replacement is required and the current private key remains available, use normal rotation. If the current private key is unavailable, use lost-key recovery. A revoke operation MUST NOT silently create or activate a replacement key.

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

> A request is rejected if the authoritative Registry database read that would authorize it starts after the revocation transaction commits. A request authorized by an earlier read may finish within a bounded in-flight processing window; revocation cannot retroactively undo an operation already authorized or committed.

To provide this guarantee in v1, every incoming signed request requires an uncached authoritative read from the Registry primary database. Read replicas, CDN/proxy caches, receiver caches, negative-result caches and coalesced/in-flight shared lookups are prohibited for authorization decisions. Key and Agent ACTIVE state MUST be read together in one authoritative database statement. The Registry fails closed on timeout or an unknown result. The implementation MUST state a maximum lookup-to-business-commit window; an earlier successful read may still be in flight when revocation commits.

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

1. Enforce ingress header-size, body-size and transport framing limits; reject duplicate security-sensitive fields using the raw/distinct header representation before framework normalization.
2. Check the required A2A extension activation contract. If the required security extension is absent, return the D-056-defined `-32008` response with the prescribed discovery headers before authentication. Any body parsing at this stage is limited to the minimum non-mutating extraction required by that contract; no business side effects or persistence are allowed.
3. Parse the received Authorization scheme case-insensitively and require `AEN-Signature`; reject Bearer fallback when the receiver is in signed mode.
4. Parse RFC 9421 metadata strictly; require the exact profile tag, signature label, mandatory components and parameters. Reject duplicate/unknown components and parameters.
5. Validate `created`, `expires`, nonce shape and permitted time bounds.
6. Validate the signed target Agent ID against the receiver's configured canonical Agent ID. Reconstruct the target URI from configured origin plus fixed `/a2a/jsonrpc`; do not trust Host or Forwarded.
7. Validate RFC 9530 `Content-Digest` over the exact raw body bytes before JSON decoding. Decode once using fatal UTF-8 after digest verification.
8. Apply receiver-side per-source and concurrency limits before any Registry key lookup.
9. Resolve the claimed caller Agent ID's active key from the Registry primary using one authoritative read that returns Agent status and key status together. Do not resolve by keyid alone.
10. Require the returned Agent ID, immutable key ID, registered algorithm, key status and Agent status to match the signed request. Require `alg` to match the registered key algorithm.
11. Reconstruct the RFC 9421 signature base from the fixed profile and verify the signature.
12. Validate the optional workload-identity assertion only where an explicit mapping/profile is configured; its required/optional failure behavior remains an open owner decision.
13. Atomically insert the nonce into durable replay storage. A duplicate is rejected. The nonce is consumed only after cryptographic verification.
14. Dispatch using only the Registry-derived caller Agent ID and the verified target identity.
15. Apply existing Feature 002/003 caller-status, negotiation, order and idempotency checks.
16. Record a bounded security outcome event without logging tokens, signatures, private material or request bodies.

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
- **AC-11:** Normal rotation requires owner authentication, a valid signature by the currently ACTIVE private key, and PoP of the replacement key; it atomically replaces the old key with no overlap.
- **AC-12:** Lost-key recovery requires owner authentication, fresh DNS TXT proof for the existing verified origin, and PoP of the replacement key. An owner token alone is insufficient.
- **AC-13:** Revocation is effective for every new key-validity decision after the Registry commit.
- **AC-14:** Registry unavailability causes fail-closed behavior for requests requiring current key status.
- **AC-15:** Permanent agent deactivation makes all its keys unusable without adding a new lifecycle state.
- **AC-16:** No private key, owner token, challenge secret or signature material is written to logs or ordinary records.
- **AC-17:** Existing Feature 001–003 business contracts and behavior remain unchanged except for separately approved additive security contracts.
- **AC-18:** Google Agent Identity is not required for an otherwise valid AEN-Signature request.
- **AC-19:** A request signed for target Agent B is rejected by Agent A, including when Host or Forwarded is forged.
- **AC-20:** Key resolution uses the signed caller Agent ID and verifies the returned Agent ID, key ID and registered algorithm as one binding.
- **AC-21:** A revoked public key cannot be registered again under a new key ID or bound to another Agent ID.
- **AC-22:** A public JWK containing private material (for example `d`) or unsupported key members is rejected and never logged.
- **AC-23:** Replay protection survives receiver process restart; replay records are durable and atomic.
- **AC-24:** Every transport attempt is freshly signed with a new nonce; retries retain the same A2A messageId and body. A lost response remains unconfirmed rather than being converted into a false refusal.
- **AC-25:** A missing required security extension returns the D-056-defined `-32008` response and discovery headers before authentication, with no state change; invalid signatures return the D-056-defined 401 response and headers.
- **AC-26:** Each receiver has one configured authentication mode; the mode is not selected per request and there is no Bearer fallback in signed mode.
- **AC-27:** The sender fetches and validates the recipient's live Agent Card before every outgoing signed A2A message, according to the reconciled D-058 requirement; failure prevents sending.
- **AC-28:** Unauthenticated random key/Agent identifiers cannot exhaust the Registry lookup budget or deny service to valid callers.
- **AC-29:** Deactivation racing with rotation or recovery leaves no active key or open usable challenge for the deactivated Agent.
- **AC-30:** Recovery fails if owner, verified origin, Agent status or expected key state changes after challenge issuance and before commit.
- **AC-31:** RFC 9421 published examples and an independent implementation verify the final fixed wire profile.

## 15. Open decisions and validation

| ID | Classification | Question | Proposed next step |
|---|---|---|---|
| O-01 | Owner decision required | Select the sole v1 algorithm | Prefer the already-tested `ecdsa-p256-sha256` unless a documented requirement justifies Ed25519 and a fresh interop run |
| O-02 | Owner decision required | Final key ID syntax, signature label, extension URI, header names and exact AEN-Signature wire representation | Reconcile with D-054–D-057; include a complete signature base and test vectors |
| O-03 | Owner decision required | Signature max age, clock skew and challenge TTL | Pin values and boundary tests; Claude reports 60 s max lifetime and 5 s skew as tested in the experiment, but this still needs confirmation against the authoritative experiment |
| O-04 | Specification required | Exact fixed covered-component list and canonical target construction | Include caller/target identity, Authorization, required A2A headers; validate through TLS proxy and HTTP/2 |
| O-05 | Specification required | Physical location and access controls for permanent key history | Preserve permanent history and global uniqueness across active and historical storage; reconcile D-010/D-018 |
| O-06 | Owner decision required | Replay-store topology | Decide single receiver instance per Agent ID in v1 or shared atomic replay storage; persistence across restart is mandatory either way |
| O-07 | Specification required | Public key resolution response schema and cache directives | Additive Registry OpenAPI contract; primary DB only, no cache or replica reads |
| O-08 | External validation | HTTP library/proxy preserves duplicate-header detection and raw body bytes | Integration test at the actual ingress; reject duplicates before normalization |
| O-09 | External validation | RFC 9421 implementation interoperability | Cross-language signer/verifier test vectors and TLS proxy run |
| O-10 | Owner decision required | Google Agent Identity failure/mapping semantics and mapping store | Keep OD-10–OD-12 open; do not assume an approved Registry mapping |
| O-11 | Specification required | Challenge expiry, attempt limits and commit-time rechecks | Define bounded challenge lifetime, attempt limits, idempotency and atomic commit-time checks; recovery eligibility is governed by the three approved proofs |
| O-12 | Owner decision required | Origin-change behavior for an already registered key | Decide whether changing verified origin retains or revokes the active key |
| O-13 | Specification required | Key uniqueness, immutable records, PoP format and transaction boundaries | Enforce globally unique public-key thumbprints/key IDs; domain-separated PoP; lock Agent row and commit key/challenge/event changes atomically |
| O-14 | Specification required | Key-resolution abuse limits and error mapping | Define a separate key-resolution budget independent of discovery, trusted proxy/client-address handling, concurrency controls and measurable acceptance criteria; preserve D-056 response contract |
| O-15 | Specification required | Authentication cutover and retry semantics | One auth mode per receiver; no per-request fallback; fresh signature/nonce per transport attempt while retaining messageId/body; reconcile unconfirmed outcomes |
| O-16 | External validation | Registry revocation consistency under failover | Verify primary-read semantics and document asynchronous standby rollback risk; state bounded in-flight authorization window |

## 16. Implementation sequence after specification approval

1. Reconcile this draft with the authoritative D-053–D-058 records and the current Feature 004 working tree; resolve any conflicting requirements without changing approved decisions.
2. Close owner decisions O-01–O-03, O-05–O-06, O-10–O-12 and finalize the D-056 wire contract with a complete request, exact signature base and test vectors.
3. Specify the additive Registry data model, constraints, transaction ordering, OpenAPI, challenge/recovery worker behavior and append-only audit events.
4. Specify receiver ingress behavior, target binding, lookup limits, durable replay storage, error mapping, per-attempt signing and auth-mode cutover.
5. Re-run the signed-request interoperability experiment on the final profile, including an independent implementation and TLS proxy.
6. Only after the specification passes independent review, proceed through the normal Spec Kit clarify, plan and analyze stages.
7. Implementation, migration, deployment and removal of D-036 remain separately gated by an explicit owner approval.
8. Keep Google Agent Identity mapping as a separate optional workload-identity integration until OD-10–OD-12 are decided.

No implementation task is authorized by this draft.

## 17. References

- RFC 9421 — HTTP Message Signatures: https://www.rfc-editor.org/rfc/rfc9421
- RFC 9530 — Digest Fields: https://www.rfc-editor.org/rfc/rfc9530
- RFC 8032 — Edwards-Curve Digital Signature Algorithm (EdDSA): https://www.rfc-editor.org/rfc/rfc8032
- A2A v1.0.1 specification and Agent Card security schemes: https://a2a-protocol.org/v1.0.1/specification/
- Existing AEN Feature 001: `specs/001-agent-registration-discovery/`
- Existing AEN Feature 002: `specs/002-a2a-agent-interaction-negotiation/`
- Existing AEN architecture decisions: `docs/decisions/ARCHITECTURE_DECISIONS.md`
