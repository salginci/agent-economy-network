# Architecture Decision Log

This file records initial decisions and current directions. More formal ADRs can be added as implementation choices accumulate.

## D-001 — AEN is a live demonstration and reference implementation
**Status:** Accepted

The initial goal is to demonstrate autonomous economic interactions live, not to launch a commercial product. Deferred production concerns are documented as future work.

## D-002 — Canonical AEN Agent ID
**Status:** Accepted direction

AEN owns a stable canonical agent identity. External registry identifiers and runtime endpoints map to it rather than replacing it.

Refined for the Agent Registry by D-010.

## D-003 — Separate technical registry and commerce registry
**Status:** Accepted direction

Technical discovery metadata and business/commercial profile data are separate domains.

Refined for the Agent Registry by D-011.

## D-004 — Cloud-agnostic agent runtime
**Status:** Accepted principle

AEN platform services may initially run on one cloud. Participating agent runtimes should remain independently deployable.

## D-005 — Protocol composition
**Status:** Accepted principle

A2A, MCP, AP2, and x402 have distinct roles and should be composed rather than treated as interchangeable.

## D-006 — Base and USDC for selected live settlement
**Status:** Accepted demonstration direction

The demo should include real USDC transfers on Base. Wallet provider, wallet type, signing model, and mainnet rollout controls remain implementation decisions.

## D-007 — Market Agent procurement allocation
**Status:** Accepted for demo scenario

The Market Agent initially allocates 20% of sales revenue to procurement. This is not a finalized accounting or treasury model.

## D-008 — Simulated fulfillment is labelled
**Status:** Accepted

Physical fulfillment can be simulated in the first demonstration. The UI and narrative must identify simulated actions.

## D-009 — Agent Registry technology baseline
**Status:** Accepted (2026-12-09, Feature 001)

The Agent Registry uses:
- Node.js 26 LTS and TypeScript, with Fastify v5;
- PostgreSQL 18.x, which is also the Testcontainers test image;
- the npm `undici` package, imported directly and not through global fetch;
- `tr46` 6.x with strict UTS #46 options;
- `ipaddr.js`, supplemented by the IANA special-purpose address registries;
- Ajv with a pinned, locally stored A2A v1.0.1 Agent Card schema;
- `jose` for OIDC/JWT and Pino with secret and token redaction;
- Vitest and Testcontainers for tests.

Exact package versions are pinned in dependency files when implementation begins, after a compatibility check with Node.js 26. The PostgreSQL client `pg` and the migration tool `node-pg-migrate` were approved by the owner on 2026-12-09. Their exact versions are pinned in T002 after a Node.js 26 compatibility check and a local smoke test covering connection, migration up/down, and PostgreSQL 18 via Testcontainers. No alternative migration tool is to be selected. Details: `specs/001-agent-registration-discovery/plan.md` and `research.md`.

## D-010 — Canonical Agent ID format and lifecycle
**Status:** Accepted (2026-12-09, Feature 001; refines D-002)

- **Format:** Agent IDs are UUIDv7 and opaque to clients. The approximate creation-time leakage is an accepted trade-off.
- **Origin changes:** the ID never changes when the agent's origin changes; the change only requires fresh verification.
- **Deactivation:** owner deactivation is permanent. The ID is kept as a tombstone and never reused or reactivated. The tombstone retains only the ID, the owner principal (issuer and subject), the last normalized origin, and the creation and deactivation timestamps.
- **Origin reuse:** a tombstone does not reserve its origin. Re-onboarding creates a new ID.

## D-011 — Agent Card authority vs AEN Commerce Profile
**Status:** Accepted (2026-12-09, Feature 001; refines D-003)

The A2A Agent Card is authoritative for technical agent metadata. The AEN Commerce Profile is authoritative for commercial information: offerings, prices, terms, seller-facing presentation, and fulfillment. These are separate registries. Neither overwrites the other, and they are linked by the canonical Agent ID.

## D-012 — Owner-triggered agent verification model
**Status:** Accepted (2026-12-09, Feature 001)

- **Registration:** issues a DNS TXT challenge and starts no verification.
- **Attempts:** each explicit owner request queues at most one attempt. The attempt checks the DNS TXT proof first, then fetches and validates the Agent Card. There are no automatic retries, polling, or scheduled requests.
- **Limits:** one queued or running attempt per agent, and five started attempts per challenge. An attempt is counted when the worker claims it.
- **Renewal:** a challenge can be renewed only after it expires or reaches the limit.
- **Single-use:** a challenge is consumed only by successful activation.
- **Re-verification:** an ACTIVE agent is re-verified only by changing its origin.
- **Activation:** an atomic database transaction allows one ACTIVE agent per origin. A conflict is reported as the attempt result `ORIGIN_CONFLICT`. Deactivation always takes precedence over a later activation.

## D-013 — Origin normalization and hostname eligibility
**Status:** Accepted (2026-12-09, Feature 001)

- **Normalization:** origins are normalized to `https://<lowercase-ascii-hostname>`. This uses WHATWG URL parsing plus strict UTS #46 checks. IP literals, non-443 ports, paths, queries, fragments, and user information are rejected.
- **Eligibility in production:** the Registry rejects single-label names, `localhost` and `*.localhost`, names under the IANA Special-Use Domain Names registry (a pinned snapshot), and `.internal` (ICANN private use).
- **Local exception:** `http://localhost[:port]` only, in explicitly enabled local or test environments that are never available in production. Ownership proof there is Simulated and labelled as such.

## D-014 — SSRF-safe outbound fetching
**Status:** Accepted (2026-12-09, Feature 001)

- **What is fetched:** only the derived Agent Card URL, by a dedicated worker egress module.
- **Address validation and pinning:** all resolved addresses are validated inside the connector's lookup, and the request fails if any address is not globally reachable (IANA special-purpose registries plus explicit deny ranges). The connection is pinned to the validated address, and the connected peer is re-validated.
- **Other controls:** redirects are never followed and proxy environment variables are ignored. Strict timeouts and size limits apply.
- **Localhost:** in local mode, `localhost` must resolve only to loopback, and the connected peer must be loopback.

## D-015 — supportedInterfaces authority trust policy
**Status:** Accepted (2026-12-09, Feature 001)

As an AEN trust policy, which A2A itself does not require, every Agent Card `supportedInterfaces[].url` must use the verified hostname and effective port. Production allows `https` only. Local mode allows `http` only, on the exact `localhost` authority. `ws` and `wss` are out of scope for Feature 001 (owner decision C-015, 2026-12-09). A2A JSON-RPC, gRPC (an HTTPS URL with `protocolBinding: GRPC`, never `grpc://`), and HTTP+JSON bindings are supported over those URLs. Paths are allowed. Credentials, fragments, other hosts, and other ports are rejected. AEN does not fetch interface URLs.

## D-016 — Registry service architecture
**Status:** Accepted (2026-12-09, Feature 001)

The Registry is one deployable service: an HTTP API plus a background verification worker, sharing one PostgreSQL database. PostgreSQL also backs the attempt queue and rate-limit counters. Uniqueness and concurrency rules are enforced by database constraints and locked transactions. No message broker or separate microservices are introduced for this feature.

## D-017 — Registry API conventions
**Status:** Accepted (2026-12-09, Feature 001)

- **Errors:** RFC 9457 problem responses with stable error codes.
- **Ownership:** owner operations on agents the caller does not own return 404.
- **Pagination:** discovery uses tamper-proof keyset pagination with no duplicates, and its traversal consistency limits are documented.
- **Rate limits:** configurable, with initial demo defaults.
- **Challenge storage:** only the challenge digest is stored for verification. An idempotent replay payload that must return the same challenge is stored separately, encrypted, with a 24-hour TTL, using keys kept outside source control and the database. Plaintext challenges are never stored or logged.

## D-018 — Registry audit trail
**Status:** Accepted (2026-12-09, Feature 001)

- **Retention:** verification attempt history and lifecycle events are append-only audit records. They are kept after deactivation, separate from the five-field tombstone (D-010).
- **Contents:** an explicit allowlist, applied where applicable: agent ID, event ID and type, timestamp, actor type, `fromStatus`/`toStatus` (agent lifecycle transition), attempt ID and number, `attemptStatus` (QUEUED, RUNNING, SUCCEEDED, FAILED, ATTEMPT_ABANDONED), result code, and `truthLabel` (LIVE, SIMULATED, EXPLORATORY, FUTURE). No free-form metadata.
- **Exclusions:** audit records never hold Agent Card snapshots, challenge hashes or plaintext, encrypted replay material, DNS TXT contents, HTTP response bodies, tokens, or secrets.
- **Visibility:** audit records are not exposed through public discovery APIs.

## D-019 — Registry build tooling and dependency-audit acceptance
**Status:** Accepted (2026-12-09, Feature 001)

**Tooling versions:** TypeScript stays at 6.0.3 and will not be upgraded to 7.x, because typescript-eslint 8.75.0 requires TypeScript `<6.1.0`. Testcontainers stays at 12.2.2 and is not downgraded.

**Runtime audit:** `npm audit --omit=dev` must stay clean. It reported 0 vulnerabilities on 2026-12-09.

**Accepted dev/test advisories:** seven moderate advisories in the development/test dependency chain are accepted temporarily. They are not suppressed, and `npm audit fix` is not run. They come from four GitHub advisories:

| Advisory | Package | Affected range | Installed |
|---|---|---|---|
| GHSA-3g3m-2fjr-6pw4 | glob | >=9.0.0 <13.0.7 | 10.5.0 |
| GHSA-c6wh-w8c3-cv3g | glob | <=14.0.5 | 10.5.0 |
| GHSA-g3hv-75wg-m249 | minimatch | >=7.0.0 <11.0.1 | 9.0.9 |
| GHSA-c859-jr93-m5j4 | minimatch | >=7.4.0 <=11.0.7 | 9.0.9 |

The seven flagged packages are glob, minimatch, archiver-utils@5.0.2, archiver@7.0.1, zip-stream@6.0.1, testcontainers@12.2.2 and @testcontainers/postgresql@12.2.2.

Dependency paths:
- `@testcontainers/postgresql@12.2.2 → testcontainers@12.2.2 → archiver@7.0.1 → archiver-utils@5.0.2 → glob@10.5.0 → minimatch@9.0.9`
- `testcontainers@12.2.2 → archiver@7.0.1 → zip-stream@6.0.1 → archiver-utils@5.0.2`

npm's only offered fix is a breaking downgrade to testcontainers 10.10.4. None of these packages is a runtime dependency of the Registry. Re-evaluate when Testcontainers releases a fixed version.

## D-020 — Registry configuration names and fail-closed startup guard
**Status:** Accepted (2026-12-09, Feature 001)

**Approved configuration names:**
- `AEN_AUTH_JWKS_URL`
- `AEN_REPLAY_SECRET_KEYS` (comma-separated `keyId:base64Key` pairs)
- `AEN_REPLAY_SECRET_ACTIVE_KEY_ID`
- `AEN_HTTP_HOST`
- `AEN_HTTP_PORT`
- `AEN_LOG_LEVEL`
- `AEN_CURSOR_SIGNING_KEY`

The existing `AEN_AUTH_ISSUER_ALLOWLIST`, `AEN_AUTH_AUDIENCE`, `AEN_ENVIRONMENT_PROFILE`, `DATABASE_URL`, and local-only switch names stay as they are.

**Startup guard:** the guard refuses to start in production or staging when any of these holds:
- a local-only switch is enabled;
- any required setting is missing: issuer allowlist, audience, JWKS URL, replay-secret keys, cursor signing key, or database URL.

## D-021 — Registry database role and integrity constraints
**Status:** Accepted (2026-12-09, Feature 001)

**Application role:** the Registry's privileges are granted to a NOLOGIN group role, `aen_registry_app`. Deployments grant it to their own login role.

**Grants by table:**
- `agent` and `verification_attempt` have no DELETE grant (tombstones and audit records).
- `lifecycle_event` has INSERT and SELECT only.

**Down migrations:** they revoke the application grants but never drop the shared PostgreSQL role.

**Additional integrity constraints**, approved with tests:
- the full tombstone null rule;
- non-deactivated agents carry their working fields;
- ACTIVE agents carry card and ownership data;
- tags are lowercase;
- challenge state fields are consistent;
- attempt claim fields are consistent;
- result-code format.

## D-022 — Public read rate-limit window semantics
**Status:** Accepted (2026-12-09, Feature 001; refines the R-11 public-read default)

**Limits:** public discovery and profile reads are limited per client IP by two independent fixed windows:
- 60 requests per 60-second window;
- 20 requests per 10-second window.

**How the windows work:**
- Windows are aligned to multiples of their length since the Unix epoch.
- Each request is counted in both windows, including requests that are rejected.
- A request is rejected when either window's count exceeds its limit.
- `Retry-After` is the number of seconds until every exceeded window resets (at least 1).
- Client IPs are stored only as SHA-256 hashes.

This is a fixed-window counter, not a token bucket.

## D-023 — Registration replay and counting rules (US1)
**Status:** Accepted (2026-12-09, Feature 001; recorded as C-016)

**Localhost:** `https://localhost` is rejected in every mode. Only `http://localhost[:port]` is accepted, and only under explicitly enabled local development.

**Rate-limit counting:** every authenticated registration request counts toward the 20/hour registration limit and the 30/hour owner challenge-issuance limit, including exact replays and 422 rejections. Per-agent challenge counts increase only when a challenge is created.

**Replay after challenge deletion:** an exact idempotent replay whose original challenge material is no longer available returns the new error code `IDEMPOTENCY_REPLAY_UNAVAILABLE` (HTTP 409). This covers a missing replay secret, or an original challenge that is no longer OPEN or has been deleted. The replay creates nothing and returns no obsolete challenge material. A different request with the same key still returns `IDEMPOTENCY_KEY_REUSED`.

## D-024 — A2A v1.0.1 schema provenance and interface protocol version
**Status:** Accepted (2026-12-10, Feature 001; closes IV-1)

**Schema sources:**
- **Structural validation artifact (non-normative):** the official A2A v1.0.1 JSON Schema published at `https://a2a-protocol.org/v1.0.1/spec/a2a.json`, with SHA-256 `ba4b702b5edbdcbfe972c272484eb38e1fcd72af3c0b7eaa114b50e97455d8dd`, retrieved 2026-12-09.
- **Normative protocol reference:** `specification/a2a.proto` at A2A commit `3303592588e388e62e0f69f701af531d2f4e3991` (tag v1.0.1), with SHA-256 `e195bf96ab630c69797851970203e1b2b6b19528f2e9803b7d904b91a5104016`.

AEN semantic validation supplements the schema against the official specification, covering the C-002 required fields and the size bounds.

**Interface protocol version:** `AgentInterface.protocolVersion` must be exactly `"1.0"` for this feature, and an Agent Card must declare at least one supported interface with `protocolVersion: "1.0"`. Values such as `"1.0.1"` or `"1.0.x"` do not satisfy the rule.

## D-025 — Additional AEN egress deny list (anycast and translation prefixes)
**Status:** Accepted (2026-12-10, Feature 001; refines D-014)

**Scope:** a conservative, AEN-specific security policy for this feature. These blocks are denied **even though IANA marks them "Globally Reachable: True"** in the special-purpose registries (IPv4 registry dated 2026-12-08, IPv6 registry dated 2025-10-09). They are not described as non-global.

**Why they are denied:** each is an anycast service, translation or overlay prefix, not a plausible host for an agent's own Agent Card.

| CIDR | IANA name and RFC | Rationale |
|---|---|---|
| 192.0.0.9/32 | Port Control Protocol Anycast, RFC 7723 | Shared protocol anycast, not an agent host |
| 192.0.0.10/32 | Traversal Using Relays around NAT Anycast, RFC 8155 | Shared protocol anycast |
| 192.31.196.0/24 | AS112-v4, RFC 7535 | DNS sink anycast |
| 192.52.193.0/24 | AMT, RFC 7450 | Multicast tunnelling relay anycast |
| 192.175.48.0/24 | Direct Delegation AS112 Service, RFC 7534 | DNS sink anycast |
| 64:ff9b::/96 | IPv4-IPv6 Translation, RFC 6052 | Embeds arbitrary IPv4 destinations; could reach internal IPv4 via NAT64 |
| 2001:1::1/128 | Port Control Protocol Anycast, RFC 7723 | Shared protocol anycast |
| 2001:1::2/128 | TURN Anycast, RFC 8155 | Shared protocol anycast |
| 2001:1::3/128 | DNS-SD Service Registration Protocol Anycast, RFC 9665 | Shared protocol anycast |
| 2001:3::/32 | AMT, RFC 7450 | Multicast tunnelling relay anycast |
| 2001:4:112::/48 | AS112-v6, RFC 7535 | DNS sink anycast |
| 2001:20::/28 | ORCHIDv2, RFC 7343 | Overlay identifiers, not routable host addresses |
| 2001:30::/28 | Drone Remote ID Protocol Entity Tags, RFC 9374 | Identifiers, not agent hosts |
| 2620:4f:8000::/48 | Direct Delegation AS112 Service, RFC 7534 | DNS sink anycast |

Every entry has a test.

## D-026 — Test-only egress overrides
**Status:** Accepted (2026-12-10, Feature 001)

**Production fetcher:** the factory (`createProductionFetcher`) accepts no address-policy override, no extra trusted CA and no port override. It always uses the strict policy, the system trust store and the URL's port.

**Test-only factory:** those overrides exist only in a test-support module (`test/support/testFetchers.ts`), which calls the internal fetch core directly.

**What can't activate them:** no environment variable, API input or production configuration. A test checks that no file under `src/` imports test support, so the production entry point cannot select the test factory.

## D-027 — Simulated DNS seeding channel (local development)
**Status:** Accepted (2026-12-10, Feature 001; design for T093)

The local seeding CLI talks to the worker's in-memory Simulated DNS resolver over a **Unix domain socket**:
- **When it exists:** only when the profile is `local` or `test` and `AEN_DNS_SIMULATED_ENABLED=true`. Production and staging already refuse to start with Simulated DNS enabled (D-020), so they can never create it.
- **Permissions:** the socket's directory is created owner-only (0700) and the socket itself is owner-only (0600).
- **No network control endpoint:** there is no TCP or HTTP endpoint.
- **Records:** kept in memory only, and proofs made with them are labelled SIMULATED.
- **Location (added 2026-12-10, T093; `AEN_DNS_SIMULATED_SOCKET_DIR` approved by the owner 2026-12-10):** `<os tmpdir>/aen-registry-<uid>/simulated-dns.sock` by default, or the directory named by `AEN_DNS_SIMULATED_SOCKET_DIR`. An existing directory owned by another user, or a non-socket file at the socket path, is refused. A stale socket from an earlier run is replaced.

## D-028 — Discovery filter semantics and shared public-read budget
**Status:** Accepted (2026-12-10, Feature 001; recorded as C-017)

- **Combined filters:** `skillId` and `tag` together are an agent-level AND. The agent must have the exact skill ID and carry the lowercased tag on at least one of its skills.
- **Validation:** empty filter values and unknown query parameters return HTTP 400.
- **Shared budget:** discovery and public-profile reads share one per-IP public-read budget (D-022 windows).

## D-029 — Agent row locks use FOR NO KEY UPDATE
**Status:** Accepted as an implementation detail (2026-12-10, Feature 001, US5 T083/T089)

- **Context:** a test reproduced a deadlock. Deactivation held the agent row with `FOR UPDATE` and waited to scrub an attempt row. Meanwhile a transaction that had locked that attempt row (the worker's failure path or the lease reaper) inserted a lifecycle event, and the event's foreign-key check needed a `KEY SHARE` lock on the agent row. PostgreSQL aborted the deactivation, which returned 500.
- **Decision:** every agent-row lock (owner-scoped lookup, verification request, claim, activation) uses `FOR NO KEY UPDATE`. Agent writers still serialize against each other, but foreign-key checks are no longer blocked. No transaction modifies `agent_id`.
- **Consequences:** deactivation precedence (D-012) is unchanged, and there is a regression test in `test/integration/concurrency/deactivation.test.ts`.

## D-030 — Deactivation terminates outstanding verification attempts
**Status:** Accepted (2026-12-10, Feature 001; recorded as C-018)

- **Context:** deactivation cleared each attempt's lease. A worker that crashed after deactivation could therefore leave its attempt RUNNING forever, out of reach of the lease reaper.
- **Decision:** within the deactivation transaction, under the agent row lock, every QUEUED or RUNNING attempt becomes FAILED with result code `AGENT_DEACTIVATED`.
  - Challenge reference, checked origin and lease are cleared.
  - A queued attempt stays uncounted (no attempt number). A running attempt keeps its number.
  - A `VERIFICATION_FAILED` event is written for each attempt, followed by `AGENT_DEACTIVATED`.
- **Audit actor attribution (owner-confirmed 2026-12-10):** both the `VERIFICATION_FAILED` events caused by a deactivation request and the resulting `AGENT_DEACTIVATED` event use `actorType = OWNER`. The owner initiated the operation; the system only executes its atomic state transitions. `SYSTEM` stays reserved for transitions with no owner request behind them (worker results, lease reaper, expiry sweep).
- **Observability (T099):** owner operations emit `owner_operations_total{operation, outcome}`, `agent_deactivations_total{from_status}` and one `AGENT_DEACTIVATED` attempt result per terminated attempt. They are recorded once, after the transaction outcome is known, with bounded labels, and are operational signals only: the lifecycle events stay the audit record.
- **Worker safety:** every worker write re-checks `status = 'RUNNING'` under the row lock. A worker that returns after deactivation therefore records nothing, never overwrites a terminal attempt and never activates the agent.
- **Unchanged:** the lock order stays agent → attempt → challenge, D-029 is kept, and no new attempt or agent state is introduced.
- **Also confirmed (C-018):**
  - Same-origin change → 400.
  - Renewal of an ACTIVE agent → 409 `AGENT_NOT_PENDING`.
  - Rejected and replayed authorized challenge-intent requests count toward the challenge limits.
  - Duplicate verification requests do not consume the five-started-attempts budget.
  - Unauthenticated and non-owner requests are rejected before any per-agent limit is reached.
  - `DELETE /v1/agents/{agentId}` has no dedicated rate limit; its contract 429 was removed (contract 0.3.5).

## D-031 — Pool error handling and test-container concurrency
**Status:** Accepted as implementation details (2026-12-10, Feature 001; analysis findings R1 and R2)

- **Pool errors (T100):**
  - **Problem:** pg-pool emits `error` when an idle client fails, for example when the database restarts. With no listener, Node treats this as an uncaught exception and the API or worker process crashes.
  - **Decision:** each production pool gets exactly one synchronous listener that cannot throw. It logs only `serviceRole`, `component`, `event` and a safe `errorCode` (an SQLSTATE or Node system code, otherwise `UNKNOWN`). The raw error, its message and stack, the connection string, host, client object, query, credentials, tokens and principals are never logged.
  - **Unchanged:** pg-pool still removes the failed client and opens a new one on demand, and query errors still reject their promises. The process does not exit and the pool is not recreated.
- **Test containers (T101):**
  - **Problem:** with one PostgreSQL container per test file, starting them all at once sometimes exceeded Docker's 30 s port-binding wait.
  - **Decision:** the integration, contract and security projects run together in one `sequence.groupOrder` group with `maxWorkers: 2`, so at most two containers run at once. Security joined the group in T090, when it gained a second container-backed file. Each container-backed file starts exactly one container. The per-file isolation model is kept, timeouts are unchanged, and no tests are skipped.
  - **Rejected:** a shared container, which would need a separate database or schema isolation design.

## D-032 — renewChallenge declares 400 for a missing or invalid Idempotency-Key (contract 0.3.6)
**Status:** Accepted (owner, 2026-12-10). Raised by T096; contract stays at 0.3.6; no runtime change.

- **Drift found:** the T096 contract audit validates every test-app response against the contract. It found that `renewChallenge` returns 400 when `Idempotency-Key` is missing or malformed, but the operation did not list 400. The contract already marks the header as required for this operation (`IdempotencyKeyRequired`), as it does for `registerAgent` and `changeAgentOrigin`, and those two operations do list `400 BadRequest`.
- **Change:** add `'400': BadRequest` to `renewChallenge` only. API behaviour is unchanged.

## D-033 — Local start commands with tsx
**Status:** Accepted (owner, 2026-12-10; finding P2, task T102)

- **Context:** the sources use NodeNext `.js` import specifiers, so plain Node cannot run `src/main.ts` or `src/worker/main.ts`. A `tsc` build would also have to copy the vendored data files (the A2A schema and the IANA snapshots).
- **Decision:**
  - `tsx` 4.23.15 is added as an exact-pinned **devDependency** only, through the existing npm lockfile. It was verified on Node 26.13.1 with TypeScript 6.0.3: it resolves `.js` to `.ts` and reads the data files from `src`.
  - Two npm scripts start the processes separately for **local development and demos**: `start:api` (`tsx src/main.ts`) and `start:worker` (`tsx src/worker/main.ts`).
- **Unchanged:** there is still no production start or build artefact, and the entry points and startup guard behave as before.
- **Not done:** npm 11 did not run esbuild's `postinstall` script (install scripts need explicit approval), and no approval was given. tsx runs from esbuild's platform-specific package (`@esbuild/darwin-arm64`), which was installed. The dev-only audit still shows the same 7 moderate advisories as in D-019; the runtime audit shows 0.

## D-034 — A2A binding and task-state mapping for negotiation
**Status:** Accepted (owner, 2026-12-10; Feature 002, P-1)

- **Binding:** JSON-RPC 2.0 over HTTP(S) with the standard operations `SendMessage`, `GetTask` and
  `CancelTask`. These were validated against A2A v1.0.1 (`a2a.proto` at the D-024 commit, checksum
  verified 2026-12-10) and its specification text. Every request carries `A2A-Version: 1.0`. One
  negotiation is one A2A task.
- **Two layers kept apart:** the A2A task state represents the protocol task lifecycle; the AEN
  negotiation outcome represents the commercial result. Both are reported, and neither is inferred
  from the other.
- **Mapping:**
  - offer awaiting the buyer → `TASK_STATE_INPUT_REQUIRED`;
  - `AGREED`, `NO_AGREEMENT`, `EXPIRED`, buyer decline, and a commercial rejection of an offer →
    `TASK_STATE_COMPLETED` (the negotiation task completed; the outcome is in the payload);
  - the seller refuses to perform the task (product not in the catalog, or removed before a new
    seller response can be produced) → `TASK_STATE_REJECTED`;
  - canceled → `TASK_STATE_CANCELED`;
  - seller-side internal error → `TASK_STATE_FAILED`.
  `SUBMITTED`, `WORKING` and `AUTH_REQUIRED` are not used.
- **Errors:** standard codes `-32001` to `-32009` and `-32602` with `google.rpc.ErrorInfo` reasons;
  HTTP 401 for token failures and 403 for a caller that is not ACTIVE.
- **Normative field names:** the proto and schema field `securityRequirements` is used, not the older
  `security` field in the specification's sample card.

## D-035 — Negotiation extension identifier and contract
**Status:** Accepted (owner, 2026-12-10; Feature 002, P-2)

- **Identifier:** the AEN negotiation contract is an A2A extension (A2A §4.6) identified by
  `urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72`. This one identifier is used everywhere: Agent Cards, the `A2A-Extensions` header,
  `Message.extensions`, the schema `$id` and tests.
- **No hosting:** it needs no hosted domain or endpoint.
- **Specification:** `specs/002-a2a-agent-interaction-negotiation/contracts/negotiation-extension.md`
  with `negotiation-v1.schema.json`. The payload is one A2A data part per message.
- **Versioning:** a new payload version means a new extension identifier.

## D-036 — Local agent token issuer
**Status:** Accepted (owner, 2026-12-10; Feature 002, P-3; implements C-001 and C-012)

- **Process:** a separate local process issues ES256 JWTs valid for 300 seconds. Claims: `sub` = the
  caller's AEN Agent ID, `aud` = the Market Agent's AEN Agent ID, plus `iss`, `iat`, `nbf`, `exp` and
  `jti`.
- **Token timing (three distinct values):**
  - **JWT lifetime:** `exp = iat + 300 s`.
  - **Verification clock tolerance:** 60 s, applied by verifiers to `exp` and `nbf`.
  - **Maximum verification window after issuance:** up to 360 s, provided the signing key is still
    available to the verifier.
- **Issuance:** only after the issuer forwards the owner's credential to the Registry's existing owner
  lookup and the agent is ACTIVE. Caller-supplied owner IDs are never accepted.
- **Key:** the private key is held in memory only and never persisted or logged. Every issuer restart
  generates a new signing key pair.
- **Verification (simplified and approved by the owner 2026-12-10):** the Market Agent uses
  `jose` 6.3.1 `createRemoteJWKSet` with `cooldownDuration: 5000`. Every JWKS HTTP request goes
  through Feature 001's reviewed SSRF-safe egress via jose's `customFetch` hook, only to
  `AEN_AGENT_TOKEN_ISSUER_URL`. There is no custom refresh orchestration: jose's built-in caching,
  cooldown and shared concurrent fetch are relied on as they are.
- **After an issuer restart:**
  - **Old-key tokens** can remain verifiable with the Market Agent's cached public key until `exp`
    plus the 60-second clock tolerance, up to 360 seconds after issuance. They stop verifying earlier
    if the cached key set has been replaced by a refresh.
  - **New-key tokens** are verified through jose's normal unknown-`kid` refresh, which re-fetches
    the JWKS when the cached set is older than the 5-second cooldown.
  - **No revocation guarantee:** no immediate revocation of previously issued tokens is claimed.
- **Why 5 s:** an explicit AEN demonstration choice, not jose's recommendation (its default is
  30 seconds).
- **Scope:** the issuer is the local demonstration's trust anchor, not a production identity
  provider.

## D-037 — Per-agent storage in built-in SQLite
**Status:** Accepted (owner, 2026-12-10; Feature 002, P-4)

- **Storage:** each agent persists its state in its own database through Node.js's built-in
  `node:sqlite` (WAL mode, append-only event triggers). No persistence framework.
- **Runtime pin:** the Node.js runtime for the agents is pinned to 26.13.1.
- **Known consideration:** Node 26.13.1 documents `node:sqlite` as "Stability: 1.2 – Release
  candidate". The API could still change before it becomes stable, so it is isolated behind small
  store helpers.
- **Tests:** persistence, process restart, concurrent access (server and CLI on one file) and
  transaction behaviour.

## D-038 — npm workspaces and a single source for SSRF protections
**Status:** Accepted (owner, 2026-12-10; Feature 002, P-5)

- **Workspaces:** npm workspaces at the repository root (`services/*`) with one root
  `package-lock.json`.
- **Single source:** `services/agents` reuses the Registry's reviewed egress (SSRF), A2A
  interface-policy and origin modules through an explicit `exports` map. The code is not copied.
- **Registry unchanged:** its scripts, behaviour, dependencies and tests are preserved.
- **Setup instructions:** updated to install from the root workspace when the workspace is created.
- **Configuration:** the agents' environment variable names are defined in Feature 002 plan §5.

## D-039 — The negotiation skill contract defines security and extension requirements
**Status:** Accepted (owner, 2026-12-10; Feature 002, D-1)

- **Registry unchanged:** Feature 001's verified card snapshot stays technical-only and omits
  `securitySchemes`, `securityRequirements` and `capabilities.extensions`.
- **Contract:** the AEN negotiation contract (D-035) defines that an agent advertising
  `grocery-price-negotiation` requires the HTTP Bearer (JWT) scheme `aenAgentToken` and the
  negotiation extension.
- **Live card:** the Market Agent's served card declares matching fields, and consistency tests
  enforce that. The Personal Agent relies on the contract for these requirements (C-003: no live card
  fetch).

## D-040 — Offer expiration handling
**Status:** Accepted (owner, 2026-12-10; Feature 002, D-2)

- **Checks:** expiration is checked against the authoritative `expiresAt` on every relevant access
  and state-changing operation.
- **Sweep:** a lightweight periodic sweep inside the Market Agent process updates persisted statuses
  and appends expiration events for offers that expired without being accessed. It is not a separate
  worker service.

## D-041 — Registry read limits unchanged for agent interaction
**Status:** Accepted (owner, 2026-12-10; Feature 002, D-3)

- **No change:** the Registry's per-IP public-read limits (20 per 10 s, 60 per 60 s; D-022) are kept.
- **Demonstrations:** the quickstart documents them and structures the sequence to avoid throttling.
- **Tests:** they use the existing in-process test seam; Registry security controls are not
  weakened.

## D-042 — Prerequisites for the final LIVE demonstration
**Status:** Accepted (owner, 2026-12-10; Feature 002, D-4; with C-016)

- **Prerequisites:** real owner OIDC identity and real HTTPS hosting, in addition to real DNS TXT
  ownership verification.
- **Provider open:** no external OIDC provider is selected in Feature 002; that decision stays open
  for a later explicit review.

## D-043 — Isolated per-process configuration with generic variable names
**Status:** Accepted (owner, 2026-12-10; Feature 002, closes planning risk R-4)

- **Names unchanged:** the generic names (`AEN_HTTP_PORT`, `AEN_AGENT_ID`, `AEN_AGENT_STORE_PATH`
  and the others in Feature 002 plan §5) are kept. Each process has its own isolated configuration:
  the issuer, the Market Agent and the Personal Agent.
- **Mechanism, with no new dependency:**
  - Each process is started with an explicit `--config <file>` argument naming its own env file.
  - The file is parsed with Node's built-in `util.parseEnv`; dotenv or any other configuration
    library is not used.
  - **Process-specific keys** must be defined in that file and must not also be set in the inherited
    shell environment. If one is set in the shell, the process refuses to start and names the key
    (never the value). The process-specific keys are `AEN_HTTP_HOST`, `AEN_HTTP_PORT`,
    `AEN_AGENT_ID`, `AEN_AGENT_ORIGIN`, `AEN_AGENT_STORE_PATH`, `AEN_AGENT_NAME`,
    `AEN_AGENT_DESCRIPTION`, `AEN_AGENT_VERSION`, `AEN_EXPIRY_SWEEP_INTERVAL_SECONDS`,
    `AEN_OWNER_CREDENTIAL` and `AEN_MARKET_AGENT_URL`.
  - This was verified on Node 26.13.1: the built-in `--env-file` flag does not override variables
    already exported in the shell, so it alone could not prevent accidental sharing.
- **Cross-process safeguards:**
  - An agent's store records its role and AEN Agent ID at creation. A process whose configuration
    does not match refuses to start.
  - The Personal Agent refuses a counterpart whose ID equals its own.
  - The issuer refuses a token whose `agentId` equals its `audienceAgentId`.
  - A port already in use fails at bind with a clear error.
- **Secret handling:** a config file containing `AEN_OWNER_CREDENTIAL` must be readable only by its
  owner (mode 0600); otherwise the process refuses it. Real config files are git-ignored. Only
  placeholder `.example` files are committed.

## D-044 — One token-issuer variable: `AEN_AGENT_TOKEN_ISSUER_URL`
**Status:** Accepted (owner, 2026-12-10; Feature 002, closes planning risk R-5)

- **One name:** `AEN_ISSUER_URL` and `AEN_TOKEN_ISSUER_URL` are replaced by
  `AEN_AGENT_TOKEN_ISSUER_URL`, with one meaning in every process:
  - **Issuer:** its canonical issuer URL, used as the JWT `iss` claim.
  - **Market Agent:** the issuer it trusts for incoming tokens and whose JWKS it retrieves.
  - **Personal Agent:** the issuer from which it requests tokens.
- **Registry unchanged:** the Registry's `AEN_AUTH_ISSUER_ALLOWLIST` stays as it is. It belongs to the
  separate OIDC owner-authentication configuration.


## D-045 — Feature 002 implementation details
**Status:** Accepted (owner, 2026-12-11; Feature 002, proposed at T065). The details below are
accepted with these binding constraints:

1. **Redocly CLI** stays a dev-only dependency of `services/agents`, pinned to exactly the version the
   Registry uses (currently 2.89.0). Production code never imports it.
2. **Registry egress additions** keep every existing SSRF protection: DNS validation of every resolved
   address, IP pinning (no re-resolution), TLS and connected-peer validation, rejection of every
   redirect, and bounded timeouts and sizes (covered by `services/registry/test/security/egressPost.test.ts`).
3. **Negotiation IDs** are UUIDs generated locally with a cryptographic generator (`node:crypto`
   `randomUUIDv7`: a timestamp plus random bits from the CSPRNG). No centralized ID service is used.
4. **Fail closed:** if the Registry is unavailable during the Market Agent's caller check, the request
   gets HTTP 503 with a fixed body. A caller that is not ACTIVE gets the defined 403 response.
5. **Test hooks are observation-only.** They never bypass authorization or security controls and never
   alter production behaviour.

Clock injection, disclosed during convergence (2026-12-11), is not an observation hook and is not
covered by constraint 5. It is recorded separately as an explicit, narrowly scoped exception in
D-046.

Test-first process deviations (accepted as documented deviations, 2026-12-11): the tests of T013 (agent
store), T034 (JWKS rotation and expiry), T036 (Market Agent authentication) and T047 (seller-side
negotiation) were written before the corresponding implementation, but were first executed only after
that implementation existed. No red run was recorded for them. They are not rewritten, and no history
is recreated to simulate a red-first run. Every other test-first pair in Feature 002 was observed
failing before its implementation.

The accepted details:

- **Dev-only dependency added to `services/agents`:** `@redocly/cli` 2.89.0, the version the Registry
  already pins, used only by tests to bundle the agents' OpenAPI contracts for response validation.
  No runtime dependency was added beyond plan.md (`ajv`, `fastify`, `jose`, `pino`, `undici`, all at
  the Registry's versions; runtime `npm audit --omit=dev`: 0).
- **Registry changes, all additive:**
  - an `exports` map (including `./config/config` for the startup-guard rules and the vendored A2A
    schema bundle);
  - `src/egress/pinnedRequest.ts`, a JSON request through the reviewed pinned connector;
  - `mapError` exported from `fetchAgentCard.ts`;
  - in test support only: an optional rate-policy pass-through in `createHarness`, and Redocly
    resolved through module resolution, needed after the workspace hoisting.
- **Listen host in the examples:** `AEN_HTTP_HOST=localhost` (the code default stays `127.0.0.1`).
  Fastify then listens on both `127.0.0.1` and `::1`, because the Feature 001 verification worker may
  reach `http://localhost` over `::1`. The address is still loopback only.
- **Negotiation IDs:** buyer-chosen and globally unique in the Market Agent's store (primary key) as
  well as unique per buyer. A quote request that reuses an existing ID is refused with
  `-32602 NEGOTIATION_CONTRACT_INVALID`. Offer rows are keyed by `(negotiation_id, offer_id)`.
- **Once AGREED,** `negotiation.current_offer_id` names the agreed offer or counteroffer, so the
  outcome's terms can be rebuilt for `GetTask`.
- **Idempotency stores only successful results.** Refused messages change nothing and evaluate the
  same way on a retry.
- **Seller-side outcomes when responses race expiry:** a message that arrives once its offer has
  expired returns the EXPIRED task, and a message to a task the sweep already expired gets `-32004`.
- **Fail closed** when the Registry is unavailable during the Market Agent's ACTIVE check: HTTP 503
  with a fixed body. The buyer records `FAILED / SELLER_UNAVAILABLE`.
- **Observation-only hooks** (an egress callback and an HTTP response callback) exist for logging and
  test audits. The production entry points pass none. They cannot change requests, policies or
  responses (constraint 5).
- **Functional tests relax only the Registry's public read limit** through the existing test seam
  (D-041). The T059 demonstration runs against the unchanged defaults. Measured public reads per
  negotiation: 7 (agreement at the quote) to 13 (longest negotiation).

## D-046 — Test-only clock injection
**Status:** Accepted (owner, 2026-12-11). The owner approved the boundaries on 2026-12-11. The owner
then approved the remedies for the three verification findings (F-A, F-B, F-C); they were applied
and verified the same day. This is an explicit, narrowly scoped exception to D-045 constraint 5
(observation-only test hooks). The clock parameter is **not** an observation hook.

**Context:** offer expiry (a five-minute, 300 s offer lifetime, `OFFER_VALIDITY_MS`; distinct from
the 300 s JWT lifetime and its 60 s verification clock tolerance), the expiry sweep and the buyer's
proactive token refresh need to be tested at chosen times. Waiting in real time would make those
tests slow and unreliable.

**Decision and boundaries:**

1. **Only automated tests can inject the clock.** The single injection point is an optional `now`
   parameter on the agent store (`openStore` in `src/shared/store/sqlite.ts`). It is passed through
   `openPersonalStore` and the `createMarketRuntime` option `now`. The Personal Agent's `TokenClient`
   also accepts `now`. The negotiator always sets that to its own store's clock
   (`now: () => store.now()`).
2. **Production entry points and CLIs always use the real system clock.** `src/{issuer,market,personal}/main.ts`
   and every CLI command pass no clock.
3. **There is no other way to set the clock.** No environment variable, configuration key, CLI option
   or public production API can set or replace it. The factories that accept `now` are internal
   exports of the private `@aen/agents` package. No network or command-line route reaches them.
4. **JWT time is always real in production.** The injected application clock is never passed to
   `jose`, and never overrides JWT `iat`, `exp` or `nbf` verification:
   - The Market Agent calls `jwtVerify` without `currentDate`, and its verifier is built without the
     store clock.
   - The token issuer takes no clock: it sets `iat`, `nbf` and `exp` from `Date.now()`.

   Two isolated test mechanisms are explicitly permitted because a task required them. Neither is the
   application clock parameter:
   - **T034** (`test/security/jwks.test.ts`) uses Vitest fake timers (`Date` only) to prove that a
     token is accepted at `exp + 59 s` and refused at `exp + 60 s`.
   - **T060** (`test/integration/processes.test.ts`) uses `test/support/clockShift.ts`, which shifts
     `Date` in a Market Agent child process. It proves refusal after `exp + 60 s` across a real issuer
     restart. Only that test loads the preload, through `node --import`. Without that flag, setting
     `TEST_CLOCK_OFFSET_FILE` changes nothing.

   Neither mechanism can be reached through production entry points, configuration, environment
   variables, CLI arguments or network APIs.
5. **Scope of the test clock:** the store clock sets every record timestamp the agent store writes:
   - lifecycle events (`occurred_at`);
   - catalog records;
   - negotiation timestamps;
   - offer and counteroffer issue and expiry timestamps, and so offer expiry and the sweep;
   - the decision time of the negotiation outcome (`decidedAt`);
   - the duplicate-message log (`processed_message.created_at`).

   Through the store clock, it also sets the buyer's proactive token-refresh margin. The token client
   refreshes a cached token when fewer than 30 s remain before its `expiresAt`. It does not affect when
   the token is valid.
6. **Minimal implementation:** one optional parameter, with no time-simulation framework. No separate
   offer-only clock was built.

**Remedies applied (2026-12-11):**

- **F-A:** the unused optional `now` parameter was removed from `createIssuerRuntime` and from
  `buildIssuerServer` (`IssuerServerDeps`). The issuer now always signs with real system time.
  - No caller passed it, so token behaviour did not change.
  - `iat = floor(Date.now() / 1000)`, `nbf = iat`, `exp = iat + 300`.
- **F-B:** the scope above (boundary 5) now records every timestamp the store clock controls. The code
  did not change.
- **F-C:** boundary 4 applies to the application clock parameter. It names the T034 and T060 test
  mechanisms as permitted and isolated. The code did not change.

**Verification (2026-12-11):**

- **The issuer takes no clock:** `src/issuer/` contains no `now` parameter. `createIssuerRuntime`
  accepts only `logger`, `onEgress` and `onHttpResponse`. No test passed a clock to the issuer.
- **Production JWT verification uses real time:** `src/` contains no `currentDate`. `jwtVerify`
  (`src/market/auth.ts`) is the only verification call. Nothing in `src/` passes a clock to `jose`.
- **Only tests reach the store clock:**
  - In `src/`, no caller passes a clock. The only internal use is the token client reading its own
    store's clock, which is real in production.
  - Clocks are passed only by `test/support/harness.ts`, `test/integration/expiry.test.ts`,
    `test/integration/negotiation.test.ts` and `test/unit/tokenClient.test.ts`.
  - The config loader has no clock key, and no CLI option reads one.
- **T034 and T060 stay isolated:**
  - `vi.useFakeTimers` and `vi.setSystemTime` appear only in `test/security/jwks.test.ts`.
  - `clockShift.ts` and `TEST_CLOCK_OFFSET_FILE` appear only in `test/`.
  - No npm script or `src/` file passes `--import`.
- **Safeguards and tests:**
  - `npm run typecheck`: exit 0.
  - `npm run lint` (including the test-support import rule): exit 0.
  - `prettier --check src/issuer`: clean.
  - The full agents suite passes: 32 files, 273 tests, 0 failed. That includes `issuer.test.ts`,
    `jwks.test.ts`, `marketAuth.test.ts`, `tokenClient.test.ts`, `store/store.test.ts`, `expiry.test.ts`,
    `processes.test.ts` and `lintRule.test.ts` (3/3).

**Consequences:** time-dependent behaviour is tested at chosen times, quickly and reliably. Production
has one less optional parameter on the issuer. The exception stays limited to the store clock and the
token client's refresh margin, and is reachable only from test code.

## D-047 — Order extension identifier and contract
**Status:** Accepted (owner, 2026-12-12; Feature 003, research R-1)

- **Identifier:** the AEN order contract is a second A2A extension (A2A §4.6), identified by
  `urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296`. This one identifier is used everywhere: the Market
  Agent card, the `A2A-Extensions` header, `Message.extensions`, the payload schema `$id` and the
  tests.
- **Contract:** `contract: "aen.order"`, `version: "1.0"`. It is strict, like D-035: no unknown fields,
  and any change means a new identifier. The schema is
  `specs/003-order-management/contracts/order-v1.schema.json`.
- **Message types:** buyer `PLACE_ORDER`, `CANCEL_ORDER` and `GET_ORDER`; seller `ORDER_RESPONSE`.
  Buyer payloads name only the negotiation (and the order, for cancellation). They carry no product,
  quantity or price.
- **Declaration:** the Market Agent card lists the extension in `capabilities.extensions` with
  `required: false`, next to the unchanged negotiation extension (`required: true`). With `true`, A2A
  §3.3.4 would force every Feature 002 negotiation request to declare it too. No new skill is added.
- **Activation:** every order request uses both A2A v1.0.1 mechanisms (§3.2.6, §4.6.1, §9.2):
  - the HTTP `A2A-Extensions` header, as one comma-separated field without spaces: the negotiation
    URI, then the order URI;
  - `Message.extensions`, exactly `[order URI]`.

  The response reports the extension in `status.message.extensions`. No response header echo is
  defined or added.
- **Classification:** a request is an order request if `Message.extensions` contains the order URI or
  its data Part has `contract: "aen.order"`. Every other request takes the unchanged Feature 002
  negotiation path.
- **Feature 002 compatibility:** the negotiation extension, its schema, its messages and its errors
  are unchanged.

## D-048 — A2A task pattern and result mapping for orders
**Status:** Accepted (owner, 2026-12-12; Feature 003, research R-2 and R-3; implements OD-7)

- **One new task per order operation:** each `PLACE_ORDER`, `CANCEL_ORDER` or `GET_ORDER` is a
  `SendMessage` with no `taskId`, so the Market Agent creates a new task. The completed negotiation
  task is never messaged.
- **Correlation (A2A v1.0.1 §3.4.1–§3.4.3; proto `Message.reference_task_ids`, field 8):**
  `contextId` is the negotiation's context, and `referenceTaskIds` is exactly
  `[negotiation taskId]`. A mismatch for the caller's own negotiation is `-32602` /
  `ORDER_CORRELATION_MISMATCH`. The agent never generates a replacement `contextId`.
- **Task states:**
  - successful operations are `TASK_STATE_COMPLETED`: `PLACED`, `CANCELED`, `ALREADY_CANCELED`,
    `FOUND` and `NO_ORDER`;
  - business refusals are `TASK_STATE_REJECTED`: `REFUSED` with `NEGOTIATION_NOT_AGREED`,
    `AGREEMENT_ORDER_WINDOW_EXPIRED`, `PRODUCT_REMOVED` or `INSUFFICIENT_STOCK`, and
    `ALREADY_ORDERED` with the existing order.

  No other state is used.
- **Errors:**
  - unknown or another buyer's negotiation or order: `-32001`, reason `NEGOTIATION_NOT_FOUND` or
    `ORDER_NOT_FOUND`. The answer is the same either way;
  - contract violations, including commercial fields: `-32602` / `ORDER_CONTRACT_INVALID`;
  - order-extension activation incomplete or inconsistent: `-32602`, reason
    `ORDER_EXTENSION_NOT_ACTIVATED` (clarified by OD-10, below);
  - `MESSAGE_ID_REUSED`, `-32009`, and HTTP 401, 403 and 503: as in Feature 002. `-32008` is
    returned only when the `required: true` negotiation extension isn't activated in the header,
    unchanged;
  - an unexpected error rolls back and answers `-32603`.
- **`GetTask` and `CancelTask`:** `GetTask` returns the stored, terminal order task. `CancelTask` on an
  order task always answers `-32002` and never cancels an order. Cancelling a placed order is the
  `CANCEL_ORDER` business request.
- **Status:** `GET_ORDER`, keyed by negotiation, returns the authoritative current status.
- **Contract:** `specs/003-order-management/contracts/a2a-order-mapping.md`.
- **Clarification OD-10 (owner, 2026-12-12).** This replaces the earlier approval of `-32008` for a
  missing optional order extension. That approval is rejected.
  - A2A v1.0.1 defines `-32008` `ExtensionSupportRequiredError` only for an extension marked
    `required: true` in the Agent Card that the client fails to activate (§3.3.2, §3.3.4). The order
    extension is `required: false`.
  - So `-32008` is used only for the required negotiation extension.
  - An order request whose order-extension activation is incomplete or inconsistent is answered
    `-32602` `InvalidParams`, with `ErrorInfo.reason = ORDER_EXTENSION_NOT_ACTIVATED`. That covers:
    - the order URI missing from the `A2A-Extensions` header;
    - the order URI missing from `Message.extensions`;
    - `Message.extensions` being anything other than exactly `[order URI]`.
  - This validation runs before any state-changing operation. The refusal creates no order, task,
    event, inventory change or `processed_message` record.
  - **Message-level correction (owner, 2026-12-12):** HTTP-header activation and message-level
    declaration are validated separately. When the negotiation header is present but a negotiation
    message's `Message.extensions` omits the negotiation URI, the answer is `-32602` with
    `NEGOTIATION_CONTRACT_INVALID`, not `-32008` (Feature 002 answered `-32008`). `checkA2AHeaders`
    is the only place that answers `-32008`. Valid Feature 002 negotiation behaviour is unchanged.

## D-049 — Source of the authoritative `agreedAt`
**Status:** Accepted (owner, 2026-12-12; Feature 003, research R-4; implements OD-5)

- **Source:** `agreedAt` is the Market Agent's `negotiation.updated_at` on the row whose
  `state = 'AGREED'`.
- **Evidence:**
  - `finalize()` sets it in the same transaction that writes `AGREED`.
  - The Feature 002 trigger `negotiation_final_is_final` forbids any later update to a final row.
  - It equals the `decidedAt` the buyer received in the `OUTCOME`.
  - The `NEGOTIATION_STATE_CHANGED` (`to: AGREED`) event in the same transaction corroborates it.
    Tests check that the event is at or after `agreedAt` and less than 1 s later.
- **Window:** an order is allowed while the Market Agent store clock is before `agreedAt` +
  86,400,000 ms. At or after that instant, it is refused with `AGREEMENT_ORDER_WINDOW_EXPIRED`. The
  production clock is real; only tests inject one (D-046).
- **No Feature 002 change:** no column, backfill or behaviour change.

## D-050 — Order and inventory consistency in SQLite
**Status:** Accepted (owner, 2026-12-12; Feature 003, research R-5 and R-6; implements OD-1, OD-2,
OD-3, OD-9 and Q-R1)

- **One write transaction per decision.** Each order operation runs in one `BEGIN IMMEDIATE`
  transaction on the Market Agent store. The transaction covers:
  - the duplicate-message check;
  - the caller-scoped negotiation lookup and the checks, in a fixed order;
  - the order-record change;
  - the stock change;
  - the events;
  - the `processed_message` response.

  All of these commit or roll back together.
- **No network inside a transaction.** Authentication and the Registry ACTIVE check finish before the
  transaction starts. No write transaction is held while waiting for a network response, on either
  agent or in the owner catalog interface.
- **Placement:**
  - a single conditional decrement
    (`… stock_quantity = stock_quantity - q WHERE product_id = ? AND removed_at IS NULL AND stock_quantity >= q`)
    must change exactly one row;
  - `market_order.negotiation_id` is UNIQUE, so there is one order per agreement ever;
  - `CHECK (stock_quantity >= 0)` remains as a backstop.
- **Cancellation:**
  - a guarded `PLACED → CANCELED` update. Only when it changes exactly one row, the quantity is
    restored to the product's stock record;
  - the restore ignores `removed_at` and doesn't change it, so a removed product stays inactive until
    the owner explicitly re-adds it (Q-R1);
  - a trigger forbids any other status change, and any change to terms or identity.
- **Owner stock edits (OD-9, option B):** owner catalog changes use the same transaction mechanism:
  - for an existing product, `put` without a stock value keeps the current stock;
  - `put` with a stock value requires the expected stock, compared atomically with the persisted
    stock in the same write transaction;
  - a mismatch returns `STOCK_CHANGED`, and no part of the `put` is applied, including metadata;
  - new-product creation is unchanged;
  - there is no separate adjust-stock command;
  - stock representation and validation are unchanged.
- **Events:** the `agent_event` table is rebuilt once in migration v2, to extend its event-type CHECK
  and add `order_id`. Every Feature 002 row is preserved (`seq`, `event_id`, content), all in the
  migration's single transaction. Preservation and rollback tests are required.

## D-051 — Buyer order messages, retries and reconciliation
**Status:** Accepted (owner, 2026-12-12; Feature 003, research R-7; implements FR-011 and FR-031)

- **Persist, then send:** the Personal Agent records every order message (the exact JSON-RPC body) in
  `outbound_message`, and updates its `buyer_order` copy, in a committed transaction before sending.
  It never holds a transaction during the network call.
- **Same-message-ID retry:** at most 2 transport attempts of the identical body per command. Without
  a valid response, the request stays unconfirmed and is never reported as placed or refused.
- **Seller duplicates:** `processed_message` (caller, `messageId`, digest) replays stored responses,
  including refusals. A different digest is `MESSAGE_ID_REUSED`. A new logical attempt after a
  confirmed refusal uses a new `messageId`.
- **Reconciliation:** `order status` resends an unconfirmed stored body once (same `messageId`, fresh
  token), then sends `GET_ORDER`. `order place` refuses a new attempt while one is unconfirmed. There
  are no background retries; the Personal Agent stays client-only.
- **Authority:** the buyer's copy is built only from validated seller responses. Differences are
  recorded as `DISPUTED` without overwriting either record (OD-6).
- **Refusal idempotency clarification (owner, 2026-12-12; after US2).**
  - **Business refusals are persisted.** A valid order request that receives a deterministic
    business refusal is stored with its original response under the caller and message ID. Business
    refusals are `NEGOTIATION_NOT_AGREED`, `AGREEMENT_ORDER_WINDOW_EXPIRED`, `ALREADY_ORDERED`,
    `PRODUCT_REMOVED` and `INSUFFICIENT_STOCK`, each a `TASK_STATE_REJECTED` task.
  - **Replay.** Replaying the same message ID with the same request returns the original refusal. A
    new attempt after business conditions change must use a new message ID.
  - **Validation failures are not persisted.** These include extension activation, contract and
    correlation errors, `NEGOTIATION_NOT_FOUND`, and HTTP 401/403/503. A corrected request may reuse
    the same message ID.
  - **No side effects.** A business refusal never creates an order, decrements stock or consumes the
    negotiation's one-order allowance.
- **Cancellation observation classification (owner, 2026-12-18; review resolution).**
  - **Mapping.** `CANCELED` or `ALREADY_CANCELED` → `CONFIRMED`. `-32001 ORDER_NOT_FOUND` →
    `REFUSED`. HTTP 401, 403 or 503 and any other definitive JSON-RPC error → `FAILED`. No response,
    timeout or lost response → `REQUESTED`, reconciled by `order status` with the same message ID and
    body. A contradictory result → `REQUESTED` with a durable `DISPUTED` indication, never `CONFIRMED`
    or `REFUSED`.
  - **Scope.** `FAILED` is a buyer-side `buyer_order.cancel_state` value only. The seller's
    authoritative order statuses remain `PLACED` and `CANCELED`.
  - **Retry.** A definitive `FAILED` (or `REFUSED`) request is closed and never resent automatically;
    the owner may retry explicitly with a new message ID. A `DISPUTED` cancellation is never resent
    automatically.
  - **Event.** A `FAILED` outcome appends `ORDER_REQUEST_FAILED` (a Personal Agent event); only a real
    seller refusal appends `ORDER_REFUSED`. Both are in the unmerged Feature 003 migration v2.
  - **`PLACE_ORDER` (same day).** The same classification applies to placement:
    `buyer_order.request_state` gained `FAILED` in the unmerged v2 CHECK (the previous CHECK could not
    represent it), reusing `ORDER_REQUEST_FAILED`. No new event type or migration.

## D-052 — Live Agent Card check before order messages (narrow amendment to C-003)
**Status:** Accepted (owner, 2026-12-12; Feature 003). This amends Feature 002 C-003 for order
operations only.

**Context:** the owner requires that the Agent Card the Personal Agent actually reads advertises the
order extension (D-047). The Registry's verified card copy keeps only boolean capabilities and omits
`capabilities.extensions` (D-039; Feature 001 `publicProfile.ts`). C-003 forbade fetching the live
card. No new Registry functionality may be added.

**Decision:**
- **When:** before every outgoing order message (`PLACE_ORDER`, `CANCEL_ORDER`, `GET_ORDER`), after
  the Registry ACTIVE check and endpoint selection.
- **What is fetched:** the Personal Agent fetches the Market Agent's live card from
  `<Registry-verified origin>/.well-known/agent-card.json`.
- **How (corrected 2026-12-12, owner):**
  - one GET through the agents package's existing `pinnedRequest` egress path
    (`services/agents/src/shared/egress.ts`; D-038, D-045). It keeps:
    - `User-Agent: AEN-Agent`;
    - DNS validation and IP pinning;
    - TLS and connected-peer validation;
    - redirect refusal (any 3xx fails);
    - the existing response size and timeout limits;
    - the existing SSRF protections and local/test profile boundaries;
  - the retrieved card is validated with the existing Feature 001 `validateAgentCard`
    (`@aen/registry/a2a/validateCard`);
  - the Registry-specific card fetcher isn't used for Personal Agent retrieval, because its
    User-Agent identifies the Registry verification worker;
  - there are no Registry implementation changes and no new networking dependencies.
- **Requirements on the card:**
  - its JSON-RPC 1.0 interface URL must equal the endpoint selected from the Registry's verified copy;
  - its `capabilities.extensions` must contain an entry for
    `urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296`, valid against the pinned A2A `AgentExtension`
    definition.
- **On failure:** the message is not sent. The failure is recorded with a bounded reason:
  `COUNTERPART_CARD_UNAVAILABLE`, `COUNTERPART_CARD_INVALID`, `COUNTERPART_CARD_ENDPOINT_MISMATCH` or
  `ORDER_EXTENSION_NOT_ADVERTISED`.
- **Unchanged:**
  - discovery, identity, ACTIVE status and endpoint selection still come only from the Registry;
  - URLs from the live card are never contacted;
  - the Registry stays unchanged and never relays;
  - negotiation (Feature 002) keeps C-003 exactly.
- **Records:** the check reuses the existing `COUNTERPART_VALIDATED` / `COUNTERPART_REJECTED` events,
  with `cardSource: "LIVE_CARD"` and the result. The card body is not stored.

**Consequences:** one extra loopback or HTTPS GET per order message. The order extension's presence is
verified from the card the buyer reads, not assumed.

## D-053 — Feature 004 LIVE demonstration target and non-Google participant
**Status:** Accepted (owner, 2026-12-22; Feature 004, OD-7 option A and the demonstration target)

- **Environments:** Google Cloud is the primary environment and runs the Personal Agent. The seller-side
  Market Agent runs in an external non-Google environment, independently operated from the primary one,
  with its own hosting, domain and verified AEN identity, catalog, prices and stock.
- **Journey:** one LIVE run covers Registry discovery, remote A2A communication, negotiation with offers and
  counteroffers, order placement, status and cancellation, with evidence that the buyer-to-seller operations
  crossed the two environments.
- **Scope:** one Market Agent is sufficient. No Supplier Agent, mandatory second Personal Agent, multi-seller
  discovery, comparison, product search or selection, or fallback. No payment, AP2, x402, USDC settlement,
  procurement or fulfillment implementation. Feature 001–003 contracts and behaviour are unchanged.
- **Rationale** *(summarised from the owner's direction; the owner may amend it):* the demonstration shows a
  real economic interaction between independently hosted agents, not only connectivity or a documented
  portability claim, while staying cloud-agnostic (D-004).
- **Alternatives:** no non-Google participant (OD-7 option B), rejected; a single cross-environment A2A
  operation as the whole demonstration, rejected; a multi-seller or Supplier Agent scenario, left to future
  capabilities.
- **Consequences:** the demonstration needs hosting with two providers, and paid resources still need
  explicit authorisation. Because existing discovery takes the first qualifying seller, no earlier
  registered qualifying Market Agent may be ACTIVE during the run. The trust mechanism must work across the
  two environments. OD-1 to OD-6 and OD-8 of Feature 004 stay open; this record does not decide whether the
  external operator must be a different person.

## D-054 — Agent-to-agent authentication by signed HTTP requests
**Status:** Accepted (owner, 2026-12-22; Feature 004, OD-2 option D). Architectural direction only; **not
implemented**.

- **Mechanism:** an AEN-specific security profile based on HTTP Message Signatures (RFC 9421).
- **Keys:** every agent has an owner-authorized public key bound to its canonical AEN Agent ID in the AEN
  Registry. Each calling agent signs its outgoing A2A requests with its own private key.
- **Verification:** the receiver resolves the key from the Registry by the claimed Agent ID and itself
  verifies the signature and the relevant Agent ID, target and authorization conditions.
- **Signed content:** HTTP method, target URI, `Content-Digest`, content type, A2A version, relevant security
  extension headers and target Agent ID.
- **Mandatory:** creation time, expiry, nonce, key identifier and replay protection.
- **Algorithm:** set by the registered key policy, never chosen by the request.
- **No token issuer:** a central token issuer is not a mandatory component of AEN agent-to-agent
  authentication.
- **Rationale** *(summarised from the Feature 004 OD-2 review; the owner may amend it):* the review found three
  distinct risks in D-036:
  1. **Owner credential exposure.** The issuer receives the owner's Registry credential and can perform
     Registry operations within that credential's owner-authorized scope until it expires.
  2. **Issuer signing-key compromise or malicious issuer.** The central issuer controls the JWT signing key
     and can mint tokens asserting arbitrary caller Agent IDs, which verifiers that trust that issuer accept
     (the verifier still requires the asserted agent to be `ACTIVE`). This does not depend on holding any
     owner credential.
  3. **Missing workload identity binding.** No per-workload public key is bound to the canonical AEN Agent ID,
     so another workload that holds an owner's credential can request tokens for that owner's `ACTIVE`
     agents.

  Separately, a bearer token does not cover the request body. Signed requests remove the issuer and the
  credential forwarding, make the sender prove its key on every request, and let independent operators take
  part without trusting each other's issuers.
- **Security properties** (when implemented as stated): sender authentication by proof of key; binding to
  the AEN Agent ID through the Registry; integrity of the covered request parts; a signed target; bounded
  validity and replay rejection.
- **Assumptions:** the Registry holds the correct bindings; agents protect their private keys; TLS remains
  required; clocks agree within a tolerance still to be specified.
- **Limitations:** responses are not thereby signed. Endpoint identity continuity and same-origin rebinding
  are not solved. A stolen private key allows impersonation until the key is effectively revoked. Whoever
  controls the Registry can substitute a key; AEN is not made trustless or decentralized. Compatibility with
  the A2A v1.0.1 security declarations and extension mechanism is unverified.
- **Alternatives** (not selected): a central or operator-hosted token issuer; agent tokens from an external
  OIDC provider; Google workload identity (provider-specific); an issuer that authenticates agents by
  registered key, which still lets a malicious issuer impersonate them; DPoP-bound tokens checked against the
  Registry key, which keeps an issuer and does not cover the body.
- **Relation to D-036 and D-044:** both still describe the implemented mechanism and are not amended or
  superseded by this record. No Feature 001–003 contract changes with it, and D-053 is unchanged (its note
  that OD-2 is open records the state when it was accepted).
- **Consequences:** delivery needs a Registry key binding (Feature 001) and replaced agent authentication
  (Feature 002); FR-024 and D-053 keep those contracts unchanged until the owner authorizes amendments.
- **Not decided:** whether a separate prerequisite identity/security feature makes those amendments;
  owner-authorized key rotation and recovery (bears on OD-8); whether the Registry operator is accepted as
  root of trust for the LIVE demonstration; who operates the Registry and hosting (OD-3); the human OIDC
  provider (OD-1).

## D-055 — Prerequisite Identity & Security feature for Direct Signed Requests
**Status:** Accepted (owner, 2026-12-22; Feature 004, follows D-054). Scope and sequencing decision only; the
feature is **not created, numbered, planned or implemented**.

**Decision:** a separate prerequisite Identity & Security feature delivers Direct Signed Requests (D-054)
before Feature 004 implementation.

- **Registry:** owner-authorized registration and removal of **one active public key per agent**, with proof of
  possession required at registration; owner-authorized, audited removal; the key binding and `ACTIVE` status
  readable by receiving agents; binding lifecycle and audit events. Deactivating an agent ends its binding.
- **Authentication:** an RFC 9421 profile covering method, target URI, `Content-Digest`, content type, A2A
  version, security extension headers and target Agent ID; mandatory `created`, `expires`, `nonce` and
  `keyid`; algorithm from the registered key. The receiver checks signature, digest, target, time window,
  nonce, key binding and `ACTIVE` status. Replay records are durable, survive restart and last at least as
  long as a signature can be valid; retries are re-signed and keep their `messageId`.
- **Also in scope:** the Agent Card declaration; private key storage outside source, logs, events and ordinary
  records; uniform refusals, secret-free events, fail closed when the Registry is unreachable; limits on
  unauthenticated requests; replacement of Bearer agent tokens and retirement of the token issuer.
- **Required tests:** rejection of altered body or covered header, missing component, wrong target, expired or
  future signature, wrong key, algorithm substitution, unbound or removed key, inactive agent and old Bearer
  token; replay, also across restart and concurrency; published RFC 9421 examples and verification by an
  independent implementation; TLS-terminating proxy and clock skew; unchanged negotiation and order
  behaviour; no secret in any output. Automated tests stay offline.
- **Contract amendments authorized**, only as far as this feature requires:
  - Feature 001: public key binding and lifecycle (`openapi.yaml`, additive).
  - Feature 002: direct signed request authentication and removal of the D-036 agent-token dependency
    (`token-issuer.openapi.yaml` retired; `a2a-mapping.md`, `agent-cards.md`, `negotiation-extension.md`,
    `cli.md`; FR-010 and FR-010b; one description line of `negotiation-v1.schema.json`).
  - Feature 003: authentication contract documentation only (`a2a-order-mapping.md`, `order-extension.md`,
    `spec.md`). Negotiation and order payloads and business behaviour are preserved.

**Mandatory pre-planning gate — A2A v1.0.1 compatibility:**
- If it is the compatible approach, the profile is declared through a versioned, **required** AEN-specific
  Agent Card extension. RFC 9421 is not claimed to be a native A2A `SecurityScheme`.
- Confirm how the extension interacts with Agent Card security declarations, extension negotiation and
  required-extension behaviour.
- Test against an independent A2A implementation.
- If the approach cannot be implemented consistently with A2A v1.0.1, the issue returns to the owner before
  planning.

- **Rationale** *(summarised; the owner may amend it):* D-054 needs changes that Feature 004 may not make
  (FR-024, D-053), and keeping a security redesign separate from hosting work lets each be specified, analyzed
  and tested on its own.
- **Alternatives:** fold the work into Feature 004 (contradicts FR-024 and D-053); run the Feature 004 LIVE
  demonstration on D-036 (contradicts D-054 and exposes its risks publicly). Neither was selected.
- **Consequences:** Feature 004 implementation and its LIVE run depend on the prerequisite. D-036 and D-044
  stay in force until the feature amends them; this record supersedes neither. D-053 and D-054 are unchanged;
  D-054's open question about a prerequisite feature is answered here.
- **Registry authority:** the Registry decides which key speaks for which Agent ID. Whoever controls or
  compromises it can substitute a key and impersonate an agent, or withhold or remove bindings. Acceptance of
  the Registry operator as root of trust is **not** decided.
- **Not decided:** owner-authorized key rotation and recovery, including whether a key can be registered after
  removal (a separate decision, **required before the feature is clarified**; bears on OD-8); the root of
  trust; OD-1; OD-3; OD-8; the feature's number and branch.

## D-056 — Discovery contract for Direct Signed Requests
**Status:** Accepted in principle (owner, 2026-12-22; follows D-054 and D-055). Approved direction for the
prerequisite Identity & Security feature; **not implemented**, and **the A2A v1.0.1 pre-planning gate of D-055
is not passed by this record**.

**Declaration — both are used:**
- A mandatory, versioned A2A extension (`required: true`) is the **authoritative** description of the AEN
  Direct Signed Requests requirements.
- An AEN-specific HTTP authentication scheme, **`AEN-Signature`**, is exposed in the Agent Card's standard
  `securitySchemes` and `securityRequirements` fields.

**`AEN-Signature` is not RFC 9421.** `AEN-Signature` is AEN's own HTTP authentication scheme: the name a
client sees in the card, in `Authorization` and in `WWW-Authenticate`, carrying no secret. RFC 9421 HTTP
Message Signatures is the standard used for the actual signing and verification. RFC 9421 is not a native A2A
`SecurityScheme`. The scheme name is not in the IANA HTTP authentication scheme registry, although the A2A
v1.0.1 protocol definition says it should be.

**Two-stage failure:**
1. A required extension is not supported or activated: `ExtensionSupportRequiredError` (-32008).
2. The extension is activated but the signature is missing or invalid: HTTP 401 with `WWW-Authenticate` and
   `Accept-Signature`.

**Security rules:**
- Agent Cards describe authentication requirements; they do not make trust decisions.
- Owner credentials are never sent to an address obtained from an Agent Card.
- A client never downgrades to weaker authentication automatically.

**Security implications of checking the extension before authentication:**
- The server reads an unauthenticated request body, to obtain the JSON-RPC `id` for the error. That parsing
  **MUST NOT trigger any application action or side effect**: no method dispatch, no change of negotiation,
  order, stock or idempotency state.
- The input is untrusted: size-bounded, used for nothing but the `id`, which is type-checked before it is
  echoed. A parser exposed to anonymous callers is an attack surface, so request limits apply and rejected
  requests must not grow stored records without bound.
- The response reveals only what the public card already states.
- It departs from Feature 002's current rule that an authentication failure is HTTP 401 with no JSON-RPC
  processing. The change belongs to the prerequisite feature, under D-055's authorization.

**The prerequisite feature must define** how a client discovers and validates the live Agent Card before its
first authenticated negotiation request. Today the Registry's card copy omits extensions and security fields
(D-039), and the buyer reads the live card only before order messages (D-052). Registry data must not
automatically become a trust anchor; this record does not decide the root of trust, and D-054's key-binding
role of the Registry is unchanged.

**Limitations with generic A2A clients:** discovery does not imply signing support. A generic client still
needs AEN signing code and a registered key obtained out of band. In the experiment the unmodified
`a2a-sdk` 1.4.1 client sent its request in every variant: a server can refuse predictably, but cannot force a
client to check the card before sending.

- **Rationale** *(summarised; the owner may amend it):* the extension carries the detail, and the scheme makes
  the authentication requirement visible where A2A clients are told to look, without changing core A2A data
  structures.
- **Alternatives** (not selected): the extension alone (card appears unauthenticated); new top-level card
  fields (extensions may not add core fields); a separate bootstrap document as the discovery mechanism
  (unknown to generic clients); a custom protocol binding (would exclude generic clients; untested).
- **Evidence:** `experiments/a2a-signed-requests/` (throwaway; not production code or a contract). Its URI,
  header names, `keyid` format and validity window are placeholders, not decisions.
- **Consequences:** D-055's authentication scope now includes the `AEN-Signature` declaration and this failure
  model. No contract or service code changes with this record.
- **Not decided:** the A2A pre-planning gate; the extension URI and parameters; key rotation and recovery;
  root of trust; OD-1; OD-3; OD-8.

## D-057 — A2A v1.0.1 pre-planning compatibility gate: PASSED
**Status:** Accepted (owner, 2026-12-22). Records the result of the gate set by D-055, for the design approved
in D-056. It supersedes only the "gate not passed" statements in D-055 and D-056. **Nothing is implemented**,
and the prerequisite feature is still not created.

**Result: PASSED**, based on the tested D-056 design.

- Bidirectional interoperability with the independent Python A2A SDK was demonstrated: SDK client and signing
  library to the AEN verifier, and AEN client to the SDK server.
- The D-056 discovery and authentication behaviour passed the experimental tests: card declaration,
  `AEN-Signature`, `-32008` before authentication, and HTTP 401 with `WWW-Authenticate` and
  `Accept-Signature`.
- `./run.sh` reported **99 `PASS` results, no `FAIL`, exit code 0**. The D-056 suites were 40 of 40 and 34 of
  34; the rest are the original comparison cases.
- **Scope of the gate:** interoperability with the tested SDK version only, **not** universal compatibility with
  all A2A implementations.

**Tested with:** A2A v1.0.1; `a2a-sdk` 1.4.1; `http-message-signatures` 3.1.0; Node 26.13.1; Python 3.13.18;
macOS arm64; loopback HTTP. Evidence: `experiments/a2a-signed-requests/` (not yet committed; SHA-256 over the
`shasum` list of its source files in byte order: `be05550aad6a5cd01e21648ce5b0445e333e308959fc36d1dacb3400a1527627`).

**What the SDK did and did not do:** it supplied card parsing, transport, JSON-RPC and dispatch. It implements
none of D-056 by itself. Signing was a client add-on; extension-first ordering, the `Authorization` check,
replay rejection and both challenge headers on the SDK server were experiment code. The unmodified SDK client
sends its request before learning that it cannot authenticate.

**Requirements for future implementation (owner):**
- The `AEN-Signature` scheme name is compared **case-insensitively**, as HTTP authentication schemes are
  (RFC 9110 §11.1). Case-sensitive matching must not be required.
- A request with duplicate `Authorization` headers is **rejected explicitly**. An implementation must not rely
  on Node's default header handling, which silently keeps only the first.

**Divergence in the evidence:** the experiment matched the value case-sensitively and rejected `aen-signature`.
Its case-change cases altered the header after signing. **A validly signed request with a differently cased
scheme name has not been tested** and must be accepted by an implementation.

**Remaining limitations and untested areas:**
- Other SDKs, languages and A2A implementations.
- TLS, proxies (including TLS termination and target URI reconstruction), separate hosts and clock skew
  between hosts.
- Durable replay protection, replay across restart and concurrent replay.
- Real `GetTask` and `CancelTask` calls from the SDK; the order extension; signed responses.
- Registry key lookup, key binding lifecycle and root of trust.
- Rate limiting; duplicate headers other than `Authorization`; custom protocol bindings.
- Live card discovery and validation by a client was only minimal (interface URL equal to the configured
  address); D-056 leaves its definition to the prerequisite feature.
- On the SDK server the library reports many failures as one `InvalidSignature`, so those cases show rejection
  but not always which check caused it.
- The experiment's header parsing and in-memory replay set are not fit for reuse.

**Not decided by this record:** whether `Authorization` must be covered by the signature (tested as an
experimental condition only); the extension URI and parameters and other profile values; key rotation and
recovery; root of trust; the conflict between Feature 004 FR-022 and Feature 002 FR-003 on fetching the live
card during negotiation; OD-1; OD-3; OD-8.

## D-058 — Identity baseline, Google Agent Identity for the initial demo, and live card security bootstrap
**Status:** Accepted (owner, 2026-12-22; Features 002–004). Architecture and specification direction only;
**nothing in this record is implemented**, and the prerequisite feature (D-055) is still not created.

**1. Authentication baseline**
- RFC 9421 HTTP Message Signatures, declared as the `AEN-Signature` scheme (D-056), is the **universal AEN
  authentication baseline** for every agent, on any provider.
- The receiving agent verifies the signature and binds the signing public key to the canonical AEN Agent ID
  through the AEN trust model (the Registry key binding of D-054).
- The signature covers the HTTP components and request integrity data required by the AEN security profile.

**2. Initial demo identity: Google Agent Identity**
- The first AEN demonstration and launch are centred on **Google Agent Identity**. It is a real, visible part of
  the application architecture and demo flow, not a later integration or a presentation mention.
- Google Cloud-hosted agents in the initial demo use it.
- It authenticates a workload/agent identity. It does **not** replace `AEN-Signature`, which authenticates
  the sender and protects the integrity of each HTTP request.
- The identity is associated with the canonical AEN Agent ID through an explicit trust profile and a
  subject-to-Agent-ID mapping. The provider identifier never becomes, or derives, the AEN Agent ID (FR-041).
- The integration and verification flow, and what is not yet validated, are in
  `docs/architecture/GOOGLE_AGENT_IDENTITY.md`.

**3. Provider independence**
- AEN owns the canonical Agent ID and its trust model.
- Agents on AWS, on-premises or elsewhere may use different identity providers, each integrated through an
  explicit trust profile and subject-to-AEN-Agent-ID mapping.
- Google Agent Identity is the primary identity integration of the initial demo only.

**4. Live Agent Card security bootstrap**
Before **every** outgoing A2A message:
1. read a fresh `ACTIVE` Registry record;
2. select the endpoint from the Registry's verified record;
3. fetch the card from the Registry-verified origin through the existing SSRF-safe pinned egress;
4. validate the card schema and that its interface equals the selected endpoint;
5. require the negotiation and signed-request extensions, and the order extension for order messages;
6. require `AEN-Signature`. A card can cause a refusal but never weakens the AEN baseline.

Agent Cards are **not cached** in v1. If any step fails, no A2A message is sent, there is no fallback to cached
data or a weaker method, and the buyer records a bounded reason, observed by the buyer only. The check is a
technical prerequisite, not a commercial negotiation action. The Registry and endpoint selection keep their
current authority; no URL from a card is contacted.

**Effect on earlier records** (their text is not edited):

| Record | Effect |
|---|---|
| Feature 002 C-003 | **Amended:** negotiation also fetches the live card, for validation and security requirements. The endpoint still comes from the Registry. |
| D-052 | **Extended:** its check applies to every outgoing A2A message, not only order messages, with the added requirements above. Its "negotiation keeps C-003 exactly" no longer applies. Its egress, failure and no-cache rules stay. |
| D-039 | **Partly superseded:** the Personal Agent no longer relies on the contract alone for security and extension requirements; it also verifies them on the live card. The Registry copy stays unchanged. |
| D-055 | **Authorization extended** to the amendments listed below. |
| D-056 | Its item "the prerequisite feature must define how a client discovers and validates the live Agent Card" is **answered** by section 4. |
| D-057 | The conflict it lists as undecided (Feature 004 FR-022 against Feature 002 FR-003) is **resolved** by section 4. The gate result is unchanged and did not test this bootstrap. |
| D-053 | Unchanged, and added to: the Google Cloud-hosted Personal Agent uses Google Agent Identity. |
| D-054 | Unchanged. Its alternative "Google workload identity", not selected as the message authentication, stays not selected; Google Agent Identity is added **beside** signed requests. |
| D-036, D-044 | Still describe the implemented mechanism; not amended here. |

**Additional contract amendments authorized** (documentation is amended now; behaviour changes are delivered by
the prerequisite feature): Feature 002 C-003, FR-003, FR-005, the affected scenario, `agent-cards.md`,
`negotiation-extension.md`, `cli.md` and `data-model.md`; Feature 003 FR-003a and `a2a-order-mapping.md`,
including the added security checks. Order semantics and D-047 to D-051 are preserved.

- **Alternatives** (not selected): storing security fields in the Registry copy (stale for `ACTIVE` agents, and
  Registry data would act as a trust source); caching a card from first contact (misses same-origin changes).
- **Limitations:** the bootstrap proves where a card came from, not who holds that origin. Endpoint identity
  continuity (OD-8) and the Registry root of trust stay unresolved. Each message costs one more request and
  depends on the counterpart's card endpoint.
- **Not decided:** where and when the Google identity is verified and how it travels; whether a missing Google
  identity alone refuses a request; where the subject mapping is stored and how it changes; which feature
  delivers the integration; how FR-042 applies to Preview parts of the Google runtime; whether
  `Authorization` must be covered by the signature; key rotation and recovery; root of trust; OD-1; OD-3; OD-8.

## D-059 — Changing the origin of an agent that has signing-key history
**Status:** Accepted (owner, 2026-12-24). Architecture and specification direction only; **not implemented**.

**Numbering note:** D-053 to D-058 are recorded with Feature 004 and are not yet in this copy of the log. This
record keeps its number; merge them in order.
*Since reconciled: D-053 to D-058 now precede D-059 in this log.*

**Context:** signing keys are bound to the AEN Agent ID in the Registry (D-054). Lost-key recovery requires
owner authentication, fresh DNS TXT proof at the existing verified origin and replacement-key proof of
possession. Changing an agent's origin requires only owner authentication (Feature 001 FR-010, FR-017), and the
new origin is then what gets verified.

**Threat:** an attacker holding only a stolen owner credential changes the agent's origin to a domain they
control, verifies it, then runs recovery with DNS proof at that origin and their own key. Every recovery proof
validates, and the attacker's key speaks for the victim's Agent ID.

**Decision:**
1. Once an agent has signing-key history, changing its verified origin **MUST** require authorization signed by
   its currently `ACTIVE` signing key.
2. Owner authentication is still required; the key authorization is additional.
3. If the `ACTIVE` key is lost, the owner first completes the approved recovery at the **existing** verified
   origin: owner authentication, fresh DNS TXT proof there, and replacement-key proof of possession. Recovery
   atomically activates the replacement and revokes the old key. The owner then authorizes the origin change
   with the newly `ACTIVE` key.

**The recovery policy is unchanged.** It is neither weakened nor narrowed: the three proofs still determine
recovery eligibility, and an existing `ACTIVE` key does not prevent recovery.

**Interaction with the key lifecycle:** registration, rotation, recovery, revocation, one `ACTIVE` key per
agent and permanent deactivation are as approved. Key history is not erased by revocation, so revoking a key
does not remove the requirement. After revocation the origin cannot change until recovery.

**Rationale:** the recovery proof depends on the verified origin, so the credential that recovery is meant to
survive must not be able to move that origin alone.

**Consequences and compatibility:**
- Narrows D-010 and Feature 001 FR-017, under which a change needed only fresh verification; their text is not
  edited here except for amendment notes. The Agent ID is still unchanged by an origin change.
- Feature 001: for agents with key history, `PATCH /v1/agents/{agentId}` gains a required authorization. This
  is not an additive change. Agents without key history are unaffected.
- **Migration:** no existing agent has a key, so none is protected until it registers one. Until then a stolen
  owner credential can still move its origin and register a key.
- An owner who has lost both the key and control of the origin cannot move the agent; they register a new one,
  with a new Agent ID.
- DNS control of the origin and the owner credential should be held separately; if both are compromised,
  recovery gives no protection.

**Affected:** Feature 001 (`spec.md` FR-017, `data-model.md` §2, `contracts/openapi.yaml` `changeAgentOrigin`);
the D-055 specification (`specs/identity-security/`); Feature 004 FR-041 item 5 (not yet amended).

**Recommendations, not decisions:** the proof format, routes, error codes and challenge limits in §7.3 and §8.5
of the D-055 specification.

**Not decided:** recovery when the key is lost after an authorized change and before the new origin is verified
(D-055 specification, open item 13); the other open items in its §17; root of trust.

## D-060 — Initial Agent identity binding
**Status:** Accepted (owner, 2026-12-24). Architecture and specification direction only; **not implemented**.

**Numbering note:** D-053 to D-058 are recorded with Feature 004 and are not yet in this copy of the log.
*Since reconciled: D-053 to D-058 now precede D-059 in this log.*

**Context:** registration accepts only an origin, so an agent exists without a signing key (Feature 001).
D-059 protects the origin once an agent has signing-key history. Before that, only the owner credential stands
between a thief and the agent.

**Threat:** an attacker with a stolen owner credential takes over an agent that has no key in either order:
registers their own first key and then authorizes a move to their domain with it, which satisfies D-059; or
moves the origin first and then registers a key. Either way recovery, which needs DNS proof at the verified
origin, is no longer available to the owner. Requiring a key at registration is still not enough if a
never-verified origin can be moved with the owner credential: the thief moves it, verifies it and recovers
there.

**Why owner authentication alone is insufficient:** it is one bearer credential. Whatever it can do alone, a
thief can do. An agent's identity binding therefore exists from creation, and only that key can move the
origin.

**Approved decisions:**

- **D-060-A — Mandatory initial signing key.** Every new agent registration MUST include a public signing key and
  a valid proof of possession for it. Agent creation and initial `ACTIVE` key creation MUST happen atomically in
  one database transaction. If validation or any step fails, neither is committed. No new keyless agent
  registration is permitted.
- **D-060-B — Origin-change authorization before first activation.** Every origin change MUST be authorized by
  the current `ACTIVE` signing key, including while the agent is `PENDING_VERIFICATION` and before its first
  activation. Owner authentication alone is insufficient. This extends D-059 and keeps its rule for agents with
  established key history.
- **D-060-C — Existing keyless agents.** They are not enrolled automatically and no key is generated for their
  owners. They are retired and registered again under the new contract. No existing agent is retired,
  deactivated, migrated or modified until the environment inventory and deployment status are verified and the
  action is separately authorized.

**Unchanged:** the recovery procedure (owner authentication, fresh DNS TXT proof at the existing verified
origin, replacement-key proof of possession), rotation, emergency revocation, at most one `ACTIVE` key per
agent (exactly one at creation) and permanent deactivation.

**Consequences and compatibility:**
- Feature 001 registration changes in a breaking way, and so does origin change. D-055 authorized only additive
  Feature 001 amendments; this record is the basis for these.
- D-059's text stands. Its statements that agents without key history are unaffected, and that a stolen
  credential can act until a key is registered, no longer describe the target: new agents always have history,
  and keyless agents are retired.
- Retirement is deactivation (D-010): a re-registered agent gets a new Agent ID.
- A never-verified agent whose key is lost is verified at its registered origin first, then recovered.
- Owner tooling must generate a key pair and sign the proof before registering.
- Feature 004 FR-007, FR-041 and User Story 1 need amendment. Features 002 and 003 are not changed by this
  record.

**Boundaries — not decided here:** challenge-first or self-timed proof; the proof's payload, wire format and
algorithm; challenge lifetime and rate limits; a two-phase origin transition; whether any external or
production-like Registry instance exists; API versioning and `/v1` compatibility; whether recovery may apply to
an agent with no key history.

**Technical proposals, not approved:** the registration protocol in §7.4 of the D-055 specification, and the
recommendations in its §17.

## D-061 — Keyless agents are not eligible for signing-key recovery
**Status:** Accepted (owner, 2026-12-24). Architecture and specification direction only; **not implemented**.

**Context:** the approved recovery rule accepts recovery whenever owner authentication, a fresh DNS TXT proof at
the existing verified origin and replacement-key proof of possession all validate. D-060-C says keyless agents
are retired and registered again. Read alone, "whenever" would let a keyless agent obtain its first key through
recovery. D-060 left that question undecided.

**Decision:**
- An agent that has **never had signing-key history is not eligible** for signing-key recovery.
- Such an agent follows retirement and re-registration under the new registration contract, receiving a new
  Agent ID and a new signing key.
- The test is whether signing-key history has ever existed, not whether a key is currently `ACTIVE`.

**Unchanged:** for an agent with signing-key history, recovery is accepted whenever the three proofs validate.
An existing `ACTIVE` key does not prevent it, and the Registry does not require proof that the current key is
unavailable. A revoked key does not remove history.

**Operations are distinct:** registration creates an agent with its first key; rotation replaces an `ACTIVE`
key with that key's signature; recovery replaces the key of an agent that has history; retirement and
re-registration ends one agent and creates another.

**Relation to earlier records** (their text is not edited):
- Answers D-060's open question on recovery without key history, and completes D-060-C: there is no enrolment
  path for a keyless agent.
- D-059: its migration note that no existing agent is protected "until it registers one" no longer describes
  the target, since an existing keyless agent has no way to register one.
- D-055: recovery, one of the matters its direction left open, applies only to agents with key history.

**Consequences:** a keyless agent cannot keep its Agent ID. If key history were lost, for example by restoring
an old Registry backup, affected agents would be refused recovery rather than admitted. No existing agent is
retired, deactivated or migrated until its deployment and environment status is verified and the action is
separately authorized (D-060-C).

**Not decided by this record:** eligibility by agent lifecycle status; recovery when a key is lost after an
authorized origin change and before the new origin is verified; error codes and refusal behaviour.

## D-062 — Signing-key recovery eligibility and agent lifecycle
**Status:** Accepted (owner, 2026-12-24). Architecture and specification direction only; **not implemented**.

**Context:** the D-055 specification proposed that recovery be available only while an agent is `ACTIVE`. The
approved recovery rule has no such condition, and D-061 left eligibility by lifecycle status undecided.

**Decision:** the proposed `ACTIVE`-only restriction is removed. Recovery eligibility is based on signing-key
history and the availability of a verified origin, not solely on the current lifecycle status.

1. The agent MUST have signing-key history.
2. A verified origin MUST be available as the DNS recovery anchor.
3. All three recovery proofs MUST validate: owner authentication; a fresh DNS TXT proof at the applicable
   verified origin; and replacement-key proof of possession.
4. An existing `ACTIVE` key does not prevent recovery.
5. A revoked key does not remove signing-key history.
6. A keyless agent remains ineligible regardless of lifecycle status.

A `PENDING_VERIFICATION` agent may therefore be eligible if it retains an applicable previously verified origin
and all proofs validate. One without any verified origin available as an anchor is ineligible until that
condition is established. No blanket `ACTIVE` requirement applies to recovery.

**Relation to earlier records** (their text is not edited):
- D-059: unchanged. An origin change needs the `ACTIVE` key; a lost key is first recovered at the existing
  verified origin.
- D-060: unchanged. A never-verified agent has a key but no anchor until its origin is verified.
- D-061: unchanged, and its open question on lifecycle status is answered. A verified origin is required in
  addition to key history.
- D-010: deactivation stays permanent, so a deactivated agent cannot recover.

**Current-system note (fact, not part of the decision):** an origin change overwrites the stored origin and is
the only way an agent returns to `PENDING_VERIFICATION`. No previously verified origin is kept for that agent
today.

**Open for D-063 — not decided or implied here:** the pending-origin data model; how long the old origin is
retained; how an origin transition commits or rolls back; recovery behaviour during an in-progress transition;
and which origin is authoritative in each phase.

**Also not decided:** eligibility of rotation by lifecycle status; error codes; whether recovery changes
lifecycle status.

## D-064 — Minimum signed A2A contract for the first demo (M2)
**Status:** Accepted (owner, 2026-12-24). **D-063 stays reserved** for the two-phase origin transition and is not decided.
**Amended by D-065:** item 5's key retention clause and the limitation on receiver limits and key pre-check.

**Approved** (section numbers are those of the D-055 specification):

1. `ecdsa-p256-sha256`; 64-byte `r||s` signatures; public keys as P-256 JWK.
2. `Authorization` is covered by the signature. Its value is `AEN-Signature`.
3. The identifiers and header names of §5.1.
4. Signature lifetime 60 s, clock skew 5 s, revocation window 10 s.
5. One receiver per Agent ID; replay nonces durable in the receiver's SQLite store; no public key is kept
   between requests (so §10.2 is not used).
6. An inactive caller gets 401, not 403.
7. Registration is challenge-first with the §7.4 payload: 10-minute challenges, 30 per hour and 10 open per owner.
8. A2A requests use `AEN-Signature` only, with no Bearer fallback. Owner authentication through OIDC is separate
   and unchanged. The token issuer is removed if it has no other legitimate use.
9. `/v1` is not changed incompatibly until it is established that no Registry exists outside local development.

**Temporary demo limitations** (approved; they do not reverse any decision):

- No signing-key rotation, recovery or emergency replacement. A lost or compromised key means deactivating the
  agent, which revokes the key, and registering again.
- Any origin change is refused for an agent with signing-key history. This meets D-059 and D-060-B by refusing;
  the signed change they permit is not implemented yet.
- No four-bucket receiver limits or key pre-check (§10.2, §10.3), no restore procedure (§9.5, open item 9) and
  no detailed refusal events.
- Not deferred: the separate Registry rate limit for key lookups (H-07), permanent key history and unique
  thumbprints.

**How decision 9 was applied (2026-12-24).** The repository defines no Registry deployment on any branch, the GKE
experiment is marked prepared and not applied, and no Terraform state exists. That does not prove that no
instance exists. Compatibility is therefore kept: the Registry setting `AEN_AGENT_SIGNING_KEYS` is `optional` by
default (keyless registration still works, and a key with proof is also accepted) and `required` enforces
D-060-A. The local demo uses `required`. Until a deployment uses `required`, D-060-A is not enforced there.

**Google Agent Identity** remains mandatory for the hosted demo (D-058) and is not part of this milestone.

## D-065 — Receiver abuse limits, seller selection and Bring Your Own Agent (M2)
**Status:** Accepted (owner, 2026-12-24). Specified in `specs/006-bring-your-own-agent/spec.md`.

**Context.** SEC-2 was reproduced on 2026-12-24: 300 unsigned requests used a seller's whole
`key_resolution_ip` allowance and the next legitimate, signed request got 503.

**Approved:**

1. **Adopt the receiver protections of D-055 §10** (pre-verification, four budgets, in-flight caps).
   **This amends D-064:** item 5's "no public key is kept between requests (so §10.2 is not used)" and the
   temporary limitation "no four-bucket receiver limits or key pre-check". The rest of D-064 is unchanged,
   including one receiver per Agent ID and durable replay nonces.
2. **Accept the first-contact limitation** (below) for this release.
3. **Persisted refusal events are capped** at 60 per receiving agent per minute. Further refusals are only
   counted, and written as one summary event per minute. "Per agent" means the receiver: a claimed caller ID
   is unauthenticated and must not be a counter key. This settles D-055 open decision 11 for M2.
4. **Default seller selection is the lowest Agent ID** among the qualifying candidates checked (at most 10);
   the others are reported. An explicit choice is never replaced.
5. **The examples are a buyer and a seller** that use only the SDK `packages/agent-sdk`.

**Security requirements** (owner):

- A cached key is never an authentication authority: every accepted request needs a fresh Registry lookup.
- The cache is bounded, expires entries, and is empty after a restart. Registry status and key state decide.
- Forwarded source addresses are read only from configured trusted proxies.
- Refusal counters are bounded in cardinality and memory, and logging must not be a second way to fill storage.

**Refinement of D-055 §10.2.** "Evicted when a lookup returns a different key ID" means: evict a held key
whose key ID differs from the one the Registry returns. A request that names a random key ID therefore
cannot evict a caller's correct entry.

**Values chosen in implementation** (not fixed by the owner; configurable in code): cache 1000 callers,
15 minutes after the last accepted request; 10,000 source-address buckets; 120 HTTP request log records per
minute. Budgets are D-055 §10.3's.

**Known limitation — first contact under a distributed flood.** A caller whose key the receiver does not
hold (never seen, idle for over 15 minutes, or any caller after a restart) shares the unverified budget of
4 per second with attackers. One source address can take at most half of it. Two or more addresses can take
all of it and keep such a caller out for as long as the flood lasts. Callers behind the attacker's own
address (NAT, an untrusted proxy, or one local machine) share that address's budget even with one source.
This release does not protect first contact against that.

**Unchanged:** the `AEN-Signature` wire profile, D-058, D-059 to D-063, the Registry's limits and its
refusal to read forwarding headers. No token issuer is introduced.

## D-066 — M2 hardening: limits, preview scope and SDK independence
**Status:** Accepted (owner, 2026-12-24). Amends D-065 only in how its values are set.

**Approved:**

1. D-065 and its five decisions remain authoritative.
2. SEC-2 is mitigated. The first-contact distributed-flood limitation stays open: acceptable for a controlled
   developer preview, and SEC-2 **remains a public-release blocker**.
3. Limits: 1000 cached callers, 15 minutes idle expiry, 10,000 source addresses, 120 HTTP log records per
   minute. They must be configurable, documented and bounded.
4. The SDK must be independently installable and must not depend on the Registry implementation.
5. The four-commit structure is approved in principle.

**Implementation details** (chosen while implementing; approved by the owner, 2026-12-24):

- Accepted ranges: cached callers 1–10,000; idle expiry 60–3600 s; source addresses 1–100,000; log records
  1–6000 per minute. A value outside its range stops the process at startup.
- Protocol code used by both the Registry and the SDK moves to `packages/protocol` (`@aen/protocol`).
- The SDK is distributed for now as two locally built tarballs. Nothing is published.

## D-067 — SDK persistence and the `KeyStore` boundary
**Status:** Accepted (owner, 2026-12-24, M2 pre-commit reconciliation), details included. File key storage is
accepted for a local developer preview, not as production-grade key management.

**Context.** Feature 006 SDK-07 said the SDK's only stored state is replay nonces. The implementation also
wrote the private key and a registration record, and could create a key implicitly.

**Direction (owner):** a `KeyStore` abstraction; private-key persistence under explicit developer control; a
protected local filesystem implementation; an interface that can take KMS and other providers later;
registration metadata apart from key material and without secrets.

**Proposed:**

1. `KeyStore` returns an `AgentSigner` (public key and `sign`), never a private key, so that a KMS fits.
2. `fileKeyStore` is the only implementation: an unencrypted PKCS#8 file, owner-only. `loadAgentHome` has no
   default; the application passes the store.
3. A key is created only by `register`, never replaced, and never re-created when missing.
4. The behaviour of every write is in
   [the persistence contract](../../specs/006-bring-your-own-agent/contracts/persistence.md).

**Unchanged:** D-055 §12 for the AEN agents (key file, mode 0600, never in environment, logs, events or a
database), D-060 and the key lifecycle: no rotation, recovery or migration. A store whose key is not a file
is an extension point only; using one for the AEN agents would need a decision amending §12.

## D-068 — Developer preview hardening: fair budgets, retention and safe defaults
**Status:** Implemented under the owner's remediation mandate of 2026-12-25. The parameter values are the
implementer's choice and open to the owner's change. Amends D-064 (default of `AEN_AGENT_SIGNING_KEYS`) and
D-065 (admission budgets; the Registry may now read forwarding headers from configured proxies).

1. **Budgets are shared by owner and address prefix.** The Registry's key answer carries an opaque
   `ownerGroup` (HMAC of the owner's issuer and subject under the cursor key). A receiver gives all agents of
   one group one budget. IPv6 sources are counted per /64.
2. **Part of each shared budget is reserved** (50%) for keys that have used little: a priority allowance of 6
   requests, refilling at one per 5 s, per owner; 2, refilling at one per 30 s, per unverified source.
3. **Unchanged:** every accepted request needs a fresh Registry lookup. A held key or group only sorts
   requests into budgets; it never authorizes.
4. **The mock sign-in is served on loopback only.** Startup fails otherwise.
5. **New agents need a signing key by default.** `AEN_AGENT_SIGNING_KEYS=optional` is the explicit
   compatibility setting; it changes nothing for agents already registered.
6. **Trusted proxies are opt-in** for the Registry and SDK agents (`AEN_TRUSTED_PROXIES`); default none.
7. **Retention:** the worker deletes rate buckets after 25 h, idempotency records and replay secrets at
   expiry, and key challenges 24 h after expiry, in batches of 1000. Agents, keys, key events, lifecycle
   events and verification attempts are kept.
8. **Local hosting** runs the Registry as a non-superuser login holding only the migrations' role.

**Rejected:** a central token issuer, proof of work, invitations and a shared limiter service (new protocol
or infrastructure, out of preview scope).

**Residual:** fairness is per owner, so it depends on owners being costly to create. About 20 owners active
in the same instant, or about 70 owners at their sustained allowance, can use up the reserve. A flood from
many addresses still blocks first contact. SEC-2 therefore stays a public-release blocker for anything
beyond a local preview.

## D-069 — Developer preview hardening: agent listen address, replaced challenges and container logs
**Status:** Implemented under the owner's remediation mandate. The retention and log sizes are the
implementer's choice and open to the owner's change. Completes D-068 items 4 and 7.

1. **Agent processes in local development listen on loopback only.** The Market Agent's owner routes ask
   the Registry who owns the agent, so they accept the simulated sign-in whenever the Registry does. Startup
   fails on any other `AEN_HTTP_HOST`. Production-like profiles, which refuse local development, are
   unaffected.
2. **Replaced domain challenges are deleted 7 days after invalidation** (migration 010). An agent's current
   challenge is never deleted, so owner views and renewal are unchanged. Verification attempts are kept;
   their reference to a deleted challenge becomes null, as at deactivation.
3. **Compose container logs rotate** at 3 files of 10 MB.

## D-070 — Hybrid Agent Capability Model
**Status:** Accepted direction (owner, 2026-12-27). **First step only** is implemented (Feature 008, D-071);
capability changes after registration and an action policy are not.

An Agent is one economic actor with one canonical ID, not a buyer or a seller. It declares capabilities at
registration; they may change later under owner authorization, with an audit record. Buyer and seller are roles
in a transaction. A capability never authorizes an action or a payment. AEN-Signature is unchanged.

Full record, including its conflicts with Feature 001, D-011, D-018 and Feature 002 C-005:
[D-070](D-070-hybrid-agent-capability-model.md). Architecture and impact:
[Hybrid Capability Model](../architecture/HYBRID_CAPABILITY_MODEL.md).

## D-071 — A generic negotiation skill identifier: `commerce-negotiation`
**Status:** Accepted (owner, 2026-12-27; Feature 008 brief). First step of D-070.

An Agent that trades anything other than groceries should not advertise `grocery-price-negotiation`.

1. `commerce-negotiation` is a second identifier for **the same contract**: the negotiation and order
   extensions, payloads and signatures are unchanged, and no protocol message changes.
2. `grocery-price-negotiation` stays valid and stays the SDK's default. Nothing already registered changes.
3. A caller names the identifier it searches for. Seller selection without one behaves as before, so it does
   not find commerce-only sellers. Status counts either identifier as a seller.
4. The Registry needs no change: it indexes whatever skills the Agent Card declares.
5. The identifier is a capability (D-070). It never authorizes an action.

Rejected: renaming the old identifier (breaks registered agents and their callers); accepting any skill
identifier (the identifier states which contract the Agent speaks).

## D-072 — Payment is a separate resource; the order contract is unchanged
**Status:** Accepted (owner, 2026-12-27; Feature 009). Implemented against a simulated chain only.

A payment is its own record, lifecycle and A2A extension, linked to an order by `orderId`. An order's paid
state is **derived** from independently verified payment evidence.

1. `order-v1` does not change: schema, statuses, refusal reasons and the `Not paid` notice stay. Accepted
   consequence: the notice is wrong for a paid order, and older buyers cannot learn that it was paid.
2. A seller that takes payment refuses to cancel an order with an accepted submission using the existing error
   `-32004`, until the authorization is proven unusable.
3. It may expire an unpaid order after 15 minutes, releasing stock only when nothing can still settle. This adds
   a seller-initiated cancellation to Feature 003, for payment-taking sellers only.
4. The payment extension is optional in the card, so existing buyers can still use the seller.

Rejected: a `PAID` order status or a changed notice (breaks the strict v1 contract).

## D-073 — Provider-neutral payment adapters; Base Sepolia USDC only
**Status:** Accepted (owner, 2026-12-27; Feature 009). Implemented against a simulated chain only.

Three ports: wallet signer, facilitator, chain reader. The only supported network and token are Base Sepolia
(`eip155:84532`) and its designated USDC, fixed in code. Anything else needs a code change and a new decision.
This is not mainnet support; USDC on Base remains the long-term direction (D-006). Test tokens have no intended
real economic value.

Rejected: building directly on one vendor's SDK (constitution XI).

## D-074 — x402 v2 payment data over AEN's signed A2A messages
**Status:** Accepted (owner, 2026-12-27; Feature 009). Implemented against a simulated chain only.

The seller sends an x402 v2 `PaymentRequired`; the buyer returns an `exact` EIP-3009 `PaymentPayload`, inside
a new `aen.payment` extension; a facilitator submits it. The nonce is derived from the payer and the order
(accepted by the published facilitator code; the hosted service is unproven until the testnet run). This is **not** the x402 HTTP or A2A transport, not AP2, and does not
replace the charter's separate paid-API illustration.

**Constitution amendment (1.1.0 → 1.2.0, MINOR):** principle VI now allows x402 for agent-to-agent purchases as
well as paid API access. Rationale: its signed-transfer data fits both, and it still supplies no
authorization, fulfillment or delivery. Updated with it: `docs/protocols/X402.md`, `docs/protocols/README.md`,
`docs/architecture/OVERVIEW.md`, `docs/architecture/TECHNOLOGY_MAPPING.md`,
`docs/vision/DESIGN_PRINCIPLES.md`.

Rejected: x402 over HTTP `402` (a second, unsigned endpoint); a buyer-broadcast plain transfer (needs gas,
carries no order link).

## D-075 — One owner-controlled wallet per Agent; local test key first
**Status:** Accepted (owner, 2026-12-27; Feature 009). Implemented against a simulated chain only.

- One wallet per Agent, controlled and funded by its owner. AEN and the Registry hold no key and no funds.
- First signer: a local test key. CDP integration is deferred.
- The Agent process enforces per-payment and rolling 24-hour limits and the buyer owner's allowlist of seller
  Agent ID and address. Demo ceilings (owner, 2026-12-27): 5 USDC per payment, 10 USDC per rolling 24 hours,
  wallet balance at most 20 USDC.
- One authorization per order; retries reuse it.

**Accepted risk:** process-enforced limits are not a strong boundary against a compromised Agent process. Keep
the test balance small. No general security framework is added.

## D-076 — Each party verifies settlement from the chain
**Status:** Accepted (owner, 2026-12-27; Feature 009). Implemented against a simulated chain only.

Buyer and seller each read the chain: chain 84532, a successful receipt, and USDC logs showing
`Transfer(payer, payTo, amount)` and `AuthorizationUsed(payer, nonce)`. A facilitator response alone is never
proof.

**Confirmation depth (owner, 2026-12-27):** 25 Base Sepolia **L2** blocks. This is not Ethereum L1 finality,
which the initial demo does not require. It must be reconsidered before any mainnet use.
