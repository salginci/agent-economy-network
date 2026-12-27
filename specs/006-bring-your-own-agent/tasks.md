# Tasks: Bring Your Own Agent

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md), [contracts/](contracts/sdk-api.md).

`[X]` tasks were done before this list was written; the text after "Evidence" is what shows it. The spec has
no user stories, so phases follow its requirement groups: US1 receiver protection, US2 SDK, US3 selection,
US4 examples and lifecycle, US5 documentation.

## Phase 1: Setup

- [X] T001 Record D-065 and write specs/006-bring-your-own-agent/spec.md
- [X] T002 Create the workspace in packages/agent-sdk/package.json

## Phase 2: Foundational

- [X] T003 Move signing, contracts, card checks and HTTP client into packages/agent-sdk/src (SDK-01, SDK-08). Evidence: services/agents suites

## Phase 3: US1 Receiver protection (SEC)

- [X] T004 [US1] Admission budgets, held keys, source address, refusal summary in packages/agent-sdk/src/receiver (SEC-01..10; data-model.md `Held key`, `Source bucket`, `Caller bucket`, `Refusal counter`). Evidence: packages/agent-sdk/test/receiver.test.ts
- [X] T005 [US1] Cap request logging in services/agents/src/shared/http.ts (SEC-11). Evidence: services/agents/test/unit/requestLogging.test.ts
- [X] T006 [US1] Wire the Market Agent in services/agents/src/market/auth.ts; 429 handling in negotiator.ts (SEC-12). Evidence: services/agents/test/security/lookupAbuse.test.ts
- [X] T007 [US1] Validated limits with ranges in packages/agent-sdk/src/receiver/limits.ts (CFG-01, CFG-02; data-model.md `Held key`, `Source bucket`, `Request log budget`)
- [X] T008 [US1] Read the limits in services/agents/src/shared/config.ts and packages/agent-sdk/src/agentHome.ts; document in the .env examples
- [X] T009 [US1] Tests for ranges, deterministic eviction, counter expiry and log suppression in packages/agent-sdk/test/limits.test.ts and services/agents/test/unit

## Phase 4: US2 SDK (SDK, IND)

- [X] T010 [US2] Identity, buyer, seller, serve in packages/agent-sdk/src (SDK-02..07). Evidence: services/agents/test/integration/sdkInterop.test.ts
- [X] T011 [US2] Create packages/protocol and move shared modules; re-export from services/registry/src (IND-01, IND-04)
- [X] T012 [US2] Build and pack script in scripts/build-sdk.mjs (IND-02)
- [X] T013 [US2] Consumer check in scripts/sdk-consumer-check.sh, including "no Registry import" (IND-01, IND-03)
- [X] T014 [US2] Update hosting/Dockerfile, .dockerignore and .github/workflows/ci.yml

## Phase 5: US3 Selection (SEL)

- [X] T015 [US3] packages/agent-sdk/src/selection.ts and `--seller` (SEL-01..06). Evidence: packages/agent-sdk/test/selection.test.ts

## Phase 6: US4 Examples and lifecycle (EX, LC, EXT)

- [X] T016 [US4] examples/seller-agent and examples/buyer-agent; status and deactivate (EX-01, EX-02, LC-01, LC-02). Evidence: scripts/byoa-check.sh
- [X] T017 [P] [US4] Unit tests of seller behaviour in examples/seller-agent/test (EXT-01)
- [X] T018 [P] [US4] Separate buyer strategy into examples/buyer-agent/strategy.ts and test it (EXT-01)
- [X] T019 [US4] Process-level journey and failure tests in examples/e2e (EXT-01)
- [X] T020 [US4] State the in-memory limitation in examples/seller-agent/README.md and at startup (EXT-02)

## Phase 7: US5 Documentation

- [X] T021 [US5] Guide and protocol with vectors in docs/guides and docs/protocol (DOC-01). Evidence: packages/agent-sdk/test/protocolVectors.test.ts
- [X] T022 [US5] docs/security/THREAT_MODEL.md (TM-01, SEC-13)
- [X] T023 [US5] Update guide, READMEs and readiness audit for limits, packaging and single instance (SEC-13)

## Phase 8: Polish

- [X] T024 Analyze and converge (specs/006-bring-your-own-agent)
- [X] T025 Verify each proposed commit builds and passes tests in an isolated copy. Evidence: rehearsal in a throwaway clone, 2026-12-24

## Dependencies

T007 → T008 → T009. T011 → T012 → T013 → T014. T011 before T017–T019. T022–T023 after the code tasks.
T024 before T025. T017 and T018 can run in parallel.

## Phase 9: Convergence

- [X] T026 Map each requirement to the test that shows it in specs/006-bring-your-own-agent/spec.md per Constitution X (partial)
- [X] T027 Name 429 among the definitive seller statuses in the comments of services/agents/src/personal/order per SEC-12 (partial)

## Phase 10: Pre-commit reconciliation (D-067)

- [X] T028 [US2] `KeyStore`, `fileKeyStore` and atomic creation in packages/agent-sdk/src (KEY-01–04, 06, 07). Evidence: packages/agent-sdk/test/persistence.test.ts
- [X] T029 [US2] Registration file, lock and replay store permissions (KEY-05, 06, 08). Evidence: persistence.test.ts, agentHome.test.ts
- [X] T030 [US3] Exclude the caller before the 10-candidate limit (SEL-01); test the deferred card check (SEL-02, SEL-04). Evidence: selection.test.ts, sdkInterop.test.ts
- [X] T031 [US2] Two-process and interrupted registration, and recovery against the Registry (KEY-06). Evidence: registrationProcess.test.ts, registrationRecovery.test.ts
- [X] T032 Document recovery, the legacy key path (threat model T16) and the limits of file key storage
