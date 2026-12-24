# D-055 Technical Specification — Direct Signed A2A Requests

**Status:** Third revision — complete proposal, **not yet an implementation baseline** (see §19)  
**Decision basis:** D-053 to D-062; D-055 direction; owner-approved Signing Key Lifecycle v1; owner decisions H-05 and H-07  
**Scope:** AEN direct agent-to-agent HTTP request authentication  
**Implementation status:** Nothing here is implemented  
**Last updated:** 2026-12-24

This document does not authorize implementation, migration, deployment or paid infrastructure.

## 1. How to read this document

| Marker | Meaning |
|---|---|
| **[FACT]** | Verified by reading the repository |
| **[CURRENT]** | What the implementation does today |
| **[APPROVED]** | An owner decision. Not reopened here |
| **[PROPOSED]** | Normative text proposed by this document. It binds only after approval |
| **[ASSUMPTION]** | Relied on, not verified |
| **[OPEN n]** | Unresolved owner decision, listed in §17 |

MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119. Sections 5 to 13 are **[PROPOSED]** unless a line is marked otherwise. They are written completely so that two implementations can be built and compared.

### 1.1 Reconciliation sources and their limits

| Source | State |
|---|---|
| Features 001–003 specifications, contracts and code | On `main` (`1a892b5`) |
| D-053 to D-058; Feature 004 specification; D-058 contract amendments | **Not published.** Read from a local, partly uncommitted working copy of `feature/004-independent-agent-hosting` (HEAD `38859da`) on 2026-12-24. That branch does not exist on the remote |
| Signed-request experiment | `experiments/a2a-signed-requests/`, same local branch |

SHA-256 of the local files read:

- `docs/decisions/ARCHITECTURE_DECISIONS.md`: `850f26cfd4efba7ebb4c3c20bd63307b766f2fd38e1c3ad4a43959e8dab1a453`
- `specs/004-independent-agent-hosting/spec.md`: `ccf396b1509a07150f7438223658f89d0255c3ae993fac727b980dedfd08afd3`
- `specs/002-a2a-agent-interaction-negotiation/contracts/agent-cards.md`: `6af9f17aa910ce0277b6792248e7f8171574ebf9110c1e5edf4c45f7b352316d`

**Reconciliation with Feature 004 is therefore provisional.** A reviewer cannot reproduce it from the remote, and it must be repeated against the published commit.

## 2. Approved decisions **[APPROVED]**

1. Agents authenticate to each other with direct signed HTTP requests under an AEN profile of RFC 9421 (D-054).
2. The Registry binds each public signing key to the canonical AEN Agent ID. The receiver resolves the key by the **claimed Agent ID** and verifies it itself (D-054).
3. The signature covers method, target URI, `Content-Digest`, content type, A2A version, relevant security extension headers and target Agent ID. `created`, `expires`, `nonce`, `keyid` and replay protection are mandatory. The algorithm comes from the registered key, never from the request (D-054).
4. No central token issuer is a mandatory component (D-054).
5. The Agent Card carries a required, versioned AEN extension and an `AEN-Signature` HTTP scheme. A missing required extension gives `-32008`. An activated extension with a missing or invalid signature gives HTTP 401 with `WWW-Authenticate` and `Accept-Signature` (D-056).
6. `AEN-Signature` is compared case-insensitively. Duplicate `Authorization` headers are rejected (D-057).
7. The buyer performs the live card security bootstrap before every outgoing A2A message, without caching cards (D-058).
8. Google Agent Identity is used by Google-hosted agents in the initial demo. It never replaces `AEN-Signature` (D-058).
9. Exactly one key is ACTIVE per Agent ID.
10. Initial registration requires owner authentication and proof of possession (PoP) of the new key.
11. Normal rotation requires owner authentication, a signature by the current ACTIVE key, and PoP of the replacement.
12. **H-05:** recovery is accepted whenever owner authentication, a fresh DNS TXT proof at the existing verified origin, and replacement-key PoP all validate. An existing ACTIVE key does not prevent it. Qualified by item 23: it applies to agents that have signing-key history. Item 24 states the verified-origin condition.
13. Emergency revocation requires owner authentication and has no grace period.
14. Rotation and recovery revoke the old key and activate the new one atomically, without overlap.
15. Private keys stay under owner control and are never stored by the Registry.
16. Deactivated Agent IDs stay deactivated permanently.
17. **H-07:** key-resolution rate limiting has a policy and budget separate from discovery.
18. Receivers never accept a key on the basis of stale cached active-key state.
19. **D-059:** once an agent has signing-key history, changing its verified origin requires authorization signed by its currently ACTIVE key. If that key is lost, the owner first recovers at the existing verified origin and then authorizes the change with the new key. Recovery policy (item 12) is unchanged.
20. **D-060-A:** every new agent registration includes a public signing key and a valid proof of possession; the agent and its first ACTIVE key are created atomically, and nothing is committed if any step fails. No new keyless agent is permitted.
21. **D-060-B:** every origin change is authorized by the current ACTIVE key, including while `PENDING_VERIFICATION` and before first activation. Owner authentication alone is insufficient.
22. **D-060-C:** existing keyless agents are not enrolled and no key is generated for them; they are retired and registered again. No existing agent is changed until the environment inventory and deployment status are verified and the action is separately authorized.
23. **D-061:** an agent that has never had signing-key history is not eligible for signing-key recovery. It is retired and registered again under the registration contract, with a new Agent ID and a new signing key. The test is whether history has ever existed, not whether a key is ACTIVE now.
24. **D-062:** recovery eligibility rests on signing-key history and the availability of a verified origin as the DNS anchor, not on lifecycle status alone. There is no blanket `ACTIVE` requirement. All three proofs are required; an ACTIVE key does not prevent recovery; a revoked key does not remove history; a keyless agent is ineligible in every status.

**Not approved**, although earlier drafts treated some as settled: the registration proof protocol (§7.4); the algorithm; coverage of `Authorization` (D-057 and D-058 leave it open); the extension URI, header names, label, tag and `keyid` format (D-056); validity window and clock tolerance.

## 3. Verified facts and current behaviour

| # | Statement | Evidence |
|---|---|---|
| F-1 | **[CURRENT]** A2A calls use `Authorization: Bearer` JWTs. Refusals are 401, 403 (caller not ACTIVE) and 503 (Registry unavailable) | `services/agents/src/market/auth.ts:106-164` |
| F-2 | **[CURRENT]** Authentication runs before any JSON-RPC processing | `services/agents/src/market/server.ts:34-42` |
| F-3 | **[CURRENT]** The body is parsed as a string, so raw bytes are not retained. Body limit 64 KiB; forwarding headers not trusted | `services/agents/src/shared/http.ts:26-33` |
| F-4 | **[CURRENT]** `-32009` and `-32008` (negotiation extension) are raised after authentication | `services/agents/src/shared/a2a/envelope.ts:71-75` |
| F-5 | **[CURRENT]** The order buyer builds one request and resends the same object; 401, 403 and 503 are treated as definitive refusals | `services/agents/src/personal/order/client.ts:403-452` |
| F-6 | **[CURRENT]** Public reads are limited to 20 per 10 s and 60 per 60 s per socket address, in fixed windows | `services/registry/src/api/rateLimit.ts:29-32`; `api/routes/publicProfile.ts:29-30` |
| F-7 | **[CURRENT]** Changing an agent's origin needs only the owner credential; the agent becomes `PENDING_VERIFICATION` and is re-verified at the **new** origin. D-059 is not implemented | `services/registry/src/domain/agents/changeOrigin.ts:59-129` |
| F-8 | **[CURRENT]** Owner mutations lock the agent row `FOR NO KEY UPDATE` | `services/registry/src/domain/agents/ownedAgent.ts:4,28`; `deactivate.ts:37` |
| F-9 | **[CURRENT]** Seller idempotency is keyed by authenticated caller and `messageId` | `services/agents/src/market/store/schema.ts` |
| F-10 | **[FACT]** The interface is `<origin>/a2a/jsonrpc`, JSON-RPC 2.0, `Content-Type: application/json` | Feature 002 `contracts/a2a-mapping.md` §1–2 |
| F-11 | **[FACT]** Order requests require `Message.extensions` to be exactly the order URI | Feature 003 `contracts/a2a-order-mapping.md` §2 |
| F-12 | **[FACT]** Existing log redaction does not list signature, nonce or proof fields | `services/agents/src/shared/events.ts:51` |
| F-13 | **[FACT]** The D-057 experiment used `ecdsa-p256-sha256`, tag `aen-a2a`, a 60 s lifetime, 5 s skew, an in-memory replay set and no caller Agent ID header | `experiments/a2a-signed-requests/aen.mjs:7-8,48-96` |
| F-14 | **[FACT]** Deactivation keeps a tombstone with ID, owner principal, last origin and two timestamps | D-010 |
| F-15 | **[CURRENT]** Registration accepts only `origin` and creates a keyless agent. D-060 is not implemented | `services/registry/src/api/routes/registerAgent.ts`; `domain/agents/register.ts` |
| F-16 | **[CURRENT]** An origin change overwrites the agent's stored origin and is the only transition from `ACTIVE` back to `PENDING_VERIFICATION`. The agent record keeps no separate previously verified origin | `services/registry/src/domain/agents/changeOrigin.ts`; Feature 001 `data-model.md` |

## 4. Trust model

| Element | Authority | Not to be confused with |
|---|---|---|
| Owner principal `(iss, sub)` | OIDC provider, validated by the Registry | Agent identity |
| AEN Agent ID (UUIDv7) | Registry | Runtime or cloud identity |
| Signing key pair | Generated and held by the owner | Owner credential |
| Public-key binding | Registry | Proof of where a workload runs |
| Google Agent Identity | Google | `AEN-Signature` or the Agent ID |
| TLS certificate | CA and hosting owner | Request signature |

**[ASSUMPTION]** The Registry and its operator are trusted to bind keys correctly. Whoever controls the Registry can substitute a key (D-055). Root of trust for a LIVE run is not decided.

Owner credentials are used only on Registry owner routes and are never sent to another agent. Responses are not signed; their integrity rests on TLS alone.

## 5. Wire profile `aen-a2a-v1`

### 5.1 Identifiers

| Item | Value | Status |
|---|---|---|
| Algorithm | `ecdsa-p256-sha256` | [OPEN 2] |
| Scheme | `AEN-Signature` | [APPROVED] |
| Signature label | `aen` | [OPEN 4] |
| `tag` | `aen-a2a-v1` | [OPEN 4] |
| Extension URI | `urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82` | [OPEN 4] |
| Caller header | `aen-agent-id` | [OPEN 4] |
| Target header | `aen-target-agent-id` | [OPEN 4] |
| Workload identity header (optional) | `aen-google-identity` | [OPEN 4] |
| Card scheme map key | `aenSignature` | [OPEN 4] |

A breaking change to anything in §5 MUST use a new extension URI and a new tag.

### 5.2 Encodings

| Value | Syntax |
|---|---|
| Agent ID, key ID | UUIDv7, lowercase canonical text. The key ID is assigned by the Registry |
| `created`, `expires` | RFC 8941 Integer, Unix seconds |
| `nonce` | String matching `[A-Za-z0-9_-]{22,64}`, from at least 128 random bits |
| Signature | 64 bytes, `r \|\| s`, each 32 bytes big-endian (IEEE P1363). DER is rejected. Low-`s` is not required; replay protection does not depend on signature bytes |
| `Signature` field | RFC 8941 Byte Sequence: `aen=:<base64, padded>:` |
| `Content-Digest` | Exactly one member: `sha-256=:<base64, padded>:` |
| Public key | JWK with exactly `kty:"EC"`, `crv:"P-256"`, `x`, `y`. Any other member (including `d`) is rejected. The point MUST be on the curve |
| Thumbprint | RFC 7638 SHA-256, base64url without padding |

### 5.3 Signature parameters

Exactly these six, each once: `created`, `expires`, `nonce`, `keyid`, `alg`, `tag`. Missing, repeated or other parameters are rejected. Senders MAY emit them in any order. The verifier parses `Signature-Input` as an RFC 8941 Dictionary and uses its strict serialization, preserving parameter order, as the `@signature-params` value. `alg` MUST equal the registered algorithm of the resolved key.

### 5.4 Covered components

Senders MUST list, in this order:

1. `@method`
2. `@target-uri`
3. `authorization`  [OPEN 3]
4. `content-type`
5. `content-digest`
6. `a2a-version`
7. `a2a-extensions`
8. `aen-agent-id`
9. `aen-target-agent-id`
10. `aen-google-identity`, only if that header is present

Verifiers MUST require exactly this set (with item 10 if and only if the header is present) and MUST accept any order, building the base in the received order. Component parameters such as `;sf`, `;bs`, `;req` or `;key` are rejected. No response components are defined.

### 5.5 Header field rules

- Every covered header, plus `signature-input` and `signature`, MUST appear **exactly once**. Duplicates are rejected using the unmerged header list, before any framework joins or discards values. Proxies MUST NOT add, merge or rewrite these fields.
- A component value is the field value without leading and trailing whitespace, otherwise unchanged.
- `Authorization` is exactly the scheme name, with no parameters or credentials, matched case-insensitively. The received spelling is what is signed.
- `Content-Type` is exactly `application/json`.
- `Content-Encoding` MUST be absent. The digest is over the message content after transfer decoding (RFC 9530).
- `A2A-Extensions` is one comma-separated field. It MUST contain the signed-request URI and whatever Features 002 and 003 already require. `Message.extensions` is **unchanged**: the signed-request URI is never added to it (F-11).
- `A2A-Version` MUST be present to be signed. Its value is checked after authentication, so a wrong value still gives `-32009`.

### 5.6 Target URI

- **Sender:** the interface URL selected from the Registry's verified record. It MUST equal `<verified origin>/a2a/jsonrpc`; otherwise nothing is sent.
- **Receiver:** its configured, verified origin followed by `/a2a/jsonrpc`. It is never built from request headers.
- **Canonical form:** lowercase scheme and host, IDNA A-labels, default port omitted, no query, no fragment. `http` is allowed only for `localhost` under the existing guarded development profile.
- **The receiver additionally MUST reject** a request whose own path is not exactly `/a2a/jsonrpc`, whose target has a query (even an empty `?`), or whose `Host` or `:authority`, lowercased with the default port removed, differs from the configured authority. A TLS-terminating proxy MUST preserve the authority.

HTTP/1.1 and HTTP/2 give the same signature base: `:method` and `:authority` take the place of the request line and `Host`.

### 5.7 Signature base

As RFC 9421 §2.5: one line per covered component, `"name": value`, joined with a single LF, followed by `"@signature-params": <serialized inner list and parameters>`, with no trailing LF. All values are ASCII.

## 6. Complete examples and test vectors

The vectors use fixed timestamps (`created=1798113600`), so a test MUST inject the clock. ECDSA signatures are randomized: implementations reproduce the **signature base** byte for byte and **verify** the given signatures; they do not reproduce signature bytes. No private key is published.

### 6.1 Vector V1 — `SendMessage`, signed by Node `crypto`

Request (the body is one line, with no trailing newline):

```http
POST /a2a/jsonrpc HTTP/1.1
Host: market.example.test
Content-Length: 503
authorization: AEN-Signature
content-type: application/json
content-digest: sha-256=:2udOIM0AVuvGyqVPEUr5mg2161r7VM2kMxkHU4m0CGg=:
a2a-version: 1.0
a2a-extensions: urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82,urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72
aen-agent-id: 01900000-0000-7000-8000-00000000000a
aen-target-agent-id: 01900000-0000-7000-8000-00000000000b
signature-input: aen=("@method" "@target-uri" "authorization" "content-type" "content-digest" "a2a-version" "a2a-extensions" "aen-agent-id" "aen-target-agent-id");created=1798113600;expires=1798113660;nonce="AAECAwQFBgcICQoLDA0ODw";keyid="01900000-0000-7000-8000-00000000000c";alg="ecdsa-p256-sha256";tag="aen-a2a-v1"
signature: aen=:0PcCfhsWzaiQKz9Pb1/6chmL1CHJD0+sb+NNW38A0qLKyxZRR9sMpOS+DRN7RcMDhiqEF4cZHRUAA5oQk0EZxg==:

{"jsonrpc":"2.0","id":"rpc-1","method":"SendMessage","params":{"message":{"role":"ROLE_USER","messageId":"11111111-1111-4111-8111-111111111111","extensions":["urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72"],"parts":[{"mediaType":"application/json","data":{"contract":"aen.negotiation","version":"1.0","type":"QUOTE_REQUEST","negotiationId":"22222222-2222-4222-8222-222222222222","truthLabel":"LIVE","productId":"apples-1kg","quantity":2}}]},"configuration":{"acceptedOutputModes":["application/json"]}}}
```

Public key (`keyid` `01900000-0000-7000-8000-00000000000c`):

```json
{"kty": "EC", "crv": "P-256", "x": "Fn9qky30-c2pE68YjWBvnZ_DY85Z60yPj1wTDh7LkPE", "y": "6OpnNkr_XFGwgaaNSO7VwKL9EuMiphC6aoIc-L_VQTM"}
```

Thumbprint: `K1QUcOKhXa_DqvwZXWwWGkW-wHo8h0LMRhgyTfTNrwk`

Signature base:

```text
"@method": POST
"@target-uri": https://market.example.test/a2a/jsonrpc
"authorization": AEN-Signature
"content-type": application/json
"content-digest": sha-256=:2udOIM0AVuvGyqVPEUr5mg2161r7VM2kMxkHU4m0CGg=:
"a2a-version": 1.0
"a2a-extensions": urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82,urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72
"aen-agent-id": 01900000-0000-7000-8000-00000000000a
"aen-target-agent-id": 01900000-0000-7000-8000-00000000000b
"@signature-params": ("@method" "@target-uri" "authorization" "content-type" "content-digest" "a2a-version" "a2a-extensions" "aen-agent-id" "aen-target-agent-id");created=1798113600;expires=1798113660;nonce="AAECAwQFBgcICQoLDA0ODw";keyid="01900000-0000-7000-8000-00000000000c";alg="ecdsa-p256-sha256";tag="aen-a2a-v1"
```

### 6.2 Vector V2 — `GetTask`, signed by `http-message-signatures` 3.1.0

This vector uses a lowercase scheme name and a different parameter order; both MUST be accepted.

```http
POST /a2a/jsonrpc HTTP/1.1
Host: market.example.test
Content-Length: 104
authorization: aen-signature
content-type: application/json
content-digest: sha-256=:tY53zgBG22jPHAxA8IaBkLXhnG7SBMfn+Pivjo2eGwo=:
a2a-version: 1.0
a2a-extensions: urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82,urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72
aen-agent-id: 01900000-0000-7000-8000-00000000000a
aen-target-agent-id: 01900000-0000-7000-8000-00000000000b
signature-input: aen=("@method" "@target-uri" "authorization" "content-type" "content-digest" "a2a-version" "a2a-extensions" "aen-agent-id" "aen-target-agent-id");created=1798113600;keyid="01900000-0000-7000-8000-00000000000c";alg="ecdsa-p256-sha256";expires=1798113660;nonce="EBESExQVFhcYGRobHB0eHw";tag="aen-a2a-v1"
signature: aen=:srBvM+GJaPvU4/cviexD6bGoi+cE2Tj4SCs+6LXnaHmX/I21wk19ZZbkSyxWk/xtlqBcjFJXFcvy20Te8082Qg==:

{"jsonrpc":"2.0","id":"rpc-2","method":"GetTask","params":{"id":"33333333-3333-4333-8333-333333333333"}}
```

```json
{"kty": "EC", "crv": "P-256", "x": "pKBAxoPg9gL1tDOffCma2NIic1yIcKet6DoCNkvEhbc", "y": "-f5_f5bTNxZcCKjUqEhLnKpbYmdEqDPtpFx-SXFMMmM"}
```

### 6.3 Negative vectors

Apply each change to V1. All MUST be rejected.

| # | Change | Failing check |
|---|---|---|
| N-1 | `"quantity":2` → `"quantity":3` | digest |
| N-2 | Method `PUT` | signature |
| N-3 | Path `/a2a/jsonrpcx` | path, signature |
| N-4 | Append `?a=1` | query, signature |
| N-5 | Authority `evil.example.test` | authority, signature |
| N-6 | `aen-target-agent-id` set to the caller's ID | target |
| N-7 | `aen-agent-id` set to the target's ID | resolution or signature |
| N-8 | `authorization` changed to `aen-signature` after signing | signature |
| N-9 | Extra URI appended to `a2a-extensions` | signature |
| N-10 | `"aen-agent-id"` removed from `Signature-Input` | component set |
| N-11 | `expires=1798119999` | lifetime, signature |

## 7. Key operations and proofs

### 7.1 Proof text

A proof is an `ecdsa-p256-sha256` signature, base64url without padding over the 64-byte `r || s`, of this UTF-8 text: ten lines joined with LF, no trailing LF.

```text
AEN-KEY-PROOF-V1
operation: <rotate-current | rotate-new | recover>   (change-origin: §7.3; registration: §7.4)
registry: <configured public origin of the Registry>
agent-id: <Agent ID>
challenge-id: <challenge ID>
challenge: <base64url of 32 random bytes>
current-key-id: <key ID, or ->
current-key-thumbprint: <thumbprint, or ->
new-key-thumbprint: <thumbprint of the key being installed>
expires: <challenge expiry, Unix seconds>
```

- The Registry rebuilds the text from its own stored values and the submitted public key; it never parses a caller-supplied text.
- `recover` uses `-` for both current-key lines when no key is ACTIVE.
- A proof text never starts with `"`, so it can never be mistaken for an A2A signature base.
- The challenge binds Agent ID, owner principal, operation, expected current key ID and, for recovery, the verified origin. It does **not** bind the new key, which may be generated afterwards.

### 7.2 Recovery proof vector

```text
AEN-KEY-PROOF-V1
operation: recover
registry: https://registry.example.test
agent-id: 01900000-0000-7000-8000-00000000000a
challenge-id: 01900000-0000-7000-8000-00000000000d
challenge: ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8
current-key-id: 01900000-0000-7000-8000-00000000000c
current-key-thumbprint: K1QUcOKhXa_DqvwZXWwWGkW-wHo8h0LMRhgyTfTNrwk
new-key-thumbprint: g06vGMi-HYv4941CHMVKn_2NJEj8CStuwv2lSGwZYzA
expires: 1798117200
```

New public key:

```json
{"kty": "EC", "crv": "P-256", "x": "A5KHiAOSog05I5sDMXkawOqvYJ9L1nYDq4fY-b14LjM", "y": "I_kldUk0KpiariLNHa5pDbN_ukJ2fz3PbSQPd2AQnNg"}
```

Signature: `2GzDuDB8Q4vbqsdPe8A1fJ-pgDKv-DUhGTdKBn3OhEYdIvyH_LOP_FYixFV0PKcopj_UipmXkxZ7KqwlbL8SXw`

### 7.3 Origin-change proof (D-059)

The approval requires a signature by the current ACTIVE key; the format below is **[PROPOSED]**. It is signed like §7.1 but has eleven lines, replacing `new-key-thumbprint` with the two origins in the canonical form of Feature 001 FR-021.

```text
AEN-KEY-PROOF-V1
operation: change-origin
registry: https://registry.example.test
agent-id: 01900000-0000-7000-8000-00000000000a
challenge-id: 01900000-0000-7000-8000-00000000000e
challenge: QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl8
current-key-id: 01900000-0000-7000-8000-00000000000c
current-key-thumbprint: eP_dous80S7M4e-M_wDvND6aGonkX1NJIshigYEufRw
current-origin: https://market.example.test
new-origin: https://market2.example.test
expires: 1798114200
```

Public key of the signer:

```json
{"kty": "EC", "crv": "P-256", "x": "rpuyBt48-fQCXZOVfpBIm4LHPJIpw5nVNxP89_zpkO0", "y": "gDl9BvSlFld2ydVWIju8F2Kr2pHobD5WBsVV9ORmoAY"}
```

Signature: `gG4Y14iN8S4REqKaDgBrmYrhmwoApPRxCt9K6ePUHArGWnJI9y6urgdckK_8QRR2Nli9aw3KNT_isf8OtlIogg`

The proof is rejected if the new origin, current origin, ACTIVE key, challenge or expiry differs from what the Registry stored.

### 7.4 Registration proof — **[PROPOSED, OPEN 14–16]**

D-060 approves that registration carries a key and a proof of possession. Everything below about **how** is a proposal.

1. The owner generates the key pair locally.
2. `POST /v1/agents/registration-challenges` `{ origin, publicKey }` returns `challengeId`, a 32-byte `challenge`, `expiresAt`, the Registry origin, the canonical origin and the key thumbprint. It is bound to the owner principal, origin and thumbprint, stored as a hash, single-use, and valid for 10 minutes.
3. `POST /v1/agents` `{ origin, publicKey, registrationChallengeId, challenge, proof }` with `Idempotency-Key` registers.

No Agent ID exists yet, so none appears. The payload is eleven lines joined with LF, no trailing LF. Issuer and subject are base64url of their UTF-8 bytes, so their content cannot shift lines.

```text
AEN-KEY-PROOF-V1
operation: register-agent
algorithm: ecdsa-p256-sha256
registry: https://registry.example.test
owner-issuer: aHR0cHM6Ly9pZHAuZXhhbXBsZS50ZXN0
owner-subject: b3duZXItNDgyMQ
origin: https://market.example.test
challenge-id: 01900000-0000-7000-8000-00000000000f
challenge: YGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn8
new-key-thumbprint: YtUL0pfOFPjMLFHefu2zMgELYU-TjVfUM3F17rm8uxE
expires: 1798114200
```

Example inputs: issuer `https://idp.example.test`, subject `owner-4821`. Public key:

```json
{"kty":"EC","crv":"P-256","x":"2v3b7go3DXhxcqrDwKPLFbNufY67-Y_Y8rgG2J7sk84","y":"VS5ZLIQRL91PTfn0SpsVwF5b791AOrTE_J-QyECOx9A"}
```

Signature: `u8ID05FMnofriSx_opNv58w4Wjc3RO8-ZD8oWqNdz5gSnc-gFsZIk9ki7WEbT7tev7Sqi36SpSINMjxIgzY_WA`

Idempotency covers the whole body. ECDSA signatures are randomized, so a retry resends the same bytes.

## 8. Registry

### 8.1 Records

`agent_signing_key`: `key_id`, `agent_id`, `algorithm`, `public_key_jwk`, `thumbprint`, `status` (`ACTIVE` | `REVOKED`), `created_at`, `revoked_at`, `revocation_reason` (`ROTATED` | `RECOVERED` | `OWNER_REVOKED` | `AGENT_DEACTIVATED`).

Database constraints (not only application checks): `key_id` unique; `thumbprint` unique across **all** rows; at most one `ACTIVE` row per `agent_id`; `REVOKED` never returns to `ACTIVE`; rows are never deleted.

**History is permanent**, including after deactivation. If rows are ever moved to another store, uniqueness and first-registration checks MUST cover it atomically. This history is a record separate from the D-010 tombstone, which is unchanged; D-059 (§14) must record that reading.

`agent_key_challenge`: at most one open challenge per agent and operation; stores a hash of the challenge value.

`agent_signing_key_event`: append-only; `KEY_REGISTERED`, `KEY_ROTATED`, `KEY_RECOVERED`, `KEY_REVOKED`, `ORIGIN_CHANGE_AUTHORIZED` with agent ID, key ID, thumbprint, actor, time and, for recovery, the DNS truth label. Separate from the Feature 001 lifecycle table; the D-018 allowlist is not extended.

### 8.2 Routes (additive to Feature 001 OpenAPI)

| Method and route | Auth | Success |
|---|---|---|
| `POST /v1/agents/{agentId}/signing-keys/challenges` `{ "operation": "rotate" }` | Owner | 201 challenge |
| `POST /v1/agents/registration-challenges` `{ origin, publicKey }` (§7.4, proposal) | Owner | 201 challenge |
| `POST /v1/agents` (existing route; requires key and proof, D-060-A) | Owner | 201 agent, DNS challenge and key |
| `POST /v1/agents/{agentId}/signing-keys/rotations` `{ challengeId, publicKey, currentProof, newProof }` | Owner | 201 key |
| `POST /v1/agents/{agentId}/signing-keys/recovery-challenges` | Owner | 201 challenge and TXT record |
| `POST /v1/agents/{agentId}/signing-keys/recoveries` `{ challengeId, publicKey, proof }` | Owner | 201 key |
| `POST /v1/agents/{agentId}/signing-keys/origin-change-challenges` `{ "newOrigin": "…" }` | Owner | 201 challenge |
| `PATCH /v1/agents/{agentId}` `{ "origin": "…", "keyAuthorization": { challengeId, proof } }` (existing route; new member) | Owner and current key | 200, as Feature 001 |
| `DELETE /v1/agents/{agentId}/signing-keys/{keyId}` | Owner | 200 |
| `GET /v1/agents/{agentId}/signing-key` | Public | 200 current key |

The public route is keyed by **Agent ID** (approved lookup direction). There is no public lookup by key ID. Its 200 body is:

```json
{ "agentId": "…", "keyId": "…", "algorithm": "ecdsa-p256-sha256", "publicKey": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" }, "status": "ACTIVE" }
```

with `Cache-Control: no-store`. An unknown agent, a non-ACTIVE agent and an agent without an ACTIVE key give the **same** 404 `NOT_FOUND`.

Owner routes follow Feature 001: ownership from the validated principal, the same 404 for non-owners, `Idempotency-Key` required on every POST. New problem codes (additive): `SIGNING_KEY_NOT_ACTIVE`, `KEY_PROOF_INVALID`, `PUBLIC_KEY_REJECTED`, `PUBLIC_KEY_ALREADY_USED`, `DNS_PROOF_NOT_FOUND`, `KEY_AUTHORIZATION_REQUIRED`, `SIGNING_KEY_HISTORY_REQUIRED`, `VERIFIED_ORIGIN_REQUIRED`; existing challenge codes are reused. On `PATCH`, the key-related refusals are 409, so that 422 keeps meaning an invalid origin.

### 8.3 Transaction rules

Every key mutation and agent deactivation MUST, in one transaction: lock the agent row (F-8), recheck owner, agent status and expected current key, apply the change, consume the challenge, **invalidate all other open key challenges for the agent**, append the event and record the idempotency result.

- **Rotation eligibility:** an `ACTIVE` agent [OPEN 6]. Revocation requires ownership of a non-deactivated agent.
- **Recovery eligibility (D-061, D-062, approved):** the agent has signing-key history, a verified origin is available as the DNS anchor, and all three proofs validate. Lifecycle status alone does not decide it, and there is no `ACTIVE` requirement. A deactivated agent stays ineligible because deactivation is permanent (item 16).
- **Agent registration (D-060-A):** one transaction validates the challenge and proof, creates the agent, inserts its first `ACTIVE` key and history record, issues the DNS challenge and consumes the registration challenge. Any failure commits nothing: no agent and no key. There is no separate first-registration route. A database constraint SHOULD also prevent a live agent from being committed without key history.
- **Rotation** requires that the current ACTIVE key equals the one bound to the challenge (compare-and-swap).
- **Recovery** (H-05, D-061, D-062): an existing ACTIVE key does not prevent it; it revokes that key if there is one, and also applies after revocation. The new key must still satisfy the uniqueness rule.
  - An `ACTIVE` agent's current origin is its verified origin.
  - A never-verified agent has no anchor and is ineligible until its origin is verified.
  - A `PENDING_VERIFICATION` agent is not refused for its status. It is eligible if an applicable previously verified origin is available. By F-16 none is kept today, and whether one is kept during an origin transition is open (D-063). Until then this specification defines no anchor for that case.
  - **[PROPOSED]** To the owner, refuse with 409 `SIGNING_KEY_HISTORY_REQUIRED` (no history) or 409 `VERIFIED_ORIGIN_REQUIRED` (no anchor); non-owners get the usual 404. Recovery does not itself change lifecycle status or make a key resolvable.
- **Revocation** of the ACTIVE key revokes it. Repeating it for an already revoked key while no key is ACTIVE succeeds without change. Naming an old key while another is ACTIVE gives 409 `SIGNING_KEY_NOT_ACTIVE`, never a silent success.
- **Deactivation** revokes the ACTIVE key and invalidates open challenges in the same transaction.

The four ways an agent's key or identity changes are separate:

| Operation | Applies to | Requires | Agent ID |
|---|---|---|---|
| Registration (D-060-A) | A new agent | Owner authentication and proof for the first key | New |
| Rotation | An agent with an ACTIVE key | Owner authentication, current-key signature, new-key proof | Unchanged |
| Recovery | An agent with signing-key history and an available verified origin (D-061, D-062) | Owner authentication, DNS TXT proof at the verified origin, new-key proof | Unchanged |
| Retirement and re-registration | A keyless agent (D-060-C, D-061) | Owner deactivation, then registration | New |

Retirement is permanent deactivation (D-010). No key is generated for, or enrolled on, the retired agent, and no agent is retired until the inventory is verified and the action authorized.

### 8.4 Recovery DNS proof

- Record name `_aen-key-recovery.<host of the verified origin>`; value `aen-key-recovery=<challenge>`. It is distinct from the Feature 001 verification record and does not alter it.
- The Registry resolves it with the existing verifier's safety rules when `recoveries` is called. DNS is queried **outside** the database transaction; the final transaction rechecks that the verified origin and expected key are unchanged.
- Challenge lifetime 60 minutes, 5 attempts, as Feature 001. Register and rotate challenges: 10 minutes, 5 attempts [OPEN 5].
- Production-like profiles refuse simulated DNS (Feature 004 FR-032).

### 8.5 Origin change (D-059 and D-060-B, approved)

**Why.** Recovery is protected by DNS control of the verified origin. A stolen owner credential that can move an origin, verified or not, can move it to a domain the thief controls and recover there.

**Rule [APPROVED].** Every origin change MUST be authorized by a signature of the agent's current ACTIVE key, in addition to owner authentication. This applies before first activation, while `PENDING_VERIFICATION`, and after activation. An agent without an ACTIVE key cannot change its origin.

**Lost or revoked key [APPROVED].** Recover at the existing verified origin (owner authentication, fresh DNS TXT proof, replacement-key PoP; atomic replacement), then authorize the change with the new ACTIVE key. An owner who has lost both the key and control of the origin registers a new agent.

**Never-verified agent (consequence, not a new rule).** It has no verified origin to recover at. The owner first verifies the registered origin, which needs owner authentication and DNS only, and then recovers. **[PROPOSED]** First activation therefore does not require an ACTIVE key.

**Mechanics [PROPOSED].**

- `PATCH` without `keyAuthorization` while a key is ACTIVE: 409 `KEY_AUTHORIZATION_REQUIRED`. With no ACTIVE key: 409 `SIGNING_KEY_NOT_ACTIVE`.
- Proof verification and origin update happen in the one existing transaction, under the agent row lock (F-8). The Registry rechecks the current origin, new origin and ACTIVE key bound to the challenge, then consumes it.
- The challenge is single-use, lasts 10 minutes and allows 5 attempts. An exact `Idempotency-Key` replay returns the stored response and changes nothing (Feature 001 FR-014).
- A successful origin change invalidates all open key challenges. Rotation, recovery, revocation and deactivation invalidate an open origin-change challenge.
- The key is retained while the agent is `PENDING_VERIFICATION` and does not resolve until it is `ACTIVE`.
- Deactivation is unchanged and needs no key.

**Keyless agents (D-060-C, D-061).** An agent created before D-060 has no ACTIVE key, so the rule refuses its origin changes. It is not eligible for key recovery. It is retired and registered again, receiving a new Agent ID.

**Residual risk.** A thief who holds both the owner credential and DNS control of the origin can recover. The owner credential alone can still revoke the key or deactivate the agent, which disrupts or destroys but does not impersonate.

**[OPEN — D-063] Two-phase origin transition.** Not decided:

- the pending-origin data model;
- how long the old origin is retained;
- how a transition commits or rolls back;
- whether recovery is possible during a transition;
- which origin, old or new, is authoritative in each phase.

This includes the case of a key lost after a change from A to B and before B is verified.

## 9. Receiver

### 9.1 Order of checks

| Step | Check | On failure |
|---|---|---|
| 1 | Header size, body size (64 KiB), framing. No decompression | 413 or 400 |
| 2 | No duplicate of any field in §5.5, using the unmerged header list | 401 |
| 3 | `A2A-Extensions` contains the signed-request URI | `-32008` (HTTP 200), **no** authentication headers |
| 4 | Path, query and authority (§5.6) | 401 |
| 5 | `Authorization` scheme; `Signature-Input` and `Signature` each hold exactly one member, `aen`; component set; parameters; syntax (§5) | 401 |
| 6 | Time bounds (§9.3) | 401 |
| 7 | `aen-target-agent-id` equals the configured Agent ID | 401 |
| 8 | `Content-Digest` over the exact raw bytes | 401 |
| 9 | Admission and pre-verification (§10) | 401 or 429 |
| 10 | One uncached Registry read by `aen-agent-id`. Start the revocation timer | 404 → 401; other failure → 503 |
| 11 | Returned `agentId`, `keyId`, `algorithm` equal `aen-agent-id`, `keyid`, `alg`; status `ACTIVE` | 401 |
| 12 | Verify the signature with the returned key | 401 |
| 13 | Workload identity, where configured for this caller (§11) | [OPEN 10] |
| 14 | Insert the nonce durably | 401 |
| 15 | Decode the body as fatal UTF-8; dispatch with the verified Agent ID as the only caller identity | — |
| 16 | Existing Feature 002/003 checks: version, extensions, ownership, idempotency | unchanged codes |

**A failure at or before step 14 reaches no business logic and changes no business state.** At step 3 the body is read only to obtain the JSON-RPC `id` (type-checked string or number, else `null`), as D-056 requires.

This replaces F-2 for step 3 only. The separate negotiation-extension check (F-4) stays after authentication. A request with no `a2a-version` now fails at step 5 with 401 instead of `-32009`.

### 9.2 Responses

Every 401 has a fixed body and these headers, with no reason disclosed:

```http
HTTP/1.1 401 Unauthorized
Content-Type: application/json
WWW-Authenticate: AEN-Signature
Accept-Signature: aen=("@method" "@target-uri" "authorization" "content-type" "content-digest" "a2a-version" "a2a-extensions" "aen-agent-id" "aen-target-agent-id");created;expires;nonce;keyid;alg="ecdsa-p256-sha256";tag="aen-a2a-v1"

{"error":"unauthorized"}
```

| Condition | Response |
|---|---|
| Missing or unactivated signed-request extension, including an old Bearer client | `-32008` |
| Anything about the signature, key, binding, caller status, target, digest, time or replay | 401 |
| Receiver admission limit | 429 with `Retry-After` |
| Registry unreachable, rate limited, timed out, or malformed answer; revocation window exceeded; replay store unavailable | 503 with `Retry-After` |

**Change from F-1:** a caller that is not `ACTIVE` now gets 401, not 403, because the Registry does not disclose non-ACTIVE agents [OPEN 7].

### 9.3 Time

Accept only if all hold, with `now` from a synchronized clock:

- `0 < expires − created ≤ 60`
- `created ≤ now + 5`
- `now < expires + 5`

[OPEN 5]

### 9.4 Replay store

- Durable and local to the receiver, surviving restart. Key `(callerAgentId, keyId, nonce)`, value `expires`.
- Atomic insert-if-absent, committed with `synchronous=FULL` (or equivalent) **before** dispatch. A nonce stays consumed even if processing then fails.
- Retain until at least `expires + 60`.
- **One receiver instance per Agent ID in v1** [OPEN 8]. More instances require a shared atomic store.

Replay protection and business idempotency are separate: a new signature carrying an old `messageId` still follows Features 002 and 003.

### 9.5 Revocation guarantee

> No state change is committed for a request more than **10 seconds** after the revocation of its key has committed in the Registry.

To meet it:

- The Registry reads agent status and key in **one statement on the primary**. No replicas, caches, coalesced or shared lookups.
- The receiver notes a monotonic time `T0` just before sending the lookup (timeout 5 s).
- Inside the business transaction, after acquiring the write lock and before commit, it checks `now − T0 ≤ 10 s`; otherwise it rolls back and returns 503.

A request whose lookup read the old state started before the revocation, so it commits within 10 s of it or not at all.

**Limits.** The guarantee does not hold if the Registry loses committed revocations through asynchronous failover or a restore from backup. After either, the Registry MUST NOT serve key resolution or accept registrations or key operations until an operator has reconciled signing keys [OPEN 9].

## 10. Abuse limits (H-07)

### 10.1 Problem

Every accepted request needs an uncached lookup, Agent IDs are public, and a receiver's lookups share its source address. Unauthenticated traffic must not be able to spend the budget that established callers need.

### 10.2 Pre-verification with immutable key material

A receiver MAY keep the **public key** of a `(callerAgentId, keyId)` pair it has previously verified (at most 1000, least recently used evicted). A key ID's public key never changes, so this is used **only to reject or prioritize**:

- Signature fails against the held key for that `keyid` → 401, **no lookup**.
- Signature passes → check the nonce store read-only (seen → 401, no lookup) → use the *established* budget.
- No held key → use the *unverified* budget.

A held key **never** accepts a request: steps 10 to 12 always run. It is evicted when a lookup returns 404 or a different key ID. This is consistent with §2 item 18 [OPEN 8a].

### 10.3 Budgets (token buckets)

| Bucket | Capacity | Refill |
|---|---|---|
| Per source address, unverified requests | 10 | 2/s |
| All unverified lookups | 20 | 4/s |
| All established lookups | 40 | 14/s |
| Per established caller | 10 | 2/s |

At most 8 unverified and 16 total lookups are in flight, so 8 slots are always reserved. A bucket allows at most `capacity + 10 × refill` in any 10 s: 60 unverified plus 180 established, 240 in total.

### 10.4 Registry policy

New policy `key_resolution_ip`, with its own counters, never shared with `public_read_ip`: **300 per 10 s and 1800 per 60 s** per client address, configurable. Exceeding it gives 429 `RATE_LIMITED`; the receiver answers 503.

Key challenge issuance: 5 per hour and 20 per day per agent, 30 per hour per owner, counted separately from Feature 001 challenges.

### 10.5 Client address

Forwarding headers are ignored unless the socket peer is in an explicitly configured trusted-proxy CIDR list. Then the client address is the rightmost `X-Forwarded-For` entry not in that list. The same rule applies to the Registry and to receivers. An empty list keeps today's behaviour (F-6).

### 10.6 Residual risk

Several registered but hostile agents can together spend the shared established budget. A new caller, a newly rotated key, or any caller after a receiver restart competes in the unverified budget and can be delayed by a flood. Agents behind one address share a Registry budget. A distributed flood against the Registry's public routes is not solved by per-address limits.

The numbers are proposals and MUST be load-tested against AC-28 [OPEN 5].

## 11. Agent Card, bootstrap and Google identity

### 11.1 Market Agent card changes

The `aenAgentToken` scheme is replaced. Negotiation and order extension entries are unchanged.

```json
{
  "capabilities": {
    "streaming": false,
    "pushNotifications": false,
    "extensions": [
      { "uri": "urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82", "required": true,
        "description": "AEN signed requests v1: RFC 9421, tag aen-a2a-v1, ecdsa-p256-sha256." },
      { "uri": "urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72", "required": true,
        "description": "AEN negotiation contract v1 (quote, offer, counteroffer, acceptance, outcome)." },
      { "uri": "urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296", "required": false,
        "description": "AEN order contract v1 (place, cancel and query orders from agreed negotiations)." }
    ]
  },
  "securitySchemes": {
    "aenSignature": { "httpAuthSecurityScheme": { "scheme": "AEN-Signature",
      "description": "AEN HTTP scheme; the proof is an RFC 9421 signature. See the signed-request extension." } }
  },
  "securityRequirements": [ { "schemes": { "aenSignature": { "list": [] } } } ]
}
```

The extension has no `params`: the profile is fixed by the URI, and a card cannot change algorithm, coverage or lifetime. The Personal Agent card and endpoint are unchanged (client-only, `-32004`).

### 11.2 Sender bootstrap (D-058, approved)

Before every outgoing A2A message: read a fresh `ACTIVE` Registry record; select the endpoint from it; fetch the card from the verified origin through the SSRF-safe pinned egress, uncached; validate it and require its JSON-RPC 1.0 URL to equal the endpoint and §5.6; require the negotiation and signed-request extensions (and the order extension for order messages); refuse any other `required` extension; require `AEN-Signature` in `securitySchemes` referenced by `securityRequirements`. Any failure sends nothing, with the bounded reasons of the amended `agent-cards.md`. A card can cause refusal, never weaker authentication. No Bearer fallback.

### 11.3 Google Agent Identity

Out of this baseline except for the reserved header: if present it MUST be covered. Whether it is required MUST come from the receiver's configured mapping for the verified caller, **never** from the header being present. Verification, failure behaviour and mapping storage stay open (Feature 004 OD-9 to OD-12) [OPEN 10]. It never substitutes for any step of §9.

## 12. Sender

- Each transport attempt is signed anew: new `created`, `expires`, `nonce`. `messageId` and body bytes are unchanged.
- The signing key is read from a file readable only by its user (PKCS#8, mode 0600), configured with its key ID. The agent refuses to start with a group- or world-readable key file. The key never enters environment values, logs, events or the database.
- **A refusal is definitive only if no earlier attempt of that stored message could have been delivered.** After a transmitted attempt with no usable response, a later 401, 429, 503 or `-32008` leaves the message *unconfirmed* and follows D-051 reconciliation. 429 is otherwise handled as 503.
- Reconciliation resends run the full bootstrap and are freshly signed.
- A `-32008` or 401 never causes a downgrade.

This changes F-5.

## 13. Events, logs and errors

- Accepted requests and authenticated refusals (failures after step 12) record one bounded event each.
- Unauthenticated refusals emit a rotated log line each, and **aggregated** durable counts per reason and minute, so anonymous traffic cannot grow the database without bound (D-056). Feature 004 FR-020 says each rejection records an event; this reading needs confirmation [OPEN 11].
- Never record private keys, owner tokens, `Authorization` values, signatures, nonces, proofs, challenge values, workload tokens or bodies. Redaction lists (F-12) MUST be extended.

## 14. Compatibility and required amendments

| Target | Change |
|---|---|
| Feature 001 `openapi.yaml` | §8.2 routes and problem codes (additive) |
| Feature 001 registration | D-060-A: key and proof required. **Breaking**; API versioning is open (OPEN 17). D-055 authorized only additive Feature 001 changes, so D-060 is the basis for this one |
| Feature 001 origin change | D-059 and D-060-B: every change needs a key authorization. **Not** additive. `spec.md`, `data-model.md` and `openapi.yaml` descriptions are amended; schemas change with implementation |
| Feature 002 | `token-issuer.openapi.yaml` retired; `a2a-mapping.md` §2 and §5, `agent-cards.md`, `negotiation-extension.md` §5, `cli.md`, `data-model.md`; FR-003, FR-005, FR-010, FR-010b, C-003; one description line in `negotiation-v1.schema.json` (D-055, D-058) |
| Feature 003 | `a2a-order-mapping.md` §1a, §2, §5; `order-extension.md`; `spec.md`, FR-003a. Payloads, states, idempotency and D-047 to D-051 unchanged |
| Feature 004 | FR-007 and User Story 1 need the key and proof at registration (D-060-A); FR-041 item 5 needs D-059 and D-060-B; FR-037 runbook needs key generation; FR-041 items 6 and 7 and the "open" rotation paragraph conflict with the approved lifecycle and must be amended; FR-018 gains §5 and §9; the key-lifecycle text there must also state D-061 |
| Decision log | **D-059** to **D-062** record the origin, registration and recovery-eligibility rules. Lifecycle v1, H-05, H-07, permanent key history next to D-010 and the answers to §17 are **not yet recorded** |
| D-036, D-044 | Superseded when the feature is delivered |

Replacing Bearer authentication is a **breaking** change. Each receiver has one authentication mode; production-like profiles allow only signed mode; there is no per-request selection or fallback. Sellers and buyers are cut over together. Stored unconfirmed messages keep their `messageId` and body and are resent signed; the caller ID is unchanged, so idempotency records still match (F-9). The token issuer is then removed [OPEN 12].

## 15. Acceptance criteria and tests

- **AC-01–03:** an agent is registered with one key and proof; non-owners cannot act on it; a second active key is impossible, also under concurrency.
- **AC-04:** both §6 vectors verify and every §6.3 change is rejected, in two independent implementations; the §7.2 proof verifies.
- **AC-05:** the caller ID is claimed, resolved by Agent ID, then proven; a mismatch of agent, key ID or algorithm is rejected.
- **AC-06:** each duplicate field of §5.5, DER signatures, extra or missing parameters and components, `Content-Encoding` and unsupported JWK members are rejected.
- **AC-07:** boundary values of §9.3, one second either side.
- **AC-08:** replay rejected concurrently and after restart; nothing dispatched.
- **AC-09:** `-32008` carries no authentication headers; 401 carries both.
- **AC-10:** rotation needs the current key; old key rejected immediately after.
- **AC-11:** recovery succeeds with an ACTIVE key and after revocation; fails without any one of the three proofs.
- **AC-12:** revoking a stale key ID is not a silent success; revocation racing rotation or recovery leaves a consistent single state.
- **AC-13:** a proof for one operation, agent or Registry fails for any other and as a request signature.
- **AC-14:** revoked public keys cannot be re-registered anywhere; no registration, rotation or recovery path adds a first key to an existing agent.
- **AC-15:** deactivation racing rotation or recovery leaves no ACTIVE key or open challenge.
- **AC-16:** a commit later than `T0 + 10 s` is rolled back.
- **AC-17:** Registry outage, 429 and malformed answers give 503 and no state change.
- **AC-18:** a lost response followed by rotation or a 503 gives one order and no false refusal.
- **AC-19:** request for agent B is rejected by agent A, also with forged `Host` or forwarding headers.
- **AC-20:** bootstrap failure sends nothing; no card or status is reused between messages.
- **AC-21:** published RFC 9421 examples verify with the signature library used (D-055).
- **AC-22:** the profile passes through a TLS-terminating proxy over HTTP/1.1 and HTTP/2 with clock skew.
- **AC-23:** an independent A2A SDK interoperates on the final profile (re-run of the D-055 gate).
- **AC-24:** negotiation and order behaviour is otherwise unchanged.
- **AC-25:** no secret appears in any output.
- **AC-26:** a missing workload header for a mapped caller follows the OPEN 10 decision.
- **AC-27 (D-059):** with key history, an owner-authenticated change with a valid ACTIVE-key proof succeeds and returns the agent to `PENDING_VERIFICATION`.
- **AC-28:** under 60 s of 1000 unauthenticated requests/s from 50 addresses with random and real Agent IDs, the receiver sends at most 60 unverified lookups per 10 s, one established caller sending 1 request/s succeeds every time, and discovery limits are unaffected.
- **AC-29 (D-059):** with key history, owner authentication alone changes nothing; so does a proof by another, revoked or replacement-candidate key, or for another agent, origin or operation.
- **AC-30 (D-059):** after revocation, origin change is refused with or without a proof by the revoked key.
- **AC-31 (D-059):** recovery with a lost key succeeds at the existing verified origin with all three proofs, and at no other origin.
- **AC-32 (D-059):** after recovery, a proof by the new key authorizes the change; a proof by the old key, or one issued before recovery, does not.
- **AC-33 (D-059):** an in-flight recovery racing an origin change yields exactly one outcome: either the origin changed under the old key and recovery fails, or recovery succeeded and the old authorization fails. No mixed state.
- **AC-34 (D-059):** a used proof is refused again, also after the origin returns to its earlier value and after the idempotency record expires.
- **AC-35:** withdrawn; no separate first-key registration exists (D-060-A).
- **AC-36:** replaced by AC-45; an agent without a key can no longer change origin.
- **AC-37 (D-060-A):** registration without a public key commits no agent and no key.
- **AC-38 (D-060-A):** registration with a missing, invalid, wrong-key, wrong-owner, wrong-origin or wrong-operation proof commits nothing.
- **AC-39 (D-060-A):** successful registration commits exactly one `PENDING_VERIFICATION` agent and exactly one `ACTIVE` key, visible together or not at all.
- **AC-40 (D-060-A):** a database failure injected after any write rolls back the agent, key, events, DNS challenge and challenge consumption.
- **AC-41 (D-060-B):** before first activation, an origin change without a key signature is refused and changes nothing.
- **AC-42 (D-060-B):** before first activation, a change with a valid ACTIVE-key signature succeeds.
- **AC-43 (D-060-B):** after activation, the same holds: refused without the signature, accepted with it (AC-27, AC-29).
- **AC-44 (D-060-B):** with a stolen owner credential only, moving the origin and then recovering fails at every lifecycle stage, and no first key can be added to an existing agent.
- **AC-45 (D-060):** no request creates a keyless agent, and a keyless agent cannot change origin and is not enrolled automatically.
- **AC-46 (D-060):** a never-verified agent whose key is lost can be verified at its registered origin and then recovered; a stolen credential cannot do either step's DNS proof.
- **AC-47 (D-061):** for an agent that never had a key, a recovery challenge and a recovery are refused even with owner authentication, a valid DNS TXT record and a valid new-key proof; no key, challenge or event is created.
- **AC-48 (D-061):** an agent with signing-key history recovers with the three proofs both while a key is ACTIVE and after its key is revoked.
- **AC-49 (D-061):** re-registering a retired keyless agent produces a different Agent ID and the owner's new key; the retired agent stays deactivated and gains no key.
- **AC-50 (D-062):** an `ACTIVE` agent with key history recovers with the three proofs, with its key ACTIVE or revoked.
- **AC-51 (D-062):** a never-verified agent with key history is refused recovery, even with a valid DNS TXT record at its unverified origin and a valid new-key proof; nothing changes. After that origin is verified, recovery succeeds.
- **AC-52 (D-062):** a keyless agent is refused recovery in every lifecycle status.
- **AC-53 (D-062):** no recovery is refused solely because the status is `PENDING_VERIFICATION`. The positive case, with a retained verified origin, is specified and tested with D-063.
- **AC-54:** a deactivated agent is refused recovery.

Automated tests stay offline.

## 16. Validation status

| Evidence | Result | Does not show |
|---|---|---|
| Frozen D-057 evidence (`evidence/d057/`) re-run | 99 `PASS`, 0 `FAIL`; suites 40/40 and 34/34, matching D-057 | It uses the older profile (F-13), not this one |
| Current, extended experiment sources | 115 `PASS`, 0 `FAIL`; suites 48/48 and 42/42 | Same |
| §6 vectors: Node `crypto` → `http-message-signatures` 3.1.0, and the reverse | Verified both ways; altered variants rejected | Not an A2A SDK, TLS, proxy, HTTP/2 or Registry test |
| §7.2 proof: Node → Python `cryptography` | Verified | One direction, one operation |
| §7.3 proof: Node → Python `cryptography`, read from this document | Verified; altered origin and operation rejected | One direction; no Registry |
| §7.4 registration proof: Node → Python, payload rebuilt from inputs and re-read from this document | Verified; altered fields rejected | One direction; format not approved |

The vectors were produced by throwaway review scripts that are not committed. The `-32008`, Registry, replay, limit and lifecycle behaviour in this document has never been executed.

## 17. Unresolved owner decisions

| # | Decision | Recommendation | Security-critical |
|---|---|---|---|
| 1 | **Resolved by D-059** (§8.5) | — | — |
| 2 | Algorithm | `ecdsa-p256-sha256` | Yes |
| 3 | Cover `Authorization` | Yes | Yes |
| 4 | Wire identifiers (§5.1) | As proposed | Interoperability |
| 5 | Lifetime 60 s, skew 5 s, revocation window 10 s, challenge lifetimes, limit values | As proposed | Yes |
| 6 | Rotation only for `ACTIVE` agents (recovery resolved by D-062) | Yes | Yes |
| 7 | 401 instead of 403 for non-ACTIVE callers | 401 | No |
| 8 | One receiver instance per Agent ID; 8a: rejection-only public-key retention (§10.2) | Accept both | Yes |
| 9 | Recovery procedure after Registry restore or failover | For the demo: revoke all keys, owners recover | Yes |
| 10 | Google identity (Feature 004 OD-9–OD-12) | Keep outside this baseline | For the demo only |
| 11 | Aggregated events for unauthenticated refusals | Accept | No |
| 12 | Coordinated cutover and issuer removal | Accept | Operational |
| 13 | Two-phase origin transition, including recovery while it is in progress (§8.5): **D-063** | Not decided here | Availability, security |
| 14 | Registration: challenge first or self-timed proof | Challenge first | Yes |
| 15 | Registration payload and wire format (§7.4); algorithm is row 2 | As proposed | Interoperability |
| 16 | Registration challenge lifetime and rate limits | 10 minutes; 30 per hour, 10 open per owner | Yes |
| 17 | API versioning and `/v1` compatibility | Change `/v1` in place only if no other instance exists | Operational |
| 18 | Do external or production-like Registry instances exist? | Owner to confirm | Migration |
| 19 | **Resolved by D-061** (§8.3): no recovery without signing-key history | — | — |

Also open and unaffected by this document: Registry root of trust, Registry operator (OD-3), OIDC provider (OD-1), endpoint identity continuity (OD-8).

## 18. Assumptions

- Owners can publish DNS TXT records and keep the DNS account separate from the owner credential. If one compromise yields both, recovery gives no protection.
- Receivers and senders have clocks within the §9.3 tolerance.
- The HTTP stack exposes unmerged headers and raw body bytes. Fastify with Node needs a change for the body (F-3); proxies need verification.
- DNSSEC is not assumed; an attacker who can forge the Registry's DNS answers can defeat the recovery proof.

## 19. Baseline readiness

**Not yet a baseline.** The protocol text is complete enough to implement and compare, but:

1. The algorithm, `Authorization` coverage, identifiers, timing and the registration proof format are proposals (§17).
2. The origin transition (D-063), API versioning and the instance inventory (OPEN 17–18) are unanswered.
3. The decision records and Feature 004 it was reconciled against are unpublished (§1.1).

D-059 and D-060 close the origin-takeover paths on paper; neither is implemented. After the items above: publish Feature 004, rebase or merge this branch, re-check, then continue with Spec Kit clarify, plan and analyze. Implementation, migration, retirement of agents and deployment each need separate approval.

## 20. References

RFC 9421; RFC 9530; RFC 8941; RFC 7517; RFC 7638; RFC 9110; [A2A v1.0.1](https://a2a-protocol.org/v1.0.1/specification/); `docs/decisions/ARCHITECTURE_DECISIONS.md`; `specs/001-*` to `specs/004-*`.
