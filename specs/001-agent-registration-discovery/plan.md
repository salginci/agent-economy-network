# Implementation Plan — Feature 001: Agent Registration & Discovery

**Status:** Proposed — depends on approval of clarifications.md  
**Plan type:** Initial technical proposal  
**Feature spec:** [spec.md](spec.md)

## 1. Technical approach

Build the first Registry capability as one independently runnable application boundary with internal modules for:
- authenticated owner operations;
- agent registration and lifecycle;
- A2A Agent Card verification;
- public discovery queries;
- persistence and lifecycle event recording.

For the first demonstration, prefer a modular application plus a background verification worker over introducing several independently deployed microservices. The API and worker may share code and domain modules. They can be separated later if independent scaling or ownership requires it.

## 2. Candidate technology choices

These are proposed choices for review, not final decisions. The recommended starting stack is TypeScript + Node.js + Fastify + PostgreSQL. The A2A project maintains an official JavaScript/TypeScript SDK, while the Registry should still validate Agent Cards against the pinned protocol schema rather than treating SDK types alone as complete validation.

| Concern | Proposed direction | Reason |
|---|---|---|
| API contract | OpenAPI 3.1 | Language- and framework-neutral contract-first API |
| Persistence | PostgreSQL | Relational constraints and transactionally consistent ownership/lifecycle data |
| A2A integration | Official `@a2a-js/sdk` where A2A client/server behavior is required; direct Agent Card schema validation for Registry | Avoid reimplementing protocol client behavior; keep the Registry's card validator pinned to A2A v1.0.1 |
| Application language/framework | **Recommended candidate:** TypeScript on Node.js with Fastify | Good fit for a typed HTTP API and contract-first implementation; still requires owner approval |
| A2A validation | A2A v1.0.1 schema/profile validation | Pin interoperability contract |
| Authentication | OIDC/JWT principal adapter | Keep provider independent |
| Verification work | Database-backed job/outbox initially | Avoid requiring a message broker for the first feature |
| Observability | Structured logs plus persisted lifecycle events | Make registration and verification traceable |

Do not add an external queue, service mesh, Kubernetes cluster, or cloud-specific identity dependency solely for this feature.

## 3. Logical components

### 3.1 Registry API
Validates input, authenticates owner operations, applies ownership checks, exposes public discovery routes, and returns stable error shapes.

### 3.2 Owner principal adapter
Accepts a trusted principal from validated authentication middleware. The principal key is `iss + sub`. A local mock implementation is available only in development/test profiles.

### 3.3 Agent registration domain
Creates the canonical AEN `agent_id`, persists the owner association, stores the submitted agent origin, issues a single-use DNS TXT ownership challenge, and creates a verification job in the same database transaction.

### 3.4 Domain ownership verifier
Verifies a single-use DNS TXT challenge for the registered hostname before the Registry fetches the Agent Card. Store only the challenge hash, expiry, and verification result. Return the challenge value only to the authenticated owner and never write it to logs.

### 3.5 Verification worker
Claims pending jobs, verifies domain ownership, constructs the standard Agent Card URL, fetches it through the constrained egress component, validates the A2A v1.0.1 profile, and updates lifecycle state atomically.

### 3.6 Safe Agent Card fetcher
A dedicated outbound HTTP component with:
- HTTPS-only production policy;
- public-destination validation for IPv4 and IPv6;
- block rules for loopback, private, link-local, multicast, reserved, and cloud metadata ranges;
- DNS resolution and connection pinning or an equivalent controlled egress enforcement;
- no automatic redirect following in the first implementation;
- explicit connect and overall timeouts;
- a strict maximum response size;
- TLS hostname verification;
- JSON content-type and schema validation.

The fetcher must fail closed if it cannot establish that the destination is permitted. Application-level DNS checks alone are insufficient if the HTTP client can resolve the hostname again to a different address.

### 3.7 Discovery query
Returns only `ACTIVE` public agents. Filters exact skill IDs and normalized tags. Applies bounded cursor pagination and returns a public projection of the stored, validated Agent Card.

### 3.8 Lifecycle event recorder
Persists important state transitions in the same transaction as the state change where possible. External event publication can be added later using the outbox pattern.

## 4. API surface proposal

The portable API contract is in [contracts/openapi.yaml](contracts/openapi.yaml).

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/v1/agents` | Owner auth | Register agent; returns 202 and pending status |
| GET | `/v1/agents` | Public | Search active agents |
| GET | `/v1/agents/{agentId}` | Public | Read active agent's public profile |
| GET | `/v1/owners/me/agents` | Owner auth | List current owner's agents |
| PATCH | `/v1/agents/{agentId}` | Owner auth | Change registered origin; triggers verification |
| POST | `/v1/agents/{agentId}/verification` | Owner auth | Request re-verification |
| DELETE | `/v1/agents/{agentId}` | Owner auth | Terminal soft deactivation |

All owner operations derive ownership from the verified principal. Public discovery responses never expose the owner principal.

## 5. Proposed state model

```text
PENDING_VERIFICATION
        |
        | valid A2A Agent Card
        v
      ACTIVE
        |
        | owner changes origin
        v
PENDING_VERIFICATION

PENDING_VERIFICATION -- failed attempt --> PENDING_VERIFICATION
ACTIVE -- owner DELETE --> DEACTIVATED
DEACTIVATED -- terminal in MVP
```

Verification failures do not activate an agent. Store a bounded machine-readable error code and an internal attempt record; do not expose raw response bodies, internal IPs, or secrets.

## 6. Data model proposal

See [data-model.md](data-model.md). The logical records are:
- Agent
- Verified Agent Card snapshot
- Agent Skill index
- Verification Job / Attempt
- Lifecycle Event
- Idempotency Record

PostgreSQL is the recommended relational persistence candidate, subject to owner approval.

## 7. Security design

- Validate JWT signature, issuer, audience, expiry, and relevant claims before deriving the owner principal.
- Use composite ownership key `(issuer, subject)`.
- Do not accept `owner_id` in public request bodies.
- Require DNS TXT proof for the registered hostname before activating an agent; use cryptographically random, single-use, expiring challenges and store only challenge hashes.
- Enforce owner-scoped read/update/deactivate queries in the service layer and database query predicates.
- Apply SSRF protection in the outbound fetch path; test IPv4, IPv6, DNS rebinding, redirects, and metadata endpoints.
- Do not follow Agent Card supplied links during registration. Fetch only the constructed Agent Card URL.
- Bound request and response sizes, timeouts, verification attempts, and discovery page size.
- Redact authorization headers, tokens, private endpoints, and raw body content from logs.
- Use idempotency keys for registration and verification trigger requests.
- Keep local mock authentication disabled in production mode.

## 8. Failure behavior

| Condition | Expected behavior |
|---|---|
| Missing/invalid bearer token on owner endpoint | 401 |
| Authenticated caller does not own the agent | 404 or 403 according to the API privacy policy; choose consistently |
| Invalid registration payload | 400/422 with field-level validation details |
| Duplicate Idempotency-Key with same request | Return the original registration outcome |
| Same key with different request body | 409 conflict |
| Agent Card fetch timeout or unavailable endpoint | Keep pending; record retryable failure |
| Invalid or incompatible Agent Card | Keep pending; record non-retryable validation result |
| SSRF-blocked destination | Reject registration/verification safely; no internal request is made |
| Discovery with no matches | 200 with empty data array |
| Unknown or inactive public agent | 404 without private-state disclosure |

## 9. Testing strategy

### Unit tests
- Agent ID generation abstraction.
- Principal mapping from issuer/subject.
- Agent Card v1.0.1 schema and semantic validation.
- Skill ID and tag normalization.
- Lifecycle transition rules.
- Public response projection and secret redaction.

### Integration tests
- Register agent and persist pending state plus verification job atomically.
- Worker verifies a valid card and activates the agent.
- Verification failure leaves agent non-discoverable.
- Owner can manage own agent and cannot manage another owner's agent.
- Public discovery only returns active agents.
- Cursor pagination is stable for a static dataset.
- Idempotency prevents duplicate registration.
- Events are persisted with state transitions.

### Security tests
- Reject loopback, RFC1918/private, link-local, multicast, reserved, and metadata destinations.
- Reject redirect to a forbidden address.
- Defend against DNS rebinding using the chosen egress/pinning approach.
- Verify timeout and response-size limits.
- Confirm owner identifiers cannot be spoofed.
- Confirm public profile never exposes internal fields.

## 10. Implementation sequence

1. Confirm the six proposed clarifications and approve the candidate technology choices.
2. Pin A2A v1.0.1 schema and create public Agent Card validation fixtures.
3. Select the application framework and database migration tooling.
4. Implement the principal adapter and owner authorization boundaries.
5. Implement persistence and registration idempotency.
6. Implement DNS TXT domain ownership verification.
7. Implement the SSRF-safe Agent Card fetcher and verification worker.
8. Implement lifecycle transitions and the event recorder.
9. Implement owner management endpoints.
10. Implement public profile and capability discovery endpoints.
11. Run acceptance and security tests; update documentation and convergence evidence.

## 11. Decisions intentionally not made

- Specific OIDC provider and token issuance service.
- Specific programming language/framework.
- Database hosting provider and production deployment topology.
- Event broker selection.
- Google Agent Registry publishing.
- Private/unlisted agent visibility.
- Scheduled Agent Card refresh.
- Admin moderation and reactivation.
- Exact numeric rate limits and latency objectives; establish after demo workload assumptions.

## 12. Reference links

- [A2A Protocol v1.0.1 specification](https://a2a-protocol.org/v1.0.1/specification/)
- [Official A2A JavaScript/TypeScript SDK](https://github.com/a2aproject/a2a-js)

## 13. Go/no-go gate

Do not start implementation until:
- the clarification defaults are approved or edited;
- application framework and persistence candidate are selected;
- the SSRF-safe fetch strategy is technically feasible in the chosen runtime;
- A2A v1.0.1 compatibility fixtures are pinned.
