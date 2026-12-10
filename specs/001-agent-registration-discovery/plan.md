# Implementation Plan: Agent Registration & Discovery

**Branch**: `feature/001-agent-registration-discovery` | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

**Input**: Clarified feature specification `specs/001-agent-registration-discovery/spec.md`
(owner decisions recorded 2026-12-09).

**Status**: Technical plan, reconciled 2026-12-09 with the owner's planning decisions (C-008 to C-015)
and the approved technology baseline (D-009). Product behaviour comes only from `spec.md`. Decision
records D-009 to D-018 are in `docs/decisions/ARCHITECTURE_DECISIONS.md`.

## Summary

Build the AEN Agent Registry as one deployable service: an HTTP API plus a background verification
worker, sharing domain modules and one PostgreSQL database.

**Owner flow:**
- Owners register an eligible origin (FR-021, FR-023) and receive a DNS TXT challenge. Nothing is fetched at registration.
- Owners explicitly request verification. Each request queues at most one attempt. The attempt
  counts toward the five-attempt limit only once the worker claims it. It proves DNS ownership, then
  fetches and validates the A2A v1.0.1 Agent Card, including the `supportedInterfaces` authority
  policy (FR-024), through an SSRF-safe, DNS-pinned egress module.
- If every check passes, a single atomic transaction activates the agent. Database constraints
  enforce one ACTIVE agent per canonical origin, one queued/running attempt per agent, five attempts
  per challenge, single-use-on-activation, and deactivation winning over late activations.

**Discovery:** public and read-only. It serves only ACTIVE agents, filtered by exact skill ID or tag,
with keyset pagination.

**Local development:** an explicitly enabled, never-in-production `http://localhost[:port]` path with
a Simulated DNS adapter, labelled `SIMULATED` everywhere.

## Technical Context

**Language/Version**: TypeScript on Node.js 26 LTS *(approved, D-009)*

**Primary Dependencies** *(approved, D-009; exact versions pinned in dependency files at
implementation after a Node.js 26 compatibility check; observed versions in research.md)*:
- Fastify v5 (HTTP);
- the npm `undici` package, imported directly and never global fetch (egress);
- `tr46` 6.x (strict UTS #46);
- `ipaddr.js` plus the IANA special-purpose address registries;
- Ajv with the vendored A2A v1.0.1 Agent Card schema;
- `jose` (OIDC/JWT) and Pino (redacted logs);
- `pg` (PostgreSQL client) and `node-pg-migrate` (SQL migrations): **approved by the owner 2026-12-09**
  (D-009). Versions are pinned in T002 after a Node.js 26 compatibility check and a local smoke test.
- `tsx` (devDependency only) runs the API and worker for local development and demos through
  `npm run start:api` and `npm run start:worker` (D-033, T102).

**Storage**: PostgreSQL 18.x, the only stateful dependency *(approved)*. It also backs the attempt queue and the
rate-limit counters (R-02).

**Testing**: Vitest (unit); Testcontainers with a PostgreSQL 18 image (integration and concurrency; one container per test file, at most 2 container-backed files at once, T101); contract tests
against `contracts/openapi.yaml`; local TLS/HTTP fixture servers and a controllable test resolver
(security). No external network in automated tests (R-15).

**Target Platform**: Linux container or any Node.js 26 host. No cloud-specific services
(Constitution V).

**Project Type**: Web service (API plus worker).

**Performance Goals** *(informational, non-binding planning estimate only; the spec defers numeric
targets, so there is no mandatory performance acceptance test)*: demo scale of ≤ 1,000 agents;
discovery p95 < 300 ms at 20 req/s on one instance.

**Constraints**: 10 s maximum per outbound fetch; 256 KiB maximum Agent Card body; page size ≤ 50;
no automatic retries or polling (FR-018).

**Scale/Scope**: single region, single database, 1–2 API instances, 1 worker (concurrency 4).

No `NEEDS CLARIFICATION` items remain. All planning questions and open issues are decided (§9.1, §9.2). Non-blocking items are listed in §9.3.

## Constitution Check

*GATE: checked before Phase 0 and re-checked after Phase 1 design. Constitution v1.1.0.*

| Principle | Status | Evidence |
|---|---|---|
| I. Demonstration-first | ✅ | One service, one database. No Kubernetes, broker, or mesh. |
| II. Specification before implementation | ✅ | Spec clarified. Planning questions answered by the owner and written into the spec (FR-019, FR-020, FR-015, FR-023, FR-024). |
| III. Human ownership and explicit authority | ✅ | Owner is `(iss, sub)` from validated JWT. Body owner fields rejected. Non-owners get 404. |
| IV. Portable agent identity | ✅ | UUIDv7 canonical ID, stable across origin changes, tombstoned and never reused. Origin is a mapping. |
| V. Cloud-agnostic participation | ✅ | Agents run anywhere with HTTPS and DNS. Registry needs only Node.js and PostgreSQL. |
| VI. Protocol composition | ✅ | Uses only A2A Agent Card discovery. MCP, AP2, x402 and payments are untouched. Commerce Profile is separate. |
| VII. Deterministic security enforcement | ✅ | SSRF policy, ownership, limits and lifecycle enforced in code and database constraints. No LLM in the loop. |
| VIII. Financial safety (non-negotiable) | ✅ | No wallets, keys, funds or chains. Tests use mocks, local PostgreSQL and local fixtures. |
| IX. Observable and honest | ✅ | Lifecycle events in the same transaction. `truthLabel` LIVE/SIMULATED on every proof-related record and view. |
| X. Testable requirements | ✅ | quickstart.md maps every acceptance scenario to a suite. |
| XI. Minimal justified architecture | ✅ | API and worker split justified by asynchronous verification. Same codebase and database. |
| XII. Decision traceability | ✅ | Approved decisions recorded as D-009 to D-018 in `docs/decisions/ARCHITECTURE_DECISIONS.md`, with D-002 and D-003 cross-referenced. |
| XIII. Docs and implementation aligned | ✅ | Contract, data model and plan reconciled with the spec. `tasks.md` is stale and must be regenerated by `/speckit-tasks`. |

**Result:** passes with no actions outstanding.

## Project Structure

### Documentation (this feature)

```text
specs/001-agent-registration-discovery/
├── spec.md              # Clarified requirements (source of behaviour)
├── clarifications.md    # Decision record C-001…C-015
├── plan.md              # This file
├── research.md          # Phase 0: decisions, rationale, alternatives
├── data-model.md        # Phase 1: entities, constraints, state machines
├── quickstart.md        # Phase 1: validation guide
├── contracts/
│   └── openapi.yaml     # Phase 1: API contract v0.3.x
├── checklists/
│   ├── requirements.md
│   └── evidence.md      # Acceptance evidence for /speckit-converge (created by T098)
└── tasks.md             # Phase 2 output of /speckit-tasks
```

### Source Code (repository root), proposed

```text
services/registry/
├── src/
│   ├── api/                 # Fastify routes, problem+json errors, idempotency, rate-limit hooks
│   ├── auth/                # OIDC/JWT principal adapter; mock principal (guarded)
│   ├── domain/
│   │   ├── origin/          # FR-021/FR-022 normalizer + FR-023 eligibility (pinned IANA snapshot)
│   │   ├── agents/          # register, change origin, deactivate, discovery queries
│   │   ├── challenges/      # issue, renew, invalidate; hashing
│   │   └── verification/    # attempt acceptance, activation transaction
│   ├── worker/              # claim loop, lease reaper, pre-flight checks
│   ├── egress/              # SSRF-safe production policy (IANA address registries); loopback-only local policy
│   ├── dns/                 # real TXT resolver; Simulated adapter (guarded)
│   ├── a2a/                 # vendored v1.0.1 schema + semantic checks + FR-024 interface policy
│   ├── persistence/         # pg access, transactions
│   ├── config/              # profiles + startup guard
│   └── observability/       # pino redaction, lifecycle events, counters
├── db/migrations/
├── tools/                   # local-only fixture A2A agent and Simulated DNS seeding CLI (T093)
└── test/
    ├── unit/
    ├── integration/
    ├── contract/
    └── security/
```

**Structure decision:** one service directory under `services/`, leaving room for later SDK,
agent, and dashboard packages without forcing a monorepo tool now.

## 1. Architecture

```text
 Owner (JWT) ──► Registry API ──► PostgreSQL ◄── Verification Worker ──► DNS resolver (TXT)
 Public      ──►   (Fastify)       (agents,          (claims attempts)  └─► Egress module ──► Agent origin
                                    challenges,                              (pinned, policy-checked)
                                    attempts, events,
                                    idempotency, rate limits)
```

- **API** (stateless, horizontally scalable): validation, authentication, idempotency, rate limits,
  and transactional commands. It never makes outbound requests.
- **Worker**: the only component that touches DNS or agent endpoints. It claims QUEUED attempts with
  `FOR UPDATE SKIP LOCKED` and runs them in order: pre-flight, DNS proof, card fetch, validation,
  activation transaction.
- **Lease reaper**: sets RUNNING attempts with expired leases to status `ATTEMPT_ABANDONED`, with result
  code `ATTEMPT_ABANDONED`. It never re-runs them. They still count, because they were claimed (C-009).
- **Expiry sweeper** *(optional)*: marks expired OPEN challenges `INVALIDATED / EXPIRED`. Correctness
  does not depend on it, because every check compares `expires_at` directly.

## 2. Key flows

### 2.1 Register (US-001; FR-001–FR-004, FR-018, FR-021–FR-023)

All steps run in one transaction:
1. Authenticate.
2. Check the idempotency key.
3. Check rate limits (registration, issuance).
4. Normalize the origin, then apply hostname eligibility (reserved names → 422 `HOSTNAME_RESERVED`).
5. Insert the agent (PENDING_VERIFICATION).
6. Insert an OPEN challenge.
7. Store the encrypted replay secret.
8. Write the events `AGENT_REGISTERED` and `CHALLENGE_ISSUED`.

The response is 201 with the challenge value. **No attempt is created.**

### 2.2 Request verification (FR-018, FR-020; C-009, C-013)

All steps run in one transaction, holding a lock on the agent row:
1. If the agent is DEACTIVATED → 409 `AGENT_DEACTIVATED`. If it is ACTIVE → 409 `AGENT_NOT_PENDING`.
   An ACTIVE agent is re-verified only by changing its origin (§2.4).
2. If a QUEUED or RUNNING attempt exists → return it with 200. The five-attempt counter does not change;
   the request still counts toward the per-owner limit of 60 verification requests per hour (§7).
3. If the current challenge is not OPEN, or it has expired → 409 `CHALLENGE_EXPIRED`.
4. If `attempts_started = 5` → 409 `CHALLENGE_ATTEMPTS_EXHAUSTED`.
5. Otherwise insert the attempt (QUEUED), write `VERIFICATION_REQUESTED`, and return 202. **Nothing is
   counted yet.**

### 2.3 Attempt execution (FR-016, FR-018–FR-020, FR-024; US-002)

1. **Claim transaction** (`FOR UPDATE SKIP LOCKED`, locking the agent and challenge):
   - If the agent is still PENDING and the challenge is OPEN, current, unexpired, has
     `attempts_started < 5`, and the origin is unchanged: set the attempt RUNNING, increment
     `attempts_started`, and set a lease. **The attempt now counts.**
   - Otherwise set it FAILED (`AGENT_DEACTIVATED`, `CHALLENGE_INVALIDATED`, or `CHALLENGE_EXPIRED`).
     It is not counted and no outbound request is made.
2. **DNS proof**: a fresh resolver, a TXT query for `_aen-verification.<host>`, and a constant-time
   hash comparison (R-07). In local mode this step uses the Simulated adapter.
3. **Card fetch**: the production or local egress policy (§4).
4. **Validation**: A2A v1.0.1 schema, AEN semantic limits (R-13), and the `supportedInterfaces`
   authority policy (FR-024, R-18). Interface URLs must be `https` (or local `http`) on the verified
   host and port. `ws`, `wss` and `grpc://` are rejected; JSON-RPC, gRPC and HTTP+JSON bindings are
   accepted over those URLs. A violation is `CARD_INTERFACE_NOT_ALLOWED`. Interface URLs are never
   fetched.
5. **Activation transaction**: lock the agent and challenge rows; re-check status, the challenge, the
   origin, and expiry; set ACTIVE (the partial unique index decides origin conflicts); mark the
   challenge CONSUMED; rebuild skills; write `AGENT_ACTIVATED`; mark the attempt SUCCEEDED.
   - A unique violation → attempt `ORIGIN_CONFLICT` (C-008), and the challenge stays OPEN.
   - A failed status check → `AGENT_DEACTIVATED` or `CHALLENGE_INVALIDATED`.
6. Every failure leaves the challenge OPEN unless it was invalidated for another reason, and records
   a bounded result code plus a `VERIFICATION_FAILED` event.

### 2.4 Change origin (FR-017, FR-023; US-002.4, US-005.2; C-013)

This is the **only** way to re-verify an ACTIVE agent in Feature 001. In one transaction:
1. Reject DEACTIVATED agents (409).
2. Normalize the new origin and check its eligibility.
3. Set the agent to PENDING_VERIFICATION, clear its discovery eligibility, and delete its skill rows.
4. Invalidate the OPEN challenge (`ORIGIN_CHANGED`) and issue a new one.
5. Write events.

The same agent ID is kept, and no attempt is started. An in-flight attempt fails at activation
because its checked origin and challenge no longer match.

### 2.5 Renew challenge (FR-020; US-005.7; C-013)

Allowed only for PENDING_VERIFICATION agents whose current challenge has **expired or reached 5
started attempts**. Otherwise → 409 `CHALLENGE_STILL_VALID`. Renewal is subject to the per-agent and
per-owner issuance limits.

In one transaction, invalidate the previous challenge (`SUPERSEDED`), delete its replay secret, and
insert a new challenge with `attempts_started = 0`. The agent ID is unchanged. A RUNNING fifth
attempt bound to the old challenge then fails at activation with `CHALLENGE_INVALIDATED`.

### 2.6 Deactivate (FR-011, FR-015; US-005.4, US-005.6, US-005.8; C-012)

In one transaction, holding a lock on the agent row:
1. Set DEACTIVATED and `deactivated_at`.
2. Reduce the row to the tombstone fields: agent ID, owner issuer and subject, last origin,
   `created_at`, and `deactivated_at`.
3. Delete the card snapshot, skill rows, all challenge rows, and the replay secrets.
4. End every QUEUED or RUNNING attempt as FAILED with `AGENT_DEACTIVATED` (one
   `VERIFICATION_FAILED` event each; queued attempts stay uncounted, running ones keep their
   number) (C-018, D-030).
5. Scrub the operational columns of the agent's attempt rows (`challenge_id`, `checked_origin`,
   `lease_expires_at`). Attempts and lifecycle events are **kept** as append-only audit records
   (FR-025, C-014).
6. Write the `AGENT_DEACTIVATED` event.

Lock order is agent → attempt → challenge, and agent rows are locked `FOR NO KEY UPDATE` (D-029).
A repeat call returns the same state. A worker that returns later finds its attempt terminal and
writes nothing; a later activation transaction also fails its status check. No attempt is left
RUNNING, so a crashed worker cannot strand one. DELETE has no dedicated rate limit (C-018). The
origin is free for other agents because only ACTIVE rows hold it.

## 3. Origin normalization (FR-021, FR-022; research R-04)

1. Raw check: ≤ 2,048 characters, no whitespace, control characters or backslash, and a match for
   `^(https|http)://[^/?#@\\\s]+/?$`. Otherwise `ORIGIN_INVALID` with reason `PATH_NOT_ALLOWED`,
   `QUERY_OR_FRAGMENT`, `USERINFO` or `MALFORMED`, whichever applies.
2. Parse with the WHATWG `URL` parser.
3. Reject IP literals (`IP_LITERAL`): bracketed IPv6, or any parsed host recognized by `net.isIP`.
   This catches `0x7f.1`, `2130706433` and similar forms.
4. Remove a trailing dot.
5. Strict IDNA with `tr46.toASCII`: nontransitional processing, STD3 rules, hyphen, bidi and joiner
   checks, DNS length checks, invalid Punycode not ignored. The result must equal the parsed
   hostname; otherwise `IDNA_INVALID`.
6. Apply the scheme and port rules:
   - **Production**: `https` with empty `URL.port` (443 is dropped by the parser). Anything else is
     `SCHEME_NOT_ALLOWED` or `PORT_NOT_ALLOWED`.
   - **Local**, only if enabled: `http`, host exactly `localhost`, any port (the parser drops `:80`).
   - `http://localhost` with local mode off → `LOCALHOST_NOT_ENABLED`.
7. Serialize as `<scheme>://<host>[:port]`.
8. **Eligibility (FR-023, R-17):** reject with `HOSTNAME_RESERVED` any of the following:
   - single-label names;
   - `localhost` and `*.localhost`. Exact `localhost` is allowed only in local mode, and
     `*.localhost` is always rejected;
   - names equal to or under an entry of the pinned IANA Special-Use Domain Names snapshot
     (42 entries, registry dated 2026-05-22);
   - `internal` and names under `.internal` (ICANN).

   This runs before any challenge is created.

## 4. Egress security (FR-006, FR-022; research R-05, R-06)

| Control | Production policy | Local-development policy |
|---|---|---|
| URL fetched | Only `<origin>/.well-known/agent-card.json` | Same |
| Scheme | HTTPS only | HTTP to `localhost` only |
| Resolution | `lookup(all)`; **every** address must be globally reachable per the IANA special-purpose registries plus the AEN deny list (R-05), else `DESTINATION_FORBIDDEN` | `lookup(all)`; **every** address must be in 127.0.0.0/8 or ::1, else `LOCALHOST_NOT_LOOPBACK` |
| Rebinding | Validation inside undici `connect.lookup`; connection pinned to the validated address | Same |
| Peer check | `socket.remoteAddress` must equal the pinned address and still classify as allowed | Must be loopback |
| Redirects | Never followed; any 3xx → `REDIRECT_NOT_ALLOWED` | Same, so a redirect cannot leave loopback |
| TLS | SNI and hostname verification; TLS ≥ 1.2 | n/a (HTTP) |
| Limits | 3 s connect, 5 s headers, 10 s total, 256 KiB body, 16 KiB headers | Same |
| Content type | `application/json` or `+json` | Same |
| Proxies, credentials | Dedicated dispatcher; proxy environment variables ignored; no cookies or credentials | Same |
| Availability | Always | Only when the startup guard confirms a non-production profile with local mode enabled |

**Recommended defence in depth:** network-level egress deny rules on the worker host. This is a
deployment recommendation, not a requirement for the demo.

## 5. API surface (contract v0.3.6)

| Method | Path | Access | Result |
|---|---|---|---|
| POST | `/v1/agents` | Owner, `Idempotency-Key` required | 201 agent + challenge; no attempt |
| GET | `/v1/agents` | Public | Search ACTIVE agents (skillId, tag, keyset cursor) |
| GET | `/v1/agents/{agentId}` | Public | ACTIVE public profile, or 404 |
| PATCH | `/v1/agents/{agentId}` | Owner, `Idempotency-Key` required | Change origin → PENDING + new challenge, same ID |
| DELETE | `/v1/agents/{agentId}` | Owner | Permanent deactivation (repeat returns same state) |
| POST | `/v1/agents/{agentId}/challenges` | Owner, `Idempotency-Key` required | Renew challenge (only after expiry or 5 started attempts) |
| POST | `/v1/agents/{agentId}/verification-attempts` | Owner | 202 new attempt, or 200 existing attempt |
| GET | `/v1/agents/{agentId}/verification-attempts/{attemptId}` | Owner | Attempt status and result code |
| GET | `/v1/owners/me/agents` | Owner | List the caller's agents |
| GET | `/v1/owners/me/agents/{agentId}` | Owner | Owner view (challenge metadata, never the raw value) |

**Error model** (RFC 9457 with `code`; R-10):

| HTTP | Codes |
|---|---|
| 400 | `VALIDATION_FAILED`, `UNKNOWN_FIELD`, `INVALID_CURSOR` |
| 401 | `UNAUTHENTICATED` |
| 404 | `NOT_FOUND` (unknown, not owned, or non-ACTIVE on public reads) |
| 409 | `AGENT_DEACTIVATED`, `AGENT_NOT_PENDING`, `CHALLENGE_EXPIRED`, `CHALLENGE_ATTEMPTS_EXHAUSTED`, `CHALLENGE_STILL_VALID`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_REPLAY_UNAVAILABLE` |
| 422 | `ORIGIN_INVALID` with a `reason`, including `HOSTNAME_RESERVED` |
| 429 | `RATE_LIMITED` with `Retry-After` |
| 500 | `INTERNAL_ERROR`: a generic body with no stack traces, SQL, constraint names, internal messages, or upstream details. Diagnostics go only to redacted server logs. |

**Information-leak rules (checklist review 2026-12-09):**
- **401:** every authentication failure returns one identical `UNAUTHENTICATED` body, with no JWT
  validation detail.
- **Owner-only agent operations** (PATCH and DELETE agent, renew challenge, request or read
  verification attempts, owner reads) follow a fixed order:
  1. Authenticate.
  2. Look the agent up scoped to `(agent_id, owner_issuer, owner_subject)`.
  3. Return the same 404 for unknown and non-owned IDs, whatever the agent's state.
  4. Only then apply per-agent rate limits and lifecycle-state checks (409 codes).

  Per-owner limits that need no agent lookup (for example registration) may run after
  authentication.
- **Unexpected errors:** a generic 500 `INTERNAL_ERROR`.

Asynchronous attempt outcomes, including `ORIGIN_CONFLICT` (C-008) and `CARD_INTERFACE_NOT_ALLOWED`, are attempt result codes (data-model §3).

## 6. Discovery and pagination (FR-007, FR-008; US-003; research R-09)

- Keyset pagination on `agent_id` ascending over ACTIVE agents.
- Filters: exact `skill_id`, and exact lowercased tag. Combined filters are an agent-level AND; the tag may be on
  any of the agent's skills (C-017). Empty filter values and unknown query parameters → 400.
- The cursor is HMAC-protected and bound to the filters.
- Page size defaults to 20, maximum 50.
- Each page is read independently. A traversal never returns duplicates and keeps a stable order.
  Changes made between pages are reflected as described in R-09.
- The public profile is an allowlist (contract `AgentPublicProfile`). It includes
  `ownershipTruthLabel` so that Simulated activations are visible.

## 7. Abuse protection and rate limits (research R-11)

The thresholds are demo defaults and are configurable:
- Registrations: 20 per owner per hour.
- Challenge issuance: 3 per agent per hour and 10 per agent per 24 h; 30 per owner per hour.
  Together these cap one agent at 50 attempts per 24 h. Every authorized challenge-intent request
  (registration, origin change, renewal) counts, including rejected and replayed ones (C-018).
  Authentication and the owner-scoped lookup run first, so unauthenticated and non-owner requests
  never reach a per-agent limit.
- Verification requests: 60 per owner per hour. Every request counts, including duplicates that return
  an existing attempt.
- Discovery and profile reads: per IP, two independent fixed windows: 60 per 60 s and 20 per 10 s (D-022). Both
  endpoints share this one per-IP budget (C-017).
- Worker concurrency: 4 globally, 1 per hostname.
- Limits are backed by PostgreSQL buckets.

## 8. Observability and honesty (FR-012; research R-12, R-14)

- Lifecycle events are written in the same transaction as each state change, with a `truthLabel`.
  They are append-only audit records with an allowlisted set of columns, kept after deactivation
  and never exposed publicly (FR-025, D-018).
- pino logs redact authorization headers, challenge values, raw bodies, and resolved private
  addresses.
- Counters cover result codes, activations, conflicts, and rate-limit hits. Owner operations add
  `owner_operations_total{operation, outcome}` (outcome: `success`, `replayed`,
  `already_deactivated` or a stable problem code), `agent_deactivations_total{from_status}`, and an
  `AGENT_DEACTIVATED` attempt result per attempt ended by deactivation. They are recorded after the
  transaction outcome is known, exactly once per request, with bounded labels only (T099). Each
  owner operation also writes one structured log line (operation, outcome, agentId, no principal).
  The lifecycle events stay the authoritative audit history.
- The API and worker database pools each register one idle-client `error` listener right after
  creation. It logs only the service role, component, a fixed event name and a safe error code, never
  the raw error or connection details, and leaves pg-pool's recovery and query-error handling
  unchanged (T100, D-031).
- The startup guard refuses `production` or `staging` when local mode, the mock principal, or
  Simulated DNS is enabled. A missing profile is treated as `production`.
- The configuration names in R-12 are approved (D-020; `AEN_DNS_SIMULATED_SOCKET_DIR` under D-027).

## 9. Decisions and remaining issues

### 9.1 Planning decisions (owner, 2026-12-09)

| ID | Decision | Recorded in |
|---|---|---|
| Q-1 | An origin conflict is reported asynchronously as the attempt result `ORIGIN_CONFLICT` | C-008, FR-019, D-012 |
| Q-2 | An attempt counts when the worker claims it (QUEUED → RUNNING), including if later abandoned. Queued or duplicate requests do not count. | C-009, FR-020, D-012 |
| Q-3 | Production rejects single-label names, `localhost`/`*.localhost`, IANA special-use names, and `.internal` at registration | C-010, FR-023, D-013 |
| Q-4 | `supportedInterfaces[].url` must use the verified host and effective port. This is an AEN policy. Transport narrowed by OI-2 below. | C-011, FR-024, D-015 |
| Q-5 | The tombstone keeps only the agent ID, owner principal, last origin, and created/deactivated timestamps | C-012, FR-015, D-010 |
| Q-6 | Renewal only after expiry or 5 started attempts (`CHALLENGE_STILL_VALID` otherwise). ACTIVE agents are re-verified only by changing their origin. | C-013, FR-020, D-012 |

### 9.2 Former open issues (closed 2026-12-09)

| ID | Resolution | Recorded in |
|---|---|---|
| OI-1 | Attempt history and lifecycle events are kept after deactivation as append-only audit records with allowlisted columns, separate from the tombstone, and not public | C-014, FR-025, D-018 |
| OI-2 | Interface URLs: `https` only in production, `http` only on exact `localhost` in local mode. WS/WSS out of scope. JSON-RPC, gRPC (HTTPS URL plus `protocolBinding: GRPC`) and HTTP+JSON supported. | C-015, FR-024, D-015 |
| — | `market.shop-demo.net` confirmed as the illustrative hostname; tests never contact it | spec Clarifications, R-20 |

### 9.3 Still open (not blocking)

| ID | Issue | Type |
|---|---|---|
| OI-3 | Closed 2026-12-09: configuration names approved (D-020). | — |
| OI-4 | tr46 7.0.0 and PostgreSQL 19 have been released. The baseline stays tr46 6.x and PostgreSQL 18.x unless D-009 is revised. | Owner decision, later |
| IV-1 | Done 2026-12-10 (T058): `protocolBinding` confirmed (`JSONRPC`, `GRPC`, `HTTP+JSON`). The repository commits no JSON Schema at the tag, so the official published v1.0.1 artifact is vendored with the proto commit as normative reference (research R-13). Source approved 2026-12-10 (D-024). | Closed |
| IV-2 | Pin exact package versions after a Node.js 26 compatibility check, including Fastify plugins. | Implementation-time validation |
| IV-3 | Confirm undici's `connect.lookup` signature and redirect behaviour for the pinned version. | Implementation-time validation |

## 10. Decision records

Recorded in `docs/decisions/ARCHITECTURE_DECISIONS.md`, following the existing log convention:

| Record | Subject |
|---|---|
| D-009 | Technology baseline |
| D-010 | Agent ID format and lifecycle (refines D-002) |
| D-011 | Agent Card vs Commerce Profile authority (refines D-003) |
| D-012 | Verification model |
| D-013 | Origin normalization and hostname eligibility |
| D-014 | SSRF-safe egress |
| D-015 | `supportedInterfaces` trust policy |
| D-016 | Service architecture |
| D-017 | API conventions and challenge storage |
| D-018 | Audit trail |

## 11. Trade-offs

| ID | Trade-off |
|---|---|
| T-1 | A modular monolith with one database is simple and transactional, but the API and worker scale together. They can be split later. |
| T-2 | UUIDv7 reveals approximate creation time; in exchange, pagination is stable. **Accepted by the owner.** |
| T-3 | Upstream DNS caches may hold old TXT answers for their TTL. AEN re-queries on every attempt but cannot clear caches. Owners are advised to use a low TTL. |
| T-4 | Exact idempotent replay returns the original challenge value. It is held only as a separately encrypted replay secret (24 h TTL, keys outside source control and the database); verification uses the digest only. The alternative, issuing a new challenge on replay, burns the issuance limits. |
| T-5 | Failing closed on mixed public/private DNS answers may reject unusual but legitimate split-horizon setups. Safety is preferred. |
| T-6 | Not following redirects means agents whose card URL redirects cannot register until they serve it directly. |
| T-7 | Claimed attempts that are later abandoned (worker crash) count toward the cap, honouring "no automatic retries" at a small cost to owners. |
| T-8 | Page-independent discovery reads avoid server state but can miss agents activated during a traversal. |

## 12. Go / no-go gate for `/speckit-tasks`

All planning decisions are closed. `tasks.md` is generated from this plan. Implementation starts
only after the owner reviews `tasks.md`.

## Complexity Tracking

No constitution violations to justify.
