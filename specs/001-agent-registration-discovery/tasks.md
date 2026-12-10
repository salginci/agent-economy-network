# Tasks: Agent Registration & Discovery (Feature 001)

**Input**: Design documents from `specs/001-agent-registration-discovery/`: spec.md (FR-001–FR-025,
US-001–US-005), plan.md, research.md (R-01–R-20), data-model.md, contracts/openapi.yaml (v0.3.6),
quickstart.md, and decision records D-009–D-018 in `docs/decisions/ARCHITECTURE_DECISIONS.md`.

**Generated**: 2026-12-09 by `/speckit-tasks`. This replaces the earlier pre-clarification task list.

**Tests**: Included. The owner explicitly asked for security and concurrency tests, and
Constitution X requires evidence for every acceptance criterion. Within each story, write the tests
first and confirm they fail before implementing.

**Safety boundary (Constitution VIII)**: Every task is local or test-only. There are no mainnet,
wallet, testnet, paid infrastructure, or production-credential tasks. Automated tests never perform
real external DNS or HTTP requests and never contact `market.shop-demo.net` (R-20).

**Organization**: Tasks are grouped by user story. All five stories are P0. They are ordered by
dependency: US1 → US2 → US4 → US3 → US5. US4 comes before US3 because discovery reuses the
public-profile projection.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1–US5, mapping to spec.md US-001–US-005
- Every task names its file path(s) and its trace (FR / D / R / data-model field).

## Path Conventions

The service lives in `services/registry/` (plan.md, Project Structure):
- source: `services/registry/src/`
- migrations: `services/registry/db/migrations/`
- tests: `services/registry/test/{unit,integration,contract,security}/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Project initialization with the approved baseline (D-009) and test isolation (R-20).

- [X] T001 Create the `services/registry/` skeleton (`src/`, `db/migrations/`, `test/{unit,integration,contract,security,support}/`) with `package.json` (type module, `engines.node` `>=26`), and a strict `tsconfig.json` targeting Node.js 26 (D-009, plan Project Structure)
- [X] T002 Check compatibility with Node.js 26 and pin **exact** versions of `fastify`@5, `undici`, `tr46`@6, `ipaddr.js`, `ajv`@8, `jose`, `pino`, `pg` and `node-pg-migrate` (both approved 2026-12-09, D-009; pin them only after a local smoke test of connection, migration up/down, and PostgreSQL 18 Testcontainers), `vitest`, `testcontainers`, `@testcontainers/postgresql`, and `typescript` in `services/registry/package.json` and its lockfile. Record the pinned versions in the version table of `specs/001-agent-registration-discovery/research.md` (D-009, IV-2)
- [X] T003 [P] Configure linting and formatting in `services/registry/eslint.config.js` and `services/registry/.prettierrc` (engineering)
- [X] T004 [P] Configure Vitest projects (unit, integration, contract, security) in `services/registry/vitest.config.ts` (D-009, R-15)
- [X] T005 [P] Implement a Testcontainers PostgreSQL 18 helper that applies migrations per test run in `services/registry/test/support/postgres.ts` (D-009, R-15)
- [X] T006 [P] Implement the external-network guard. It fails any test that performs real outbound DNS or HTTP, and is loaded from the Vitest setup file. Files: `services/registry/test/support/noExternalNetwork.ts` and `services/registry/test/support/setup.ts` (R-20, Constitution VIII)
- [X] T007 [P] Add a local-only PostgreSQL 18 compose file in `services/registry/docker-compose.local.yml` and a placeholder-only `services/registry/.env.example`, containing no secrets and no real credentials (CLAUDE.md, D-009)
- [X] T008 [P] Add npm scripts: `lint`, `typecheck`, `test:unit`, `test:integration`, `test:contract`, `test:security`, `db:migrate`, and an OpenAPI 3.1 lint of `specs/001-agent-registration-discovery/contracts/openapi.yaml` using a pinned linter. File: `services/registry/package.json` (engineering, Constitution XIII)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Schema, configuration guard, authentication, error model, idempotency, rate limiting,
audit/event writer, and test fixtures that every story needs.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

### Configuration and environment guard

- [X] T009 [P] Write unit tests for profile resolution and the startup guard. A missing or unknown profile must resolve to `production`. `production`/`staging` with local mode, the mock principal, or Simulated DNS enabled must refuse to start. Test file: `services/registry/test/unit/config/startupGuard.test.ts` (R-12, FR-022, C-001)
- [X] T010 Implement typed configuration loading and the startup guard in `services/registry/src/config/config.ts` and `services/registry/src/config/startupGuard.ts`. Key names follow the R-12 proposal (OI-3) and default to disabled. The replay-secret key comes from the environment or a secret store, never the database (R-12, D-017)

### Database schema (migrations)

- [X] T011 Create migration `services/registry/db/migrations/001_agent.sql` for data-model.md **Agent**: Agent.agent_id, Agent.owner_issuer, Agent.owner_subject, Agent.canonical_origin, Agent.origin_kind, Agent.agent_card_url, Agent.status, Agent.current_challenge_id, Agent.card_snapshot, Agent.card_digest, Agent.a2a_protocol_version, Agent.ownership_truth_label, Agent.created_at, Agent.updated_at, Agent.activated_at, Agent.last_verified_at, Agent.deactivated_at. Include the partial unique index on ACTIVE `canonical_origin`, the DEACTIVATED/`deactivated_at` check, the tombstone null check, and the owner and discovery indexes (FR-001, FR-015, FR-019, D-010, D-016)
- [X] T012 Create migration `services/registry/db/migrations/002_agent_skill.sql` for data-model.md **AgentSkill**: AgentSkill.agent_id, AgentSkill.skill_id, AgentSkill.tags. Include the composite PK, a B-tree index on skill_id, and a GIN index on tags (FR-008, C-004)
- [X] T013 Create migration `services/registry/db/migrations/003_domain_challenge.sql` for data-model.md **DomainChallenge**: DomainChallenge.challenge_id, DomainChallenge.agent_id, DomainChallenge.bound_origin, DomainChallenge.dns_record_name, DomainChallenge.value_hash, DomainChallenge.issued_at, DomainChallenge.expires_at, DomainChallenge.attempts_started, DomainChallenge.state, DomainChallenge.invalidation_reason, DomainChallenge.consumed_at, DomainChallenge.invalidated_at, DomainChallenge.truth_label. Include the partial unique index allowing one OPEN challenge per agent (FR-016, FR-020, C-009)
- [X] T014 Create migration `services/registry/db/migrations/004_verification_attempt.sql` for data-model.md **VerificationAttempt**: VerificationAttempt.attempt_id, VerificationAttempt.agent_id, VerificationAttempt.attempt_number, VerificationAttempt.challenge_id (`ON DELETE SET NULL`), VerificationAttempt.checked_origin, VerificationAttempt.status, VerificationAttempt.result_code, VerificationAttempt.truth_label, VerificationAttempt.queued_at, VerificationAttempt.started_at, VerificationAttempt.finished_at, VerificationAttempt.lease_expires_at. Include the partial unique index allowing one QUEUED/RUNNING attempt per agent (FR-020, FR-025, D-018)
- [X] T015 Create migration `services/registry/db/migrations/005_lifecycle_event.sql` for data-model.md **LifecycleEvent**: LifecycleEvent.event_id, LifecycleEvent.agent_id, LifecycleEvent.event_type, LifecycleEvent.occurred_at, LifecycleEvent.actor_type, LifecycleEvent.from_status, LifecycleEvent.to_status, LifecycleEvent.attempt_id, LifecycleEvent.attempt_number, LifecycleEvent.attempt_status, LifecycleEvent.result_code, LifecycleEvent.truth_label. Add no free-form column. Grant the application role `INSERT`/`SELECT` only (FR-012, FR-025, D-018)
- [X] T016 Create migration `services/registry/db/migrations/006_idempotency.sql` for data-model.md **IdempotencyRecord** (IdempotencyRecord.owner_issuer, IdempotencyRecord.owner_subject, IdempotencyRecord.idempotency_key, IdempotencyRecord.operation, IdempotencyRecord.agent_id, IdempotencyRecord.request_digest, IdempotencyRecord.response_status, IdempotencyRecord.response_body, IdempotencyRecord.created_at, IdempotencyRecord.expires_at) and **IdempotencyReplaySecret** (IdempotencyReplaySecret.owner_issuer, IdempotencyReplaySecret.owner_subject, IdempotencyReplaySecret.operation, IdempotencyReplaySecret.idempotency_key, IdempotencyReplaySecret.agent_id, IdempotencyReplaySecret.ciphertext, IdempotencyReplaySecret.nonce, IdempotencyReplaySecret.key_id, IdempotencyReplaySecret.expires_at) (FR-014, D-017)
- [X] T017 Create migration `services/registry/db/migrations/007_rate_limit_bucket.sql` for data-model.md **RateLimitBucket**: RateLimitBucket.scope_key, RateLimitBucket.window_start, RateLimitBucket.count (FR-020, R-11, D-017)
- [X] T018 Write integration tests that every constraint from T011–T017 rejects invalid rows: a second ACTIVE origin, a second OPEN challenge, a second QUEUED/RUNNING attempt, attempts_started > 5, and an UPDATE/DELETE on lifecycle_event by the app role. Test file: `services/registry/test/integration/schema/constraints.test.ts` (FR-019, FR-020, FR-025)

### Core infrastructure

- [X] T019 [P] Implement the pg pool, the transaction helper (with `SERIALIZABLE`/`FOR UPDATE` helpers), and the unique-violation mapping in `services/registry/src/persistence/db.ts` (D-016)
- [X] T020 [P] Implement the UUIDv7 generator and opaque ID helpers in `services/registry/src/domain/ids.ts` (FR-001, D-010)
- [X] T021 [P] Implement RFC 9457 problem responses and the stable code/reason catalogue from `contracts/openapi.yaml` (`Problem.code`, including `INTERNAL_ERROR`, and `Problem.reason`) in `services/registry/src/api/problems.ts` (FR-013, D-017)
- [X] T022 [P] Write unit tests for the JWT principal adapter: issuer allowlist, audience, `exp`/`nbf`, and skew of 60 s or less. The principal is `(iss, sub)`, and the mock principal is unavailable in production. Also test that every failure case (missing header, malformed token, bad signature, wrong issuer, wrong audience, expired, not yet valid, unknown key) yields the same internal "unauthenticated" outcome with no validation detail exposed. Test file: `services/registry/test/unit/auth/principal.test.ts` (FR-002, C-001, R-16)
- [X] T023 Implement the `jose` OIDC/JWT principal adapter and the guarded mock principal adapter in `services/registry/src/auth/principal.ts` and `services/registry/src/auth/mockPrincipal.ts` (FR-002, C-001, R-16)
- [X] T024 [P] Implement the Pino logger with redaction of authorization headers, tokens, challenge values, raw bodies, DNS TXT contents, and resolved addresses in `services/registry/src/observability/logger.ts` (FR-012, R-14, D-018)
- [X] T025 Implement the allowlisted lifecycle event writer. It inserts only the data-model.md LifecycleEvent columns, inside the caller's transaction, and populates data-model.md LifecycleEvent.attempt_status, LifecycleEvent.from_status, LifecycleEvent.to_status, and LifecycleEvent.truth_label whenever the event concerns an attempt or a status transition. File: `services/registry/src/observability/lifecycleEvents.ts` (FR-012, FR-025, D-018)
- [X] T026 [P] Implement the counters (attempt result codes, activations, conflicts, rate-limit hits) in `services/registry/src/observability/metrics.ts` (R-14)
- [X] T027 [P] Write unit tests for replay-secret encryption: AES-256-GCM round trip, key ID selection, and no plaintext in the stored row. Test file: `services/registry/test/unit/crypto/replaySecret.test.ts` (D-017)
- [X] T028 Implement replay-secret encryption and decryption, with keys loaded from configuration, in `services/registry/src/crypto/replaySecret.ts` (D-017, data-model.md IdempotencyReplaySecret.ciphertext, IdempotencyReplaySecret.nonce, IdempotencyReplaySecret.key_id)
- [X] T029 Implement the idempotency service. The `Idempotency-Key` header is required (8–128 characters), the request digest is checked, an exact replay is answered, and a reused key with a different request returns 409 `IDEMPOTENCY_KEY_REUSED`. Retention is 24 h, with a purge. File: `services/registry/src/api/idempotency.ts` (FR-014, D-017)
- [X] T030 Implement the PostgreSQL fixed-window rate limiter, with 429 `RATE_LIMITED` and `Retry-After`. Default limits come from R-11 and are configurable. File: `services/registry/src/api/rateLimit.ts` (FR-020, R-11, D-017)
- [X] T031 Implement the Fastify v5 server bootstrap: authentication hook, problem error handler, unknown-field rejection (`UNKNOWN_FIELD`), and route registration in `services/registry/src/api/server.ts` and `services/registry/src/main.ts`. The authentication hook returns one identical 401 `UNAUTHENTICATED` body for every failure, with no JWT validation detail. The error handler maps every unexpected error, including database errors, to a generic 500 `INTERNAL_ERROR` with no stack traces, SQL, constraint names, internal messages, or upstream details; full diagnostics go only to the redacted logger (T024). Mapped expected errors keep their contract codes (FR-002, FR-013, D-016, D-017)
- [X] T032 [P] Implement the OpenAPI response validator used by integration and contract tests in `services/registry/test/support/openapiValidator.ts` (Constitution XIII)
- [X] T033 [P] Implement the test support: JWT issuance with a test key pair, and the controllable in-process DNS resolver used for rebinding and loopback scenarios, in `services/registry/test/support/auth.ts` and `services/registry/test/support/testResolver.ts` (R-15, R-20)

**Checkpoint**: The foundation is ready. User story work can begin.

---

## Phase 3: User Story 1 — Register an agent (P0) 🎯 MVP

**Goal**: An authenticated owner registers an eligible origin and receives a new Agent ID plus a DNS
TXT challenge. Nothing is fetched and no attempt is created (FR-001–FR-004, FR-018, FR-021–FR-023).

**Independent Test**: `POST /v1/agents` returns 201 with a PENDING_VERIFICATION agent and a challenge.
Invalid, reserved, unauthenticated, and owner-spoofing requests create nothing. No
`verification_attempt` row exists (quickstart §4 US-001 rows).

### Tests for User Story 1 ⚠️

- [X] T034 [P] [US1] Write unit tests for origin normalization: every FR-021 rule and reason code, including `https://MARKET.shop-demo.net:443/` → `https://market.shop-demo.net`, IDN → A-label, trailing dot, and `0x7f.1`/`2130706433`/`[::1]` → `IP_LITERAL`. Also cover the FR-022 local cases: `http://localhost:8080` allowed only in local mode, and `:80` dropped. Test file: `services/registry/test/unit/origin/normalize.test.ts` (FR-021, FR-022, R-04)
- [X] T035 [P] [US1] Write unit tests for hostname eligibility: single-label names; `localhost` and `*.localhost` (rejected in local mode too, except exact `localhost`); every entry of the pinned IANA special-use snapshot and a subdomain of each; and `.internal` → `HOSTNAME_RESERVED`. Test file: `services/registry/test/unit/origin/eligibility.test.ts` (FR-023, C-010, R-17)
- [X] T036 [P] [US1] Write a contract test for `registerAgent` (201, 400, 401, 409, 422, 429 shapes) in `services/registry/test/contract/registerAgent.test.ts` (contracts/openapi.yaml)
- [X] T037 [P] [US1] Write integration tests for US-001 scenarios 1–8: new UUIDv7, PENDING status, challenge with `attemptsRemaining` 5, **no attempt row**, no outbound I/O, `owner_id` body → 400 `UNKNOWN_FIELD`, 401 without a record, the reserved/local cases, and the registration rate limit: the 21st registration by one owner within an hour → 429 `RATE_LIMITED` with `Retry-After` and no agent created. Test file: `services/registry/test/integration/register.test.ts` (FR-001–FR-004, FR-018, FR-021–FR-023)
- [X] T038 [P] [US1] Write integration tests for idempotent registration: an exact replay returns the same agent and challenge value, a reused key with a different body → 409, and no plaintext challenge appears in any table. Test file: `services/registry/test/integration/registerIdempotency.test.ts` (FR-014, D-017)

### Implementation for User Story 1

- [X] T039 [P] [US1] Vendor the IANA Special-Use Domain Names registry CSV as `services/registry/src/domain/origin/data/special-use-domain.csv`, with `special-use-domain.meta.json` recording the source URL, retrieval date, registry "last updated" date, and SHA-256. Add a loader that verifies the checksum at startup in `services/registry/src/domain/origin/specialUseRegistry.ts` (FR-023, C-010, R-17)
- [X] T040 [P] [US1] Implement origin normalization in `services/registry/src/domain/origin/normalize.ts`: raw structure check, WHATWG `URL`, IP literal rejection, trailing-dot removal, tr46 6.x strict `toASCII` equality check, port and scheme rules, and the local `localhost` rule. The output follows data-model.md Agent.canonical_origin and Agent.origin_kind (FR-021, FR-022, R-04, D-013)
- [X] T041 [US1] Implement hostname eligibility in `services/registry/src/domain/origin/eligibility.ts`: single-label, `localhost`/`*.localhost`, the IANA suffix match, and `.internal`. Exact `localhost` is allowed only in local mode (FR-023, C-010, D-013; depends on T039, T040)
- [X] T042 [P] [US1] Implement challenge issuance in `services/registry/src/domain/challenges/issue.ts`: a 32-byte CSPRNG token, the `aen-verification=` value, and SHA-256 hashing. It sets data-model.md DomainChallenge.dns_record_name, DomainChallenge.value_hash, DomainChallenge.expires_at (issued_at + 60 min), DomainChallenge.attempts_started (0), DomainChallenge.state (OPEN), DomainChallenge.truth_label, and DomainChallenge.bound_origin, and invalidates any previous OPEN challenge. The plaintext is returned once and never logged (FR-016, R-07)
- [X] T043 [US1] Implement the registration service in `services/registry/src/domain/agents/register.ts`. In one transaction it checks rate limits, normalizes and checks eligibility, inserts the agent (data-model.md Agent.status = PENDING_VERIFICATION, Agent.agent_card_url derived), issues the challenge, stores the replay secret, and writes the `AGENT_REGISTERED` and `CHALLENGE_ISSUED` events. It creates no attempt (FR-001–FR-004, FR-018; depends on T041, T042, T029, T030)
- [X] T044 [US1] Implement the route `POST /v1/agents`, returning 201 `AgentWithChallenge`, in `services/registry/src/api/routes/registerAgent.ts` (contracts/openapi.yaml `registerAgent`; depends on T043)

**Checkpoint**: Registration works end to end and is independently testable.

---

## Phase 4: User Story 2 — Verify and activate an agent (P0)

**Goal**: Owner-triggered verification: DNS proof, then an SSRF-safe card fetch, then validation
(schema, limits, interface policy), then atomic activation. One attempt runs per agent, and attempts
count when the worker claims them (FR-005, FR-006, FR-016, FR-018–FR-020, FR-024).

**Independent Test**: With the Simulated DNS adapter and local fixture servers, a requested attempt
activates the agent. Each failure mode yields its bounded result code. Two agents racing for one
origin end with exactly one ACTIVE (quickstart §4 US-002 rows, §5).

### Tests for User Story 2 ⚠️

- [X] T045 [P] [US2] Write unit tests for address classification against the pinned IANA IPv4/IPv6 special-purpose snapshots and the AEN deny list. Cover the fail-closed rule (for example 192.0.0.9 and 2001:1::1 denied), IPv4-mapped unwrapping, NAT64, 6to4, Teredo, multicast, and metadata addresses. Test file: `services/registry/test/unit/egress/addressPolicy.test.ts` (FR-006, R-05, D-014)
- [X] T046 [P] [US2] Write security tests for the production egress using the test resolver and a local TLS fixture server. Cover: forbidden ranges → `DESTINATION_FORBIDDEN` with no connect; a mixed public/private answer fails closed; DNS rebinding where the second resolution differs (pinned or rejected); peer-address mismatch rejected; 301/302/307/308 → `REDIRECT_NOT_ALLOWED` without contacting the target; `TIMEOUT`; `RESPONSE_TOO_LARGE` over 256 KiB; `CONTENT_TYPE_INVALID`; `TLS_FAILED` for a wrong-host certificate; proxy environment variables ignored. Test file: `services/registry/test/security/productionEgress.test.ts` (FR-006, R-05, D-014)
- [X] T047 [P] [US2] Write security tests for the localhost egress. `localhost` resolving to a non-loopback address → `LOCALHOST_NOT_LOOPBACK`. A non-loopback connected peer is rejected. Redirects are refused. The fetcher cannot be constructed without the local profile. Test file: `services/registry/test/security/localhostEgress.test.ts` (FR-022, R-06, D-014)
- [X] T048 [P] [US2] Write unit tests for the DNS TXT verifier: chunk joining, hash match in constant time, `DNS_RECORD_NOT_FOUND`/`DNS_VALUE_MISMATCH`/`DNS_LOOKUP_FAILED`, a fresh resolver per attempt, and the Simulated adapter labelled `SIMULATED`. Test file: `services/registry/test/unit/dns/txtVerifier.test.ts` (FR-016, FR-022, R-07)
- [X] T049 [P] [US2] Write unit tests for Agent Card validation. Cover: schema-valid v1.0.1 fixtures; the C-002 required fields; limits → `CARD_LIMITS_EXCEEDED`; lowercase tags; the interface policy (`https` on the same host and effective port accepted; other host, other port, `http` in production, `ws`, `wss`, `grpc://`, user info, or fragment → `CARD_INTERFACE_NOT_ALLOWED`); and JSON-RPC, gRPC (`protocolBinding: GRPC` with an `https` URL), and HTTP+JSON bindings accepted. Test file: `services/registry/test/unit/a2a/validateCard.test.ts` (FR-005, FR-024, C-015, R-13, R-18)
- [X] T050 [P] [US2] Write contract tests for `requestVerification` (200 existing, 202 new, 409 codes) and `getVerificationAttempt` in `services/registry/test/contract/verification.test.ts` (contracts/openapi.yaml)
- [X] T051 [P] [US2] Write integration tests for requesting verification. A duplicate request during QUEUED/RUNNING returns the same attempt (200) with no new job, and acceptance leaves `attempts_started` unchanged. ACTIVE → 409 `AGENT_NOT_PENDING`. Expired → `CHALLENGE_EXPIRED`. 5 started → `CHALLENGE_ATTEMPTS_EXHAUSTED`. The 61st new verification request from one owner within an hour → 429 `RATE_LIMITED` with `Retry-After`. Duplicate requests that return an existing attempt still count toward the rate limit but never toward the five-attempt limit. Test file: `services/registry/test/integration/requestVerification.test.ts` (FR-018, FR-020, C-009, C-013)
- [X] T052 [P] [US2] Write integration tests for the worker. Cover: the claim increments `attempts_started` and sets `attempt_number`; lifecycle events carry the correct `attempt_status` (RUNNING, SUCCEEDED, FAILED, ATTEMPT_ABANDONED); the worker never runs more than 4 attempts concurrently, nor more than 1 concurrently for the same hostname, when more are queued (blocking local fixture servers record peak concurrency); a failed pre-claim check is not counted and makes no outbound call; DNS passes but the card fails → PENDING, the challenge stays OPEN, and the next attempt re-queries DNS; an abandoned lease → status and result code `ATTEMPT_ABANDONED` (not FAILED), which counts and is never re-run; success → ACTIVE, challenge CONSUMED, skills indexed, `AGENT_ACTIVATED` event. Test file: `services/registry/test/integration/worker.test.ts` (FR-016, FR-018, FR-020, C-009)
- [X] T053 [P] [US2] Write concurrency tests, run repeatedly. Two agents for one origin activating concurrently → exactly one ACTIVE and the other `ORIGIN_CONFLICT` with its challenge still OPEN. A second agent for an already-ACTIVE origin → `ORIGIN_CONFLICT`. Concurrent duplicate requests → one attempt. Test file: `services/registry/test/integration/concurrency/activation.test.ts` (FR-019, FR-020, C-008)

### Implementation for User Story 2

- [X] T054 [P] [US2] Vendor the IANA IPv4 and IPv6 Special-Purpose Address registries as data files, with checksum and date metadata, under `services/registry/src/egress/data/`. Implement the fail-closed classifier with `ipaddr.js` plus the AEN deny list in `services/registry/src/egress/addressPolicy.ts` (FR-006, R-05, D-014)
- [X] T055 [US2] Implement the production egress in `services/registry/src/egress/productionFetcher.ts`. It uses a dedicated undici `Agent`, validates every address inside `connect.lookup`, pins the connection, checks the peer address after connecting, and verifies TLS SNI and hostname. It follows no redirects, ignores proxy variables, enforces the 3 s / 5 s / 10 s timeouts and the 256 KiB / 16 KiB limits, checks the content type, and fetches only `<origin>/.well-known/agent-card.json`. First confirm undici's `connect.lookup` signature for the pinned version (FR-006, R-05, D-014, IV-3; depends on T054)
- [X] T056 [US2] Implement the loopback-only localhost egress in `services/registry/src/egress/localhostFetcher.ts`. Every resolved address must be 127.0.0.0/8 or ::1, the peer is checked, redirects are refused, and the same limits apply. It can only be constructed after the startup guard has confirmed local mode (FR-022, R-06, D-014; depends on T055)
- [X] T057 [P] [US2] Implement the DNS TXT verifier, with a fresh `dns.Resolver` per attempt and constant-time hash comparison, in `services/registry/src/dns/txtVerifier.ts`. Implement the deterministic Simulated DNS adapter, with a seedable in-process zone and `SIMULATED` truth label and guarded by the profile, in `services/registry/src/dns/simulatedDns.ts` (FR-016, FR-022, R-07)
- [X] T058 [P] [US2] Vendor the A2A v1.0.1 Agent Card JSON Schema from `a2aproject/A2A` at the v1.0.1 tag. Record the commit SHA and SHA-256 in `services/registry/src/a2a/schema/agent-card-v1.0.1.meta.json`, and confirm the `protocolBinding` field and the C-002 required fields. Files: `services/registry/src/a2a/schema/agent-card-v1.0.1.json` and the meta file (FR-005, IV-1, R-13)
- [X] T059 [US2] Implement Agent Card validation in `services/registry/src/a2a/validateCard.ts`: Ajv 2020-12 strict mode, the semantic limits, and lowercase tag normalization producing data-model.md AgentSkill.skill_id and AgentSkill.tags. Also build the technical-only snapshot for data-model.md Agent.card_snapshot, Agent.card_digest, and Agent.a2a_protocol_version (FR-003, FR-005, D-011; depends on T058)
- [X] T060 [US2] Implement the `supportedInterfaces` authority policy in `services/registry/src/a2a/interfacePolicy.ts`. Only `https` is allowed in production, and only `http` on the exact localhost authority in local mode. It checks the strict IDNA host match and the effective port, and rejects user info and fragments. `ws`, `wss`, and `grpc://` are rejected; the binding comes from `protocolBinding`. Interface URLs are never fetched (FR-024, C-011, C-015, D-015; depends on T040, T059)
- [X] T061 [US2] Implement the verification-request service in `services/registry/src/domain/verification/requestAttempt.ts`. Under the agent row lock it checks DEACTIVATED/ACTIVE (409), returns an existing QUEUED/RUNNING attempt (200), checks expiry and attempts_started < 5 (409), then inserts a QUEUED attempt (data-model.md VerificationAttempt.status, VerificationAttempt.checked_origin, VerificationAttempt.challenge_id, VerificationAttempt.truth_label, VerificationAttempt.queued_at) and writes the `VERIFICATION_REQUESTED` event with LifecycleEvent.attempt_status QUEUED. Before these checks it applies the per-owner verification-request rate limit (60 per hour, configurable; 429 `RATE_LIMITED`) using T030. Every request counts toward that limit, including a duplicate that returns an existing attempt; a duplicate never increments DomainChallenge.attempts_started. It does **not** count the attempt toward the five-attempt limit (FR-018, FR-020, C-009, C-013, R-11)
- [X] T062 [US2] Implement the routes `POST /v1/agents/{agentId}/verification-attempts` (202/200) and `GET /v1/agents/{agentId}/verification-attempts/{attemptId}` (owner only; 404 when not owned; still readable by the owner after deactivation, FR-025). Both routes authenticate, then look the agent up scoped to the authenticated owner, and return the same 404 for unknown and non-owned IDs before applying the per-owner rate limit or any lifecycle-state check (plan §5 information-leak rules) in `services/registry/src/api/routes/verification.ts` (contracts/openapi.yaml; depends on T061)
- [X] T063 [US2] Implement the worker claim transaction in `services/registry/src/worker/claim.ts`. It uses `FOR UPDATE SKIP LOCKED` and locks the agent and challenge. If valid, it moves the attempt to RUNNING, increments data-model.md DomainChallenge.attempts_started, sets VerificationAttempt.attempt_number, VerificationAttempt.started_at, and VerificationAttempt.lease_expires_at, and writes `VERIFICATION_STARTED` with LifecycleEvent.attempt_status RUNNING and LifecycleEvent.attempt_number. A FAILED pre-claim outcome writes `VERIFICATION_FAILED` with LifecycleEvent.attempt_status FAILED. Otherwise it sets FAILED (`AGENT_DEACTIVATED` / `CHALLENGE_INVALIDATED` / `CHALLENGE_EXPIRED`) without counting (FR-020, C-009)
- [X] T064 [US2] Implement the activation transaction in `services/registry/src/domain/verification/activate.ts`. It locks the agent and challenge and re-checks that the agent is PENDING (not DEACTIVATED), that the challenge is OPEN, current, and unexpired, and that the origin matches. It then sets ACTIVE (data-model.md Agent.status, Agent.activated_at, Agent.last_verified_at, Agent.ownership_truth_label), marks the challenge CONSUMED (DomainChallenge.state, DomainChallenge.consumed_at), rebuilds the skills, writes `AGENT_ACTIVATED`, and sets the attempt to SUCCEEDED. A unique violation maps to `ORIGIN_CONFLICT` with the challenge left OPEN (FR-015, FR-016, FR-019, C-008, D-012)
- [X] T065 [US2] Implement the attempt executor in `services/registry/src/worker/executeAttempt.ts`. It runs DNS proof, then the fetch (production or localhost fetcher by origin_kind), then validation, then the interface policy, then activation. Each failure records a bounded data-model.md VerificationAttempt.result_code and VerificationAttempt.finished_at plus a `VERIFICATION_FAILED` event with LifecycleEvent.attempt_status FAILED and LifecycleEvent.result_code. Success writes `AGENT_ACTIVATED` with LifecycleEvent.attempt_status SUCCEEDED, LifecycleEvent.from_status PENDING_VERIFICATION, and LifecycleEvent.to_status ACTIVE. There are no automatic retries (FR-018, FR-020; depends on T055–T060, T063, T064)
- [X] T066 [US2] Implement the lease reaper in `services/registry/src/worker/leaseReaper.ts`. It sets expired RUNNING attempts to data-model.md VerificationAttempt.status `ATTEMPT_ABANDONED` with VerificationAttempt.result_code `ATTEMPT_ABANDONED` (not FAILED) and writes a `VERIFICATION_FAILED` event with LifecycleEvent.attempt_status `ATTEMPT_ABANDONED`. The attempt still counts and is never re-run. Add the optional challenge expiry sweeper (DomainChallenge.state INVALIDATED / DomainChallenge.invalidation_reason EXPIRED) in `services/registry/src/worker/expirySweeper.ts` (FR-018, FR-020, C-009)
- [X] T067 [US2] Implement the worker entry point in `services/registry/src/worker/main.ts`: the claim loop, a global concurrency of 4, at most one attempt per hostname, graceful shutdown, and the startup guard (R-11, D-016; depends on T063, T065, T066)

**Checkpoint**: Registration and verification work end to end. An agent can become ACTIVE.

---

## Phase 5: User Story 4 — Read an agent's public profile (P0)

**Goal**: Anyone can read an ACTIVE agent's allowlisted technical profile (FR-007, FR-009).

**Independent Test**: An ACTIVE agent seeded through the activation transaction returns the contract
shape. Unknown and non-ACTIVE IDs return the same 404. No owner, challenge, audit, or commercial
fields appear.

### Tests for User Story 4 ⚠️

- [X] T068 [P] [US4] Write a contract test for `getPublicAgentProfile` in `services/registry/test/contract/publicProfile.test.ts` (contracts/openapi.yaml `AgentPublicProfile`)
- [X] T069 [P] [US4] Write integration tests for US-004 scenarios 1–3. The 404 responses for unknown, PENDING, and DEACTIVATED agents must be identical. No owner, challenge, attempt, or audit data appears, and `ownershipTruthLabel` is present. Rate limiting: from one client IP, a burst of 20 is served, sustained requests beyond 60 per minute → 429 `RATE_LIMITED` with `Retry-After`, and another IP is unaffected. Test file: `services/registry/test/integration/publicProfile.test.ts` (FR-007, FR-009, FR-025)

### Implementation for User Story 4

- [X] T070 [P] [US4] Implement the public-profile allowlist projection from data-model.md Agent.card_snapshot, Agent.canonical_origin, Agent.agent_card_url, Agent.last_verified_at, and Agent.ownership_truth_label in `services/registry/src/api/projections/publicProfile.ts` (FR-009, D-011)
- [X] T071 [US4] Implement the route `GET /v1/agents/{agentId}` (public, rate-limited, uniform 404) in `services/registry/src/api/routes/publicProfile.ts` (FR-007, R-11; depends on T070)

---

## Phase 6: User Story 3 — Discover agents by skill or tag (P0)

**Goal**: Public, rate-limited search of ACTIVE agents by exact skill ID or tag, with tamper-proof
keyset pagination (FR-007, FR-008).

**Independent Test**: Seeded ACTIVE, PENDING, and DEACTIVATED agents return only the ACTIVE matches.
Traversing all pages yields no duplicates even when agents activate or deactivate between pages, and
a cursor with changed filters is rejected.

### Tests for User Story 3 ⚠️

- [X] T072 [P] [US3] Write a contract test for `discoverAgents` (200 page shape, empty page, 400 `INVALID_CURSOR`, 429) in `services/registry/test/contract/discover.test.ts` (contracts/openapi.yaml)
- [X] T073 [P] [US3] Write integration tests for US-003 scenarios 1–4: exact skillId, a lowercased tag, only ACTIVE agents, and an empty result. Also test the per-IP discovery limit: a burst of 20 served, more than 60 per minute → 429 `RATE_LIMITED` with `Retry-After`, other IPs unaffected. Test file: `services/registry/test/integration/discover.test.ts` (FR-007, FR-008, C-004)
- [X] T074 [P] [US3] Write integration tests for US-003 scenario 5: traversing pages while agents are activated and deactivated concurrently gives no duplicates and a stable order; the documented R-09 consistency model holds; and a tampered or filter-mismatched cursor → `INVALID_CURSOR`. Test file: `services/registry/test/integration/concurrency/pagination.test.ts` (FR-008, R-09, D-017)

### Implementation for User Story 3

- [X] T075 [P] [US3] Implement the HMAC-protected, filter-bound opaque cursor codec in `services/registry/src/domain/agents/cursor.ts` (R-09, D-017)
- [X] T076 [US3] Implement the discovery query in `services/registry/src/domain/agents/discovery.ts`. It runs a keyset on data-model.md Agent.agent_id over ACTIVE agents, joins AgentSkill.skill_id and AgentSkill.tags, and caps the page size at 50 (default 20) (FR-008, R-09; depends on T075)
- [X] T077 [US3] Implement the route `GET /v1/agents` (public, rate-limited per IP) using the US4 projection in `services/registry/src/api/routes/discover.ts` (FR-007, FR-008, R-11; depends on T070, T076)

---

## Phase 7: User Story 5 — Manage an owned agent (P0)

**Goal**: An owner lists and reads their agents, changes the origin (the only way to re-verify an
ACTIVE agent), renews an exhausted or expired challenge, and permanently deactivates an agent, leaving
a five-field tombstone and a retained audit trail (FR-010, FR-011, FR-015, FR-017, FR-020, FR-025).

**Independent Test**: Through the owner API: another owner's agent → 404; an origin change keeps the
same ID and starts no attempt; early renewal → `CHALLENGE_STILL_VALID`; deactivation during a running
attempt leaves the agent DEACTIVATED; the tombstone holds only five fields; audit records survive and
are not public.

### Tests for User Story 5 ⚠️

- [X] T078 [P] [US5] Write contract tests for `listOwnedAgents`, `getOwnedAgent`, `changeAgentOrigin`, `renewChallenge`, and `deactivateAgent` (including the tombstone `AgentOwnerView`) in `services/registry/test/contract/ownerOperations.test.ts` (contracts/openapi.yaml)
- [X] T079 [P] [US5] Write integration tests for ownership: listing returns only the caller's agents, and every owner operation on another owner's agent → 404 with no change. For every owner-only agent operation, a non-owner receives a byte-identical 404 (status, body, headers apart from request IDs) for: an unknown agent ID; an existing agent owned by someone else; a deactivated agent owned by someone else; and an agent of someone else whose per-agent limits are exhausted. No 409 or 429 is ever returned to a non-owner. Test file: `services/registry/test/integration/ownership.test.ts` (FR-002, FR-010, US-005.1, US-005.5)
- [X] T080 [P] [US5] Write integration tests for origin change. ACTIVE → PENDING with the same `agentId`, removed from discovery, a new challenge, and no attempt. The new origin goes through FR-021–FR-023. An in-flight attempt for the old origin ends `CHALLENGE_INVALIDATED`. DEACTIVATED → 409. Origin changes beyond the per-agent challenge issuance limit (3/hour, 10/24 h) or the per-owner limit (30/hour) → 429 `RATE_LIMITED`, with no change to the agent. Test file: `services/registry/test/integration/changeOrigin.test.ts` (FR-017, FR-023, C-013, US-002.4, US-005.2)
- [X] T081 [P] [US5] Write integration tests for renewal. Early renewal → 409 `CHALLENGE_STILL_VALID`. After expiry or 5 started attempts, renewal issues a new challenge for the same `agentId` and invalidates the old one. Renewal is rate-limited (429). A running fifth attempt ends `CHALLENGE_INVALIDATED` after renewal. Test file: `services/registry/test/integration/renewChallenge.test.ts` (FR-020, C-013, US-005.7)
- [X] T082 [P] [US5] Write integration tests for deactivation and the tombstone. The tombstone holds only agent_id, owner_issuer, owner_subject, canonical_origin, created_at, and deactivated_at. The snapshot, skills, challenge rows, and replay secrets are deleted. The attempt operational columns are scrubbed. A repeat DELETE gives the same state. The ID is never reused, and the origin can be re-registered under a new ID. Test file: `services/registry/test/integration/deactivate.test.ts` (FR-011, FR-015, C-012, US-005.4, US-005.6)
- [X] T083 [P] [US5] Write a concurrency test for US-005 scenario 8. Deactivate while an attempt is RUNNING (the worker is paused at a test hook); the attempt ends `AGENT_DEACTIVATED` and the agent stays DEACTIVATED and undiscoverable. Repeat with deactivation racing the activation commit. Test file: `services/registry/test/integration/concurrency/deactivation.test.ts` (FR-015, FR-016, D-012) Amended 2026-12-10 (C-018, D-030): deactivation itself ends QUEUED and RUNNING attempts as FAILED/AGENT_DEACTIVATED; tests also cover a worker crash after deactivation, a worker returning from its outbound request after deactivation, repeated concurrent deactivation, attempt counts and audit records, and a deadlock regression (D-029).
- [X] T084 [P] [US5] Write tests for audit trail retention. After deactivation, attempts and lifecycle events remain, with only allowlisted columns populated. No challenge hash, plaintext, replay material, TXT content, body, token, or snapshot exists anywhere for the agent. The owner can still read their own attempt history (`GET …/verification-attempts/{attemptId}`) after permanent deactivation. Public discovery and public profile endpoints never return audit data for active or deactivated agents. The app role cannot UPDATE or DELETE events. Test file: `services/registry/test/security/auditTrail.test.ts` (FR-025, C-014, D-018)

### Implementation for User Story 5

- [X] T085 [P] [US5] Implement the owner-view projection, including tombstone rendering (only the five fields plus status) and challenge metadata without the plaintext, in `services/registry/src/api/projections/ownerView.ts` (FR-009, C-012; data-model.md Agent.*, DomainChallenge.state, DomainChallenge.attempts_started)
- [X] T086 [US5] Implement the routes `GET /v1/owners/me/agents` (keyset) and `GET /v1/owners/me/agents/{agentId}` in `services/registry/src/api/routes/ownerAgents.ts` (FR-010, US-005.1; depends on T085, T075)
- [X] T087 [US5] Implement the origin-change service in `services/registry/src/domain/agents/changeOrigin.ts`. In one transaction it rejects DEACTIVATED agents, normalizes and checks eligibility, sets PENDING, deletes skills, invalidates the challenge (DomainChallenge.invalidation_reason ORIGIN_CHANGED), issues a new challenge, and writes the `ORIGIN_CHANGED` event (LifecycleEvent.from_status, LifecycleEvent.to_status), keeping the same agent_id. It first authenticates and looks the agent up scoped to the authenticated owner (same 404 for unknown and non-owned). Only then does it enforce the per-agent and per-owner challenge issuance limits through T030 (429 `RATE_LIMITED`; FR-020, R-11) and the lifecycle-state checks. Add the route `PATCH /v1/agents/{agentId}` (registered with the other owner routes in `services/registry/src/api/routes/ownerAgents.ts`) (FR-017, FR-023, C-013)
- [X] T088 [US5] Implement the challenge renewal service. It is allowed only when data-model.md DomainChallenge.expires_at has passed or DomainChallenge.attempts_started = 5; otherwise 409 `CHALLENGE_STILL_VALID`. It first authenticates and looks the agent up scoped to the authenticated owner (same 404 for unknown and non-owned). Only then does it apply the per-agent and per-owner issuance limits and the state checks. It sets SUPERSEDED, deletes the old replay secret, and issues a new challenge. Files: `services/registry/src/domain/challenges/renew.ts` and the route `POST /v1/agents/{agentId}/challenges` (registered in `services/registry/src/api/routes/ownerAgents.ts`) (FR-020, C-013, R-11)
- [X] T089 [US5] Implement permanent deactivation in `services/registry/src/domain/agents/deactivate.ts`, with the route `DELETE /v1/agents/{agentId}` registered in `services/registry/src/api/routes/ownerAgents.ts`. (1) Ownership first: an owner-scoped lookup gives the same 404 for unknown and non-owned agents in any state. (2) Then one transaction holding the agent row lock (`FOR NO KEY UPDATE`, D-029): (a) set DEACTIVATED and Agent.deactivated_at and null every Agent column except the five tombstone fields and status; (b) end every QUEUED or RUNNING attempt as FAILED with result code AGENT_DEACTIVATED and one VERIFICATION_FAILED event each, a queued attempt staying uncounted and a running one keeping VerificationAttempt.attempt_number (C-018, D-030); (c) scrub VerificationAttempt.challenge_id, VerificationAttempt.checked_origin and VerificationAttempt.lease_expires_at on all of the agent's attempts; (d) delete the skills, every challenge row and the replay secrets; (e) write the `AGENT_DEACTIVATED` event (actor OWNER). (3) Repeat calls return the same tombstone and write nothing. (4) No dedicated rate limit: the contract lists no 429 for DELETE (C-018). (FR-011, FR-015, FR-025, C-012, C-014, C-018, D-010, D-018, D-029, D-030)

- [X] T099 [US5] Add owner-operation observability (added 2026-12-10 from analysis finding I1; not covered by any Polish task, so it is a dedicated task numbered after T098 to keep the Polish IDs stable). Record `owner_operations_total{operation, outcome}` for origin change, renewal and deactivation, `agent_deactivations_total{from_status}`, and one `AGENT_DEACTIVATED` attempt result per attempt ended by deactivation, after the transaction outcome is known and exactly once per request. Labels are bounded (no agent IDs, owners, origins, IPs, challenge values or tokens). Write one structured log line per owner operation. Lifecycle events remain the authoritative audit history. Files: `services/registry/src/observability/{metrics,ownerOperations}.ts`, `services/registry/src/api/routes/ownerAgents.ts`; tests in `services/registry/test/integration/ownerObservability.test.ts` covering repeated and concurrent deactivation, a returning worker, a rolled-back deactivation, and origin-change and renewal outcomes (FR-012, FR-025, Constitution IX, D-030)

**Checkpoint**: All five stories are independently functional.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Observability evidence, documentation, local developer experience, and convergence
evidence.

- [X] T090 [P] Write security tests for log redaction and generic errors. Captured logs from the full flow contain no challenge values, authorization headers, tokens, TXT contents, raw bodies, or resolved addresses. Forced unexpected failures (a thrown error, a database constraint violation not mapped to a contract code, a database outage) return a generic 500 `INTERNAL_ERROR` whose body contains no stack trace, SQL, constraint name, internal message, or upstream detail; the redacted server log records the diagnostic. Every 401 case returns an identical `UNAUTHENTICATED` body. Test file: `services/registry/test/security/logRedaction.test.ts` (FR-012, R-14)
- [X] T091 [P] Write a security test that the startup guard refuses to start under the `production` and `staging` profiles with local mode, the mock principal, or Simulated DNS enabled, and that a missing profile behaves as production. Test file: `services/registry/test/security/startupGuard.test.ts` (FR-022, R-12)
- [X] T092 [P] Write an end-to-end local walkthrough test that mirrors quickstart §3, using a local A2A fixture agent on `http://localhost:<port>`, Simulated DNS, and assertions on `SIMULATED` labels throughout. Test file: `services/registry/test/integration/localWalkthrough.test.ts` (FR-022, Constitution IX)
- [X] T093 [P] Add local A2A fixture tooling: a fixture agent server serving valid and invalid v1.0.1 cards, including JSON-RPC, gRPC, and HTTP+JSON interfaces, and a CLI that seeds the worker's in-memory Simulated DNS zone over an owner-only Unix domain socket (directory 0700, socket 0600, created only in enabled local or test profiles, no TCP or HTTP endpoint; D-027). Files: `services/registry/tools/fixtureAgent.ts` and `services/registry/tools/seedSimulatedDns.ts` (FR-022, quickstart §3)
- [X] T094 [P] Write the developer guide in `services/registry/README.md`. Cover local setup with the compose file, the profiles and the startup guard, Simulated labelling, the no-external-network test policy, the refresh procedure for the IANA snapshots and A2A schema pins, and owner guidance on DNS TXT TTL (R-07, R-12, R-17, R-20)
- [X] T095 Update `specs/001-agent-registration-discovery/quickstart.md` with the real npm script names and commands from T008, keeping the validation map unchanged (Constitution XIII)
- [X] T096 Re-run the OpenAPI lint and confirm every route's responses pass `test/support/openapiValidator.ts` across all integration suites. Fix any drift in `services/registry/src/api/routes/` or raise a contract change for review in `specs/001-agent-registration-discovery/contracts/openapi.yaml` (Constitution XIII, FR-013)
- [X] T097 If the pinned versions from T002 differ from the D-009 lines (for example a major version change), record the change in `docs/decisions/ARCHITECTURE_DECISIONS.md` for owner approval before proceeding (Constitution XII) Checked 2026-12-10: every pin in `services/registry/package.json` is within the D-009 lines (Node 26, Fastify 5, PostgreSQL 18, undici, tr46 6.x, ipaddr.js, Ajv, jose, Pino, Vitest, Testcontainers; pg and node-pg-migrate as approved), installed versions match exactly, so nothing needed recording.
- [X] T100 [P] Add a safe idle-client error listener to the production PostgreSQL pools (added 2026-12-10 from analysis finding R1). `attachPoolErrorLogger` in `services/registry/src/persistence/db.ts` registers exactly one synchronous, non-throwing `error` listener per pool. It logs only `serviceRole` (`api`/`worker`), `component`, a fixed event name and a safe error code (SQLSTATE or Node system code, otherwise `UNKNOWN`), never the raw error, connection string, host, client, query, credentials, token or principal. It leaves pg-pool's own client removal and query-error rejection unchanged. Wired immediately after pool creation through `createApiPool` (`src/main.ts`) and `createWorkerPool` (`src/worker/main.ts`). Tests: `services/registry/test/unit/persistence/poolErrorLogger.test.ts` (single listener, allowlisted fields, hostile error, failing logger) and `services/registry/test/integration/poolErrors.test.ts` (a real terminated idle connection is logged once with `57P01`, the pool recovers, query errors still reject) (FR-012, Constitution IX, D-031)
- [X] T101 Limit concurrent PostgreSQL Testcontainers (added 2026-12-10 from analysis finding R2). Keep one container per test file. In `services/registry/vitest.config.ts`, run the container-backed `integration` and `contract` projects in their own `sequence.groupOrder` group with `maxWorkers: 2`; `unit` keeps default parallelism in its own group. (Updated in T090: `security` joined the container group when it gained a second container-backed file.) No timeout increases or skips. `services/registry/test/support/postgres.ts` gets an opt-in lifetime trace (`AEN_TESTCONTAINER_TRACE`) used to verify that at most 2 containers run at once; the existing teardown fix (only the expected `57P01` shutdown error is absorbed) is kept (R-15, D-031)
- [X] T102 Add local/demo start commands (added 2026-12-10 from owner decision P2, D-033). It extends the developer-guide scope of T094 without changing that task: T094 documented that no start command existed, and T102 provides one. Add `tsx` as an exact-pinned devDependency through the existing npm lockfile (no production dependency) and the npm scripts `start:api` (`tsx src/main.ts`) and `start:worker` (`tsx src/worker/main.ts`), runnable from two terminals. Production startup and build behaviour stay unchanged. Verify by running both as separate processes in the `local` profile (mock principal, Simulated DNS, seeding socket) through quickstart §3. Document the commands, the required environment variables and the two-terminal flow in `services/registry/README.md` and `specs/001-agent-registration-discovery/quickstart.md`, clearly separated from production use. The `AEN_DNS_SIMULATED_SOCKET_DIR` key is approved under D-027 (local/test only) (FR-022, D-027, D-033)
- [X] T098 Run the full suite (unit, integration, contract, security), with the external-network guard active and no network access. Runs only after T090–T097, T100, T101 and T102 are complete; two consecutive full runs must both pass with no failed, skipped or unhandled-error results. Record the evidence per acceptance scenario in `specs/001-agent-registration-discovery/checklists/evidence.md` for `/speckit-converge` (Constitution X, quickstart §7)

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: has no dependencies.
- **Foundational (Phase 2)**: depends on Setup and blocks every story. T011–T017 run in sequence (migration ordering); T018 depends on them.
- **US1 (Phase 3)**: depends on Foundational.
- **US2 (Phase 4)**: depends on US1. It needs registered agents and challenges, and T060 reuses the T040 normalizer.
- **US4 (Phase 5)**: depends on Foundational. Its tests seed ACTIVE agents through the T064 activation transaction, so in practice it follows US2.
- **US3 (Phase 6)**: depends on US4 (T070 projection) and on US2 (skill index rebuilt in T064).
- **US5 (Phase 7)**: depends on US1 (issuance, normalization), US2 (attempts, activation, claim), and T075 (cursor).
- **Polish (Phase 8)**: depends on all the stories. T100 and T101 have no dependency on T090–T097. T098 (final full-suite validation) runs last and depends on T090–T097, T100, T101 and T102.

### Story completion order

```text
Setup → Foundational → US1 → US2 → US4 → US3
                              └──────→ US5
```

### Within each story

Tests first (they must fail), then data and validators, then services, then routes, then
integration. The activation transaction (T064) is the single point where ACTIVE is set, and
deactivation (T089) must be checked against it in T083.

### Parallel Opportunities

- **Setup**: T003–T008 can run in parallel once T001 is done.
- **Foundational**: T019–T024, T026, T027, T032, and T033 can run in parallel once the migrations are done.
- **US1**: tests T034–T038 can run in parallel; T039, T040, and T042 can run in parallel.
- **US2**: tests T045–T053 can run in parallel; T054, T057, and T058 can run in parallel.
- **US4**: T068–T070 can run in parallel.
- **US3**: T072–T075 can run in parallel.
- **US5**: tests T078–T084 can run in parallel; T085 can run in parallel with T087–T089 preparation.

## Parallel Example: User Story 2

```text
# All US2 tests together (after Foundational and US1):
T045 addressPolicy.test.ts   T046 productionEgress.test.ts   T047 localhostEgress.test.ts
T048 txtVerifier.test.ts     T049 validateCard.test.ts       T050 verification contract
T051 requestVerification     T052 worker.test.ts             T053 concurrency/activation

# Independent building blocks together:
T054 addressPolicy + IANA address snapshots
T057 txtVerifier + simulatedDns
T058 A2A v1.0.1 schema vendoring
```

## Implementation Strategy

### MVP first

1. Phase 1 Setup, then Phase 2 Foundational.
2. Phase 3 (US1). Registration can be validated alone with no outbound I/O.
3. Phase 4 (US2). This is the first end-to-end demo: local Simulated DNS plus a local fixture agent
   on localhost leads to ACTIVE.
4. **Stop and validate** against quickstart §4 for the US-001/US-002 rows and §5 security.

### Incremental delivery

- Add US4 then US3 to make ACTIVE agents publicly visible and discoverable.
- Add US5 for owner management, deactivation, tombstones, and the audit trail.
- Run Phase 8 for evidence and convergence.

### Out of scope for these tasks

- Mainnet, testnet, wallets, payments, paid cloud resources, production identity providers or
  credentials, real DNS or HTTP calls in tests, WS/WSS interfaces, same-origin manual refresh,
  periodic re-verification, and AEN Commerce Profile storage.
