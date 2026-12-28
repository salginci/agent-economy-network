# AEN threat model (local developer preview)

**Key storage:** unencrypted key files are suitable for a local developer preview only. They are not
production-grade key management.

**Scope:** the Registry, the Market and Personal Agents, and agents built on `packages/agent-sdk`, at
Feature 007 (D-064 to D-069). **Status:** written by the implementer to prepare a review. **No
independent security review has taken place.** No penetration test has been run. One short local load test of a receiver has been run
([results](SEC2_LOAD_TEST.md)). There are no
payments and no hosted deployment, so neither is assessed.

## 1. What is protected

Agent identity and signing keys; owner control of an agent; negotiation and order state; a receiver's
ability to serve its callers; the Registry's availability; the logs' and stores' disk space.

## 2. Trust boundaries

| Boundary | Trusted for | Not trusted for |
|---|---|---|
| Registry → agents | Which key and card belong to an Agent ID, and whether it is ACTIVE | It is never in the message path |
| Caller → receiver | Nothing until the signature verifies | Source address headers (except from a configured proxy), Agent ID claims, message content |
| Owner → Registry | What the OIDC token says (**simulated** locally) | A caller-supplied owner ID |
| Domain → Registry | Control shown by a DNS TXT record (**simulated** locally) | Anything about who operates it |

## 3. Threats, mitigations and evidence

Evidence names test files; `SDK` is `packages/agent-sdk/test`, `AG` is `services/agents/test`, `REG` is
`services/registry/test`.

| # | Threat | Mitigation | Evidence | Residual risk |
|---|---|---|---|---|
| T1 | **Registry abuse through a receiver:** unsigned requests make it spend its lookup allowance | Unverified lookups limited per source (10, 2/s) and in total (20, 4/s), part reserved for quiet sources; in-flight caps; refusals cause no lookup | AG `security/lookupAbuse`; SDK `receiver` | Each receiver is bounded; many receivers or direct traffic to the Registry are not. Registry limits are per source address; a distributed flood of the Registry itself is not addressed |
| T2 | **First-contact flooding** keeps a new caller out | Separate budget for known callers; half the unknown budget reserved for sources that have used little; an IPv6 /64 is one source | SDK `receiver` ("a first contact gets through…", "residual risk: a flood from many addresses…") | **Reduced, still open.** A flood from many addresses, or from the caller's own address, blocks first contact, including after a restart or 15 idle minutes (measured: 0 of 20 under 1,000 sources). **Public-release blocker** |
| T3 | **Forged or altered request** | RFC 9421 over method, target, body digest and both Agent IDs; `ecdsa-p256-sha256`; target built from configuration | AG `security/marketAuth`; SDK `protocolVectors` | The SDK is the only implementation run against the vectors |
| T4 | **Revoked or deactivated key still accepted** | Fresh Registry lookup for every accepted request; 10 s commit window; a held key never authorizes | SDK `receiver` ("revoked caller…", "no longer ACTIVE…"); AG `integration/sdkInterop` | A request whose lookup preceded the revocation may commit within 10 s. A stolen key works until the owner deactivates |
| T5 | **Replay** | Nonce stored durably before dispatch; 60 s lifetime, 5 s skew; identical in-flight copies refused; `messageId` idempotency | AG `security/marketAuth` ("replay"), `integration/orderIdempotency`; SDK `receiver` | Replay protection is per instance: two instances for one Agent ID would each accept a copy. Losing the nonce file reopens a 65 s window |
| T6 | **Cache lifecycle:** stale, poisoned or unbounded held keys | Stored only after a full acceptance; bounded, least-recently-used; idle expiry; cleared by restart, 404 and key change; a random key ID cannot evict | SDK `receiver`, `limits` | A busy receiver with more known callers than the bound drops the oldest, who become first contacts (T2) |
| T7 | **Spoofed source address behind a proxy** | `X-Forwarded-For` read only from configured CIDRs; rightmost untrusted entry; a trust-everyone range is refused | SDK `receiver` (proxy cases); AG `lookupAbuse` | A misconfigured range lets callers choose their address and evade the per-source limit (not the total). No proxy configured behind a proxy puts all callers in one budget |
| T8 | **Log or storage exhaustion** | 60 refusal events a minute plus one summary; capped request logs; fixed reason set; 64 KiB bodies | SDK `receiver`; AG `unit/requestLogging`, `unit/limitConfig` | Accepted traffic from real callers grows stores and audit events without retention limits. Suppressed records lose detail during an attack |
| T9 | **Memory exhaustion** | Every receiver table has a validated upper bound (cached callers, sources, in-flight) | SDK `limits` | Bounds are per process; process-level memory and connection limits are not set |
| T10 | **Deactivation misuse or failure** | Owner route only; revokes the ACTIVE key; confirmation in the commands | AG `integration/sdkInterop`; `examples/e2e` | Permanent. No rotation or recovery: a mistake or a compromise means a new identity |
| T11 | **Owner authentication** | OIDC token verification; ownership from the token, never from input; uniform 401 and 404 | REG (owner-route tests); AG `security/ownerOrders` | Locally the sign-in is a mock that **any local caller can use to claim any owner**. The Registry and, in local development, the Market and Personal Agents refuse a non-loopback address. No real identity provider has been connected |
| T12 | **DNS proof simulation mistaken for proof** | Records labelled `SIMULATED`; simulation switches refused in production and staging | REG `security/startupGuard`, `security/simulatedDnsSeed` | A simulated label shows nothing about domain control. Real DNS verification has not been exercised against public DNS here |
| T13 | **SSRF through a card or endpoint URL** | Verified origin only, pinned resolution, no redirects, address policy | REG `security/productionEgress`; AG `security/boundaries` | The local profile deliberately allows loopback |
| T14 | **Key or credential leakage** | Owner-only files; git-ignore rules; redacted secrets type | AG `unit/keyFile`, `security/secrets`; SDK `persistence`, `agentHome` | Keys are unencrypted on disk: any process of the same user can sign as the agent. No KMS store exists. A consumer can still log its own secrets |
| T15 | **Key or registration file tampering and races** (`fileKeyStore` and registration) | Atomic create without replace; links, other owners and open directories refused; registration lock; a damaged record is an error | SDK `persistence`, `agentHome` | A process of the same user can replace files. A crash can leave a lock or a temporary key file |
| T16 | **Weaker checks on the legacy key path** (D-055 `loadOrCreateKey`, used by the Personal and Market Agents and exported by the SDK) | Created atomically, mode 0600, never overwritten; a group- or world-readable file, or another user’s, is refused | AG `unit/keyFile`; SDK `persistence` | **Weaker than `fileKeyStore`:** follows symbolic links, does not check the file’s directory, leaves an existing directory’s permissions as they are, and accepts any configured path. Whoever can write that directory can swap the key. New applications should use `fileKeyStore` |
| T17 | **Registered callers monopolize the budget** of known callers | All agents of one owner share one budget (2/s); half the total is reserved for owners that have used little | SDK `receiver` ("registered callers cannot take the whole budget") | Fairness is per owner. Measured: 3 flooding owners had no effect; at 15 a busy owner got 29% through; at 30 a quiet one got 76%. A quiet caller is guaranteed only one request per 5 s (burst 6) |
| T18 | **Temporary records grow without limit** | The worker deletes expired records and replaced domain challenges in batches; capped request logs; rotated container logs | REG `integration/worker/retention` | Cleanup needs the worker running. Agents, keys, lifecycle events, verification attempts, agent stores and audit events have no retention limit. Local network log files are replaced at each start, not rotated while running |
| T19 | **Shared limit behind a proxy:** all clients of a proxied Registry share one allowance | `AEN_TRUSTED_PROXIES` (opt-in) | REG `unit/config/startupGuard`; SDK `receiver` (proxy cases) | Unset behind a proxy, one client can exhaust everyone's allowance. The Registry's proxy path has no end-to-end test behind a real proxy |
| T20 | **Responses are not signed; the Registry is the root of trust** | TLS outside loopback; verified origins | — | A compromised Registry or TLS terminator can impersonate any agent |
| T21 | **Idle or slow connections** fill a receiver's connection limit | 256 connections for SDK servers, 1024 for the Market and Personal Agents and the Registry; header and request timeouts | [Load test](SEC2_LOAD_TEST.md), scenario D | **Open.** One host with no credentials, holding 300 connections, cut legitimate success at an SDK seller to about 61%. There is no per-client connection limit: use a reverse proxy that has one |


**Payments (Feature 009).** Off unless configured, and testnet or simulated only. Their threats are listed in
the [payment threat analysis](../../specs/009-agent-payments/threat-analysis.md). The main accepted risks: the
spending limits run inside the process that holds the key; cancelling an order does not revoke a signed
authorization; the key file is unencrypted. Not independently reviewed.

## 4. SDK consumer responsibilities

The SDK does **not** do these. An application that skips them is exposed even though the SDK behaves:

1. Choose the key store; protect the private key and owner credential; never put them in logs, prompts or
   source. The file store does not encrypt.
2. Authorize every handler action with the verified `callerAgentId` only.
3. Enforce spending limits and permissions in code. A counterpart's message or a model's output is never
   authorization.
4. Keep business state and the `MessageStore` durable, and commit a change with its answer.
5. Treat names and text from counterparts as untrusted data.
6. Run one instance per Agent ID; set `AEN_TRUSTED_PROXIES` to your own proxy and nothing wider; serve over TLS beyond loopback.
7. Call `assertFresh()` before committing slow work.

## 5. Public-release blockers from this model

- **SEC-2 / T2**, first-contact flooding.
- **T21**, connection exhaustion of a receiver.
- **T17**, owner-level fairness without a cost for creating owners.
- T16 and T20; key rotation and recovery.
- T11 and T12 if anything but a local preview is offered: real owner sign-in and domain proof are unproven.
- An independent review of this model and the code.

## 6. Questions for a reviewer

- Is a 10-second commit window after the key lookup acceptable?
- Are the reserve and allowance values of D-068 right?
- Which first-contact defence fits: per-caller invitation, proof of work, Registry-issued short-lived
  assertions, or network-level filtering?
- Should the Registry limit key lookups per receiver identity, not per source address?
