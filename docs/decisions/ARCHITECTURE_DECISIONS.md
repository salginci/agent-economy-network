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

**Context:** offer expiry (a 120 s offer lifetime), the expiry sweep and the buyer's proactive token
refresh need to be tested at chosen times. Waiting in real time would make those tests slow and
unreliable.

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
