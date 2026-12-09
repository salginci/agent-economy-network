# Tasks — Feature 001: Agent Registration & Discovery

**Status:** Proposed — do not execute until specification, clarification record, and plan are approved.  
**Source:** [spec.md](spec.md), [clarifications.md](clarifications.md), [plan.md](plan.md)

## Phase 0 — Approval and technical baseline

- [ ] T001 Review and approve or edit C-001 through C-006 in clarifications.md.
- [ ] T002 Approve application language/framework and persistence choice.
- [ ] T003 Pin A2A Protocol v1.0.1 Agent Card schema and add official validation fixtures.
- [ ] T004 Record accepted architecture choices in docs/decisions.

## Phase 1 — Project skeleton and contracts

- [ ] T005 Create Registry application skeleton and configuration validation.
- [ ] T006 Add OpenAPI contract validation to CI.
- [ ] T007 Add database migration tooling and initial schema.
- [ ] T008 Define shared Agent ID, owner principal, Agent Card, lifecycle, and error types.

## Phase 2 — Authentication and persistence

- [ ] T009 Implement trusted owner principal adapter from validated issuer + subject claims.
- [ ] T010 Implement development/test mock principal adapter; enforce production startup guard.
- [ ] T011 Implement owner-scoped repository queries and authorization tests.
- [ ] T012 Implement registration idempotency persistence.
- [ ] T013 Implement agent registration transaction: agent record + DNS challenge hash + verification job + lifecycle event.

## Phase 3 — Domain and Agent Card verification

- [ ] T014 Implement production HTTPS and agent-origin normalization policy.
- [ ] T015 Implement single-use DNS TXT challenge generation, expiry, and hash persistence.
- [ ] T016 Implement DNS TXT ownership verification and challenge renewal/failure behavior.
- [ ] T017 Implement public IP validation and safe DNS resolution/connection pinning or approved egress enforcement.
- [ ] T018 Block loopback, private, link-local, multicast, reserved, metadata, and forbidden redirect destinations.
- [ ] T019 Enforce redirect policy, timeouts, response-size limit, TLS verification, and content-type validation.
- [ ] T020 Implement A2A v1.0.1 Agent Card schema and semantic validation.
- [ ] T021 Implement verification worker with bounded retries and safe failure codes.
- [ ] T022 Implement atomic lifecycle transitions and validated Agent Card snapshots.

## Phase 4 — Owner and discovery APIs

- [ ] T023 Implement owner list and public profile endpoints.
- [ ] T024 Implement exact skillId and normalized tag search.
- [ ] T025 Implement cursor pagination with stable ordering.
- [ ] T026 Implement owner origin update and new DNS challenge flow.
- [ ] T027 Implement explicit owner-triggered verification.
- [ ] T028 Implement terminal soft deactivation and ID reservation.
- [ ] T029 Implement public response projection and sensitive-field redaction.

## Phase 5 — Events, tests, and verification

- [ ] T030 Implement lifecycle event persistence.
- [ ] T031 Add unit tests for identity, principal mapping, DNS challenge, schema validation, normalization, and lifecycle.
- [ ] T032 Add API integration tests for registration, owner access, discovery, update, and deactivation.
- [ ] T033 Add security tests for DNS challenge replay/expiry, SSRF, DNS rebinding controls, redirects, secrets, and owner spoofing.
- [ ] T034 Add idempotency, retry, and concurrency tests.
- [ ] T035 Add structured logs, correlation IDs, and verification outcome metrics.
- [ ] T036 Run acceptance suite and record evidence against each user story.
- [ ] T037 Run Spec Kit analyze and resolve all critical findings.
- [ ] T038 Run Spec Kit converge and update tasks for any remaining gaps.

## Dependency notes

- T014–T020 form a security-sensitive unit and must be reviewed before the verifier can activate agents.
- T021–T022 depend on successful domain proof and Agent Card validation.
- T023–T025 depend on the validated Agent Card snapshot and skill index.
- T026–T029 depend on the owner principal and lifecycle implementation.
- T036–T038 are completion gates, not optional cleanup.
