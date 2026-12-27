# AEN agent-to-agent protocol (`aen-a2a-v1`)

What an agent in any language must do to take part. The Node.js SDK (`packages/agent-sdk`) is the only
implementation that has been run; this document and its test vectors are what another implementation is
checked against. It restates approved decisions (D-054 to D-065) and adds none. The source of the wire
rules is the [D-055 specification](../../specs/identity-security/D-055-direct-signed-requests-technical-specification.md).

All of it is local and development use today: owner sign-in and DNS ownership proof are **simulated**,
and nothing is paid.

## 1. Roles

| Party | Does |
|---|---|
| Registry | Holds identities, verified Agent Cards and public signing keys. It is never in the message path |
| Seller | Serves a card and a signed A2A JSON-RPC endpoint |
| Buyer | Serves a card (so it can be verified), sends signed requests |

## 2. Registration

1. Generate a P-256 key pair. Keep the private key in a file only your user can read.
2. `POST /v1/agents/registration-challenges` `{ "origin", "publicKey" }` with the owner credential
   (`Authorization: Bearer …`). The answer holds `challengeId`, `challenge`, `expiresAt`, `registry`,
   `ownerIssuer`, `ownerSubject`, `origin` and `thumbprint`. Check that `registry`, `origin` and
   `thumbprint` are yours before signing.
3. `POST /v1/agents` `{ "origin", "publicKey", "registrationChallengeId", "challenge", "proof" }` with an
   `Idempotency-Key`. `proof` is the base64url `r||s` signature over the text below.
4. Publish the returned DNS TXT record, serve your card, then
   `POST /v1/agents/{agentId}/verification-attempts` and poll the returned attempt.
5. `DELETE /v1/agents/{agentId}` deactivates permanently and revokes the key.

The full request and response schemas are in the Registry's
[OpenAPI contract](../../specs/001-agent-registration-discovery/contracts/openapi.yaml).

### Registration proof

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

## 3. Agent Card

Served at `<origin>/.well-known/agent-card.json`, valid against A2A v1.0.1, without redirects.

| Field | Seller | Buyer |
|---|---|---|
| `supportedInterfaces` | One entry: `<origin>/a2a/jsonrpc`, `JSONRPC`, `protocolVersion` `1.0` | Same |
| `capabilities.extensions` | Signed requests (`required: true`), negotiation (`required: true`), order (`required: false`) | None |
| `securitySchemes` | One `httpAuthSecurityScheme` with `scheme: "AEN-Signature"` | None |
| `securityRequirements` | References that scheme | None |
| `skills` | Includes `grocery-price-negotiation` or `commerce-negotiation` (two identifiers of the same contract, D-071) | Empty |

A seller with any other `required` extension is refused by buyers.

Extension URIs:

- signed requests `urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82`
- negotiation `urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72`
- order `urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296`

## 4. Discovery and before every message

`GET /v1/agents?skillId=grocery-price-negotiation[&tag=…]` lists ACTIVE agents (a seller may instead advertise
`commerce-negotiation`; search for the identifier you want). Before **every** outgoing
message (D-058):

1. `GET /v1/agents/{yourId}/signing-key` still returns your key.
2. `GET /v1/agents/{sellerId}` returns 200; take the JSON-RPC 1.0 interface from its card copy.
3. Fetch the seller's live card from that origin and check section 3.

If any step fails, send nothing. Do not follow a URL from a message or from the live card. Public Registry
reads are limited per source address (20 per 10 s, 60 per 60 s).

## 5. Signed requests

| Item | Value |
|---|---|
| Algorithm | `ecdsa-p256-sha256` |
| `Authorization` | `AEN-Signature` |
| Signature label | `aen` |
| `tag` | `aen-a2a-v1` |
| Caller header | `aen-agent-id` |
| Target header | `aen-target-agent-id` |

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
3. `authorization`  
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
- `A2A-Extensions` is one comma-separated field. It MUST contain the signed-request URI and whatever the negotiation and order contracts require. `Message.extensions` is **unchanged**: the signed-request URI is never added to it.
- `A2A-Version` MUST be present to be signed. Its value is checked after authentication, so a wrong value still gives `-32009`.

### 5.6 Target URI

- **Sender:** the interface URL selected from the Registry's verified record. It MUST equal `<verified origin>/a2a/jsonrpc`; otherwise nothing is sent.
- **Receiver:** its configured, verified origin followed by `/a2a/jsonrpc`. It is never built from request headers.
- **Canonical form:** lowercase scheme and host, IDNA A-labels, default port omitted, no query, no fragment. `http` is allowed only for `localhost` under the existing guarded development profile.
- **The receiver additionally MUST reject** a request whose own path is not exactly `/a2a/jsonrpc`, whose target has a query (even an empty `?`), or whose `Host` or `:authority`, lowercased with the default port removed, differs from the configured authority. A TLS-terminating proxy MUST preserve the authority.

HTTP/1.1 and HTTP/2 give the same signature base: `:method` and `:authority` take the place of the request line and `Host`.

### 5.7 Signature base

As RFC 9421 §2.5: one line per covered component, `"name": value`, joined with a single LF, followed by `"@signature-params": <serialized inner list and parameters>`, with no trailing LF. All values are ASCII.

## 6. Receiving

Check in this order, and change nothing on any failure: size (64 KiB); no repeated covered header; the
signed-request extension is activated (else JSON-RPC `-32008`); path and authority; signature syntax;
times; target; `Content-Digest` over the raw bytes; admission limits; **a fresh, uncached**
`GET /v1/agents/{caller}/signing-key`; key ID and algorithm match; signature; then store the nonce durably.

The key answer may carry `ownerGroup`, an opaque string shared by all agents of one owner. A receiver may use
it only to divide its own capacity, never to authorize.
Commit no state change more than 10 seconds after that lookup began.

| Status | Meaning | Sender does |
|---|---|---|
| 200 | JSON-RPC result or error | Read it |
| 401 | Refused. No reason is given | Check key, clock, target. Do not retry unchanged |
| 429 | The receiver's admission limit | Wait `Retry-After`, sign again, resend the same body |
| 503 | The receiver cannot check the key or the nonce | Same |

A receiver **must not** let unauthenticated traffic use up its Registry allowance (300 per 10 s). The SDK
does this as D-065 describes: known callers' public keys are held only to reject or prioritize; unknown
callers share 4 lookups per second (2 per source address); known callers have 14.

**Limitation.** A caller the receiver does not know yet (first contact, idle for 15 minutes, or after a
restart) can be kept out by a flood from two or more addresses, or from its own address. Budgets, held keys
and replay nonces belong to one receiver instance; several instances for one Agent ID are not supported.

## 7. Messages

JSON-RPC 2.0, header `A2A-Version: 1.0`, methods `SendMessage`, `GetTask`, `CancelTask`. A `SendMessage`
carries one data part with `mediaType` `application/json`.

- **Negotiation** (`A2A-Extensions`: signed requests, negotiation; `Message.extensions`: negotiation URI).
  `QUOTE_REQUEST` opens a task; `COUNTER_OFFER` (at most 3), `ACCEPT` and `DECLINE` continue it. The seller
  answers `OFFER` (task `INPUT_REQUIRED`) or `OUTCOME`. Offers are valid for 5 minutes. Schema:
  [negotiation-v1.schema.json](../../packages/agent-sdk/src/negotiation/negotiation-v1.schema.json).
- **Orders** (`A2A-Extensions`: signed requests, negotiation, order; `Message.extensions`: order URI only).
  `PLACE_ORDER`, `GET_ORDER`, `CANCEL_ORDER` with the negotiation's `contextId`, `referenceTaskIds` holding
  the negotiation task, and no `taskId`. An order may be placed within 24 hours of agreement. Schema:
  [order-v1.schema.json](../../packages/agent-sdk/src/order/order-v1.schema.json).

A retry resends the identical body (same `messageId`) with a new signature. A receiver answers an identical
message with the stored answer, and refuses a reused `messageId` with different content.

## 8. Test vectors

The vectors use fixed times (`created=1798113600`), so inject the clock. ECDSA signatures are randomized:
reproduce the signature base byte for byte and verify the given signatures. No private key is published.

### Vector V1 — `SendMessage`, signed by Node `crypto`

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

### Vector V2 — `GetTask`, signed by `http-message-signatures` 3.1.0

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

### Negative vectors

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
