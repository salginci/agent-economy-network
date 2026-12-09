# Tasks — Feature 001: Agent Registration & Discovery

**Status:** Proposed — do not execute until spec, clarification record, and plan are approved.  
**Source:** [spec.md](spec.md), [clarifications.md](clarifications.md), [plan.md](plan.md)

## Phase 0 — Approval and technical baseline

- [ ] T001 Review and approve or edit C-001 through C-005 in clarifications.md.
- [ ] T002 Approve application language/framework and persistence choice.
- [ ] T003 Pin A2A Protocol v1.0.1 schema and add official validation fixtures.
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
- [ ] T013 Implement agent registration transaction: agent record + verification job + lifecycle event.

## Phase 3 — Safe Agent Card verification

- [ ] T014 Implement production HTTPS and URL normalization policy.
- [ ] T015 Implement public IP validation and safe DNS resolution/connection pinning or approved egress enforcement.
- [ ] T016 Block loopback, private, link-local, multicast, reserved, metadata, and forbidden redirect destinations.
- [ ] T017 Enforce redirect policy, timeouts, response-size limit, TLS verification, and content-type validation.
- [ ] T018 Implement A2A v1.0.1 Agent Card schema and semantic validation.
- [ ] T019 Implement verification worker with bounded retries and safe failure codes.
- [ ] T020 Implement atomic lifecycle transitions and validated Agent Card snapshots.

## Phase 4 — Owner and discovery APIs

- [ ] T021 Implement owner list and public profile endpoints.
- [ ] T022 Implement exact skillId and normalized tag search.
- [ ] T023 Implement cursor pagination with stable ordering.
- [ ] T024 Implement owner update endpoint and re-verification flow.
- [ ] T025 Implement explicit owner-triggered verification.
- [ ] T026 Implement terminal soft deactivation and ID reservation.
- [ ] T027 Implement public response projection and sensitive-field redaction.

## Phase 5 — Events, tests, and verification

- [ ] T028 Implement lifecycle event persistence.
- [ ] T029 Add unit tests for identity, mapping, schema validation, normalization, and lifecycle.
- [ ] T030 Add API integration tests for registration, owner access, discovery, update, and deactivation.
- [ ] T031 Add security tests for SSRF, DNS rebinding controls, redirects, secrets, and owner spoofing.
- [ ] T032 Add idempotency, retry, and concurrency tests.
- [ ] T033 Add structured logs, correlation IDs, and verification outcome metrics.
- [ ] T034 Run acceptance suite and record evidence against each user story.
- [ ] T035 Run Spec Kit analyze and resolve all critical findings.
- [ ] T036 Run Spec Kit converge and update tasks for any remaining gaps.

## Dependency notes

- T014–T018 must be reviewed as a security-sensitive unit before the verifier can activate agents.
- T021–T023 depend on the validated Agent Card snapshot and skill index.
- T024–T026 depend on owner principal and lifecycle implementation.
- T034–T036 are completion gates, not optional cleanup.
