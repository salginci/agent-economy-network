# Feature 006: Bring Your Own Agent

**Status:** Approved by the owner, 2026-12-24 (M2). **Commit order:** this specification and D-065 to D-067 are committed first. The packages, tests, examples,
scripts and guides it names (`packages/`, `examples/`, `scripts/`, `docs/guides/`, `docs/protocol/`,
`docs/security/`) arrive in the three commits that follow, so some references do not resolve at the first
commit alone.

**Decisions:** D-065, D-066 and D-067, with D-055 as amended by
D-064 and D-065. Where this file and a decision differ, the decision wins.

## Intent

An independent developer can connect their own agent to AEN: register it, publish its Agent Card, find
another agent, communicate with signed A2A requests, negotiate, order, and inspect and end its lifecycle.

## Scope

In scope: receiver protections that mitigate SEC-2 (established callers keep communicating; first-contact
flooding remains, D-066); a Node.js SDK; seller
selection; a buyer and a seller example; lifecycle commands; developer and protocol documentation.

Out of scope: payments; key rotation, recovery and migration; multiple receiver instances per Agent ID;
publishing a package; SDKs in other languages; marketplace ranking; cloud deployment; any Registry API change.

## Requirements — receiver protection (SEC)

| ID | Requirement |
|---|---|
| SEC-01 | Every accepted request is preceded by one fresh Registry key lookup. A held key only rejects or prioritizes. |
| SEC-02 | Unverified requests are limited per source address (burst 10, 2/s) and in total (burst 20, 4/s). Changing Agent ID or key does not bypass the total. |
| SEC-03 | Verified-by-held-key requests use a separate budget: total burst 40, 14/s; per caller burst 10, 2/s. |
| SEC-04 | At most 8 unverified and 16 total lookups are in flight. |
| SEC-05 | A refused admission is 429 with `Retry-After`; it causes no lookup and no state change. |
| SEC-06 | With a held key, a bad signature, a used nonce, or a request identical to one still in flight is 401 with no lookup. |
| SEC-07 | The held-key cache has at most 1000 entries (least recently used evicted), expires 15 minutes after the last accepted request, and is empty after restart. A 404 removes the caller's entry; a different ACTIVE key ID removes a stale entry only. |
| SEC-08 | The source address is the socket peer. `X-Forwarded-For` is read only when the peer is in a configured trusted-proxy CIDR list (default empty): the rightmost address not in the list. A malformed value falls back to the peer. |
| SEC-09 | At most 10,000 source buckets and 1000 caller buckets are kept. |
| SEC-10 | At most 60 refusal events per receiver per minute are stored; the rest are counted by reason (a fixed set) and written as one summary event per minute. |
| SEC-11 | HTTP request logging is capped per minute with a count of suppressed records. No log or event holds a key, token, signature, nonce or body. |
| SEC-12 | A buyer treats 429 as "seller unavailable", not as an invalid response. |

## Requirements — SDK (SDK)

| ID | Requirement |
|---|---|
| SDK-01 | `packages/agent-sdk` holds the single implementation of signing, verification, receiver limits, card checks and the negotiation and order contracts. The existing agents use it. |
| SDK-02 | Identity: obtain a signer from the application’s key store, register, request verification, read status, deactivate. |
| SDK-03 | Receiving: verify inbound requests with SEC-01 to SEC-10, framework independent. |
| SDK-04 | Agent Card: build, serve, fetch, check. |
| SDK-05 | Buyer operations: quote, counter, accept, reject, cancel negotiation, get task, place order, order status, cancel order. Each is preceded by the D-058 bootstrap. |
| SDK-06 | Seller operations: parse and validate A2A requests and route them to handlers the application supplies. |
| SDK-07 | No LLM dependency and no pricing, purchasing or negotiation strategy. Duplicate-message and business state belong to the application, through interfaces. The SDK writes only what KEY-01 to KEY-08 allow. *(Amended by D-067; see DEV-1.)* |
| SDK-08 | The `AEN-Signature` profile is unchanged. |

## Requirements — persistence and keys (KEY, D-067)

| ID | Requirement |
|---|---|
| KEY-01 | The application supplies the `KeyStore`. It returns a signer, never a private key. |
| KEY-02 | A key is created only by an explicit create operation (`register`), and a missing key is never replaced silently. |
| KEY-03 | The file store writes an owner-only file in an owner-only directory, complete or not at all, and never overwrites. It does not encrypt, and the documentation says so. |
| KEY-04 | The file store reads and writes one fixed name and refuses links, other users' files and open permissions. |
| KEY-05 | Registration metadata is in its own file and holds no secret. A damaged file is an error, not "not registered". |
| KEY-06 | Concurrent creation gives one key; concurrent registration of one data directory is refused. An interrupted registration leaves its lock, and the recovery is documented. |
| KEY-07 | No error or log holds key material, a credential or a signer's error. |
| KEY-08 | The replay store file is owner-only. Verify, status and deactivate need no private key. |

The exact behaviour is [contracts/persistence.md](contracts/persistence.md).

## Requirements — seller selection (SEL)

| ID | Requirement |
|---|---|
| SEL-01 | Exclude the caller, then check at most the 10 lowest Agent IDs with the negotiation skill. The Registry lists by Agent ID and one page of 20 is read. |
| SEL-02 | A candidate qualifies when it is ACTIVE, has a qualifying endpoint and its live card passes the checks. Every rejection has a reason. A caller that runs the D-058 bootstrap before every message (the Personal Agent) may leave the live card check to it when only one candidate remains, including an explicitly named one (C-003). |
| SEL-03 | With no criteria, choose the lowest qualifying Agent ID and report the others. |
| SEL-04 | An explicit Agent ID is checked alone; no other agent is ever used in its place. If it does not qualify at selection, selection fails with `CHOSEN_SELLER_UNAVAILABLE`. If a deferred live card check (SEL-02) fails instead, the negotiation fails with that reason and nothing is sent. |
| SEL-05 | A custom function may choose among qualifying candidates only. Choosing anything else fails. |
| SEL-06 | Selection does not negotiate. |

## Requirements — examples, lifecycle and documentation

| ID | Requirement |
|---|---|
| EX-01 | `examples/seller-agent` and `examples/buyer-agent` import only the SDK among AEN packages, with their own configuration and keys. |
| EX-02 | Together they register, publish cards, discover, negotiate, order, query and cancel against the local network. |
| LC-01 | Status reports registration state, discoverability, signing-key eligibility, card reachability and whether the agent can communicate. |
| LC-02 | Deactivation uses the existing owner route, which revokes the ACTIVE key, and requires explicit confirmation. |
| DOC-01 | A developer guide and a language-independent protocol document with test vectors that match the code. Implemented and planned are kept apart; the first-contact limitation is stated. |

## Requirements — hardening (D-066)

| ID | Requirement |
|---|---|
| CFG-01 | An operator can set the four limits (cached callers, idle expiry, source addresses, log records per minute) without changing code. Defaults: 1000, 900 s, 10,000, 120. |
| CFG-02 | Each limit has a fixed accepted range. A value outside it, or not a whole number, stops startup. |
| SEC-13 | Limits, cache and replay store belong to one receiver instance. Several instances for one Agent ID are not supported, and the documentation says so. |
| IND-01 | The SDK and everything it imports at run time or in its types contain no import of the Registry service. |
| IND-02 | The SDK builds to JavaScript with type declarations and can be installed outside this repository from local tarballs. |
| IND-03 | A consumer check installs it in an empty directory, type-checks against it and runs it. |
| IND-04 | Shared protocol code has one implementation; the Registry's behaviour and the `AEN-Signature` profile are unchanged. |
| EXT-01 | Automated tests cover, for the examples: registration, card publication, discovery, signed A2A, negotiation, order, status, cancellation, deactivation, errors and an unavailable agent. |
| EXT-02 | The seller example's in-memory state is stated where it is run; it is not presented as production-ready. |
| TM-01 | A threat model lists threats, mitigations, the tests that show them, and residual risks. It does not claim independent review. |

## Deviations and notes

| # | Requirement | Deviation | Disposition |
|---|---|---|---|
| DEV-1 | SDK-07 as first approved: "The only state the SDK stores is replay nonces" | The SDK also wrote the private key and `registration.json`, and re-created a missing key | **Resolved by D-067** at the owner’s direction: requirement amended, persistence made explicit behind `KeyStore` |
| DEV-2 | SEL-02 | A sentence about the Personal Agent was added during implementation. Reviewed against D-065, C-003 and explicit selection: SEL-01, 02 and 04 now state the behaviour, including the deferred check. The review also found the caller occupying one of the 10 places; fixed | Wording approved by the owner, 2026-12-24 |
| DEV-3 | Constitution II and the Spec Kit stage order | `plan.md` and `tasks.md` were written after most of the implementation; the specification came first | Cannot be undone; recorded |

## Success criteria

| ID | Criterion |
|---|---|
| SC-01 | Under an unverified flood, an established caller's requests succeed. |
| SC-02 | A never-seen caller succeeds under a flood from one other address, and may be refused under a distributed flood or from the flooding address (accepted limitation). |
| SC-03 | Cache, buckets, counters and stored refusal events stay within their bounds under a flood. |
| SC-04 | The examples complete the journey using the SDK only. |
| SC-05 | The Feature 002, 003 and 005 suites and the M1 Quickstart still pass. |

## Evidence by requirement

`SDK/` is `packages/agent-sdk/test/`, `AG/` is `services/agents/test/`, `E2E` is
`examples/e2e/test/journey.test.ts`.

| Requirements | Evidence |
|---|---|
| SEC-01–04, 06, 07 | SDK/receiver.test.ts; AG/security/lookupAbuse.test.ts |
| SEC-05, 08–10 | SDK/receiver.test.ts, SDK/limits.test.ts; AG/security/lookupAbuse.test.ts |
| SEC-11 | AG/unit/requestLogging.test.ts |
| SEC-12 | AG/integration/sdkInterop.test.ts, orderPlaceClassification.test.ts |
| SEC-13 | Documented limitation: guide, threat model (nothing to test) |
| SDK-01, 05, 06, 08 | AG/integration/sdkInterop.test.ts; SDK/protocolVectors.test.ts; the Feature 002, 003 and 005 suites |
| SDK-02–04 | E2E; SDK/receiver.test.ts |
| SDK-07 | Review of dependencies |
| KEY-01–08 | SDK/persistence.test.ts, agentHome.test.ts; AG/integration/sdkInterop.test.ts; E2E; KEY-06 also SDK/registrationProcess.test.ts and AG/integration/registrationRecovery.test.ts |
| SEL-01–06 | SDK/selection.test.ts; AG/integration/sdkInterop.test.ts, discovery.test.ts |
| CFG-01, 02 | SDK/limits.test.ts; AG/unit/limitConfig.test.ts, requestLogging.test.ts |
| IND-01–03 | scripts/sdk-consumer-check.sh; lint rule in the SDK and protocol packages |
| IND-04 | The Registry suite, unchanged but for one data path |
| EX-01, 02, LC-01, 02, EXT-01 | E2E; examples/*/test/ |
| EXT-02 | examples/seller-agent/README.md; examples/seller-agent/test/shop.test.ts (restart) |
| DOC-01 | SDK/protocolVectors.test.ts |
| TM-01 | docs/security/THREAT_MODEL.md |

## Verification

CFG and IND: `packages/agent-sdk/test/`, `services/agents/test/`, `scripts/sdk-consumer-check.sh`. EXT:
`examples/`. TM: `docs/security/THREAT_MODEL.md`.

SEC: `services/agents/test/security/lookupAbuse.test.ts` and `packages/agent-sdk/test/`.
SEL and SDK: `packages/agent-sdk/test/` and `services/agents/test/integration/sdkInterop.test.ts`. EX and LC:
`scripts/byoa-check.sh`. SC-05: existing suites and `scripts/quickstart-check.sh`.
