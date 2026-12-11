# Acceptance Evidence — Feature 002 (T066)

Final validation on 2026-12-10/11, branch `feature/002-a2a-agent-interaction-negotiation`, Node 26.13.1.
All automated tests run with the external-network guard active. Paths are relative to
`services/agents/` unless stated otherwise.

## Final runs

| Check | Result |
|---|---|
| Type check, ESLint, Prettier: `services/registry` and `services/agents` | all exit 0 |
| OpenAPI lint: Registry contract, `token-issuer.openapi.yaml`, `market-agent-owner.openapi.yaml` | exit 0 (the Registry's 3 known warnings) |
| Registry suite (`npm test -w services/registry`) | exit 0; 55 files; **544 passed** (T001 baseline of 535 plus 9 new pinned-request tests); 0 skipped; no unhandled errors; at most 2 containers at a time (29 starts, 29 stops) |
| Agents suite, run 1 | exit 0; 31 files; **263 passed**; 0 skipped; no unhandled errors; at most 2 containers at a time (18 starts, 18 stops) |
| Agents suite, run 2 (immediately after) | exit 0; 31 files; **263 passed**; 0 skipped; no unhandled errors; at most 2 containers at a time (18 starts, 18 stops) |
| Runtime audit `npm audit --omit=dev` | 0 vulnerabilities |
| Live local walkthrough (`services/agents/README.md` §3) | Registry with PostgreSQL, the issuer, the Market Agent and the Personal Agent as separate processes. AGREED at 8.50 USD × 3 kg = 25.50 USD, observed by both agents; a 34-line timeline, all `LIVE`; no secrets in agent logs, exports or the timeline |

The first final run surfaced one defect, which was corrected and rerun: the expiry race test started
a second harness, so 3 containers ran at once. It now reuses the file's harness; both reruns above
show at most 2.

## Convergence follow-up (T067, T068), 2026-12-11

| Check | Result |
|---|---|
| Type check, ESLint, Prettier: both workspaces | all exit 0 |
| Agents suite | exit 0; 32 files; **273 passed** (263 plus 9 cancellation and 1 port-in-use tests); 0 skipped; no unhandled errors; at most 2 containers at a time (19 starts, 19 stops) |
| Registry suite (Feature 001 regression) | exit 0; 55 files; **544 passed**; at most 2 containers at a time |
| Separate-process demo (re-run from scratch) | both agents ACTIVE (SIMULATED label); a non-owner catalog change refused with 404; AGREED at 8.50 USD × 3 kg = 25.50 USD, observed by both; a 34-line timeline, all `LIVE`; no secrets; clean teardown |

- **Buyer cancellation** (spec Edge Cases; spec §4 "buyer cancels → CANCELED"; FR-018; T067):
  `test/integration/cancel.test.ts`, 9 cases:
  - canceled on both sides through standard `CancelTask`, with both agents' events;
  - idempotent repeat (no request sent);
  - the seller-side repeat answer recorded after a lost response;
  - a terminal negotiation never changed to `CANCELED`;
  - the seller's `TASK_NOT_CANCELABLE` for an expired task, with local state unchanged;
  - seller unreachable, Registry unavailable and counterpart not ACTIVE: each reported, state
    unchanged, never reported as canceled;
  - exit codes 1 and 2.

  Ownership by the authenticated buyer is enforced by the Market Agent (`taskAccess.test.ts`:
  another caller gets `-32001`).
- **Port in use** (D-043; T068): `test/integration/startup.test.ts` › the issuer and the Market Agent
  exit 1 with `EADDRINUSE` when their configured port is occupied. The blocking listener and the
  temporary files are released in `finally`.
- **Correction made during T067:** the Market Agent's `CancelTask` now persists expiry detected on that
  access in its own transaction before deciding (D-040), so refusing the cancellation with `-32002` no
  longer rolls back the EXPIRED transition.

## User story scenarios

| Scenario | Evidence (test file › case) |
|---|---|
| US-1.1 | `test/integration/discovery.test.ts` › selects the ACTIVE Market Agent and its verified JSON-RPC 1.0 endpoint (`COUNTERPART_DISCOVERED` with ID, endpoint, ownership label; only Registry calls, no live card fetch) |
| US-1.2 | `discovery.test.ts` › finds no counterpart once the Market Agent is deactivated; `negotiation.test.ts` › exits 1 (US-1.2) when no counterpart is found |
| US-1.3 | `discovery.test.ts` › does not contact an agent pending verification after an origin change; › finds no counterpart once deactivated, without contacting it |
| US-1.4 | `discovery.test.ts` › rejects an ACTIVE agent whose card has no JSON-RPC protocolVersion 1.0 interface |
| US-2.1 | `quote.test.ts` › INPUT_REQUIRED with a round-0 OFFER at the list price, valid 5 minutes; › quotes a product with zero stock |
| US-2.2 | `quote.test.ts` › refuses test-unknown / test-removed with TASK_STATE_REJECTED and OUTCOME REJECTED / PRODUCT_NOT_AVAILABLE |
| US-2.3 | `quote.test.ts` › malformed payload → -32602 with no rows; -32009 / -32008; two parts; -32700 / -32600 |
| US-2.4 | `quote.test.ts` › replays a duplicate byte for byte; › MESSAGE_ID_REUSED; `concurrency.test.ts` › parallel duplicates |
| US-3.1 | `sellerNegotiation.test.ts` › agrees at the counter price; task COMPLETED |
| US-3.2 | `sellerNegotiation.test.ts` › halfway, never below the floor; task INPUT_REQUIRED |
| US-3.3 | `negotiation.test.ts` › accepts the quote at or below target; › counters at target; › accepts a later offer at or below its maximum |
| US-3.4 | `sellerNegotiation.test.ts` › one final offer after round 3; DECLINE → NO_AGREEMENT; `negotiation.test.ts` › accepts / declines the final response |
| US-3.5 | `sellerNegotiation.test.ts` › acceptance after expiry → EXPIRED; `expiry.test.ts` (all cases) |
| US-3.6 | `negotiation.test.ts` › declines the final response above its maximum and never accepts above the maximum; `test/unit/rules.test.ts` › properties (5,000 generated cases) |
| US-3.7 | `negotiation.test.ts` › carries the notice, reports no inventory change, same outcome and terms in both stores |
| US-3.8 | `catalogChanges.test.ts` › accepts at the original terms; › next new offer uses current prices; › issued offers cannot be rewritten |
| US-3.9 | `catalogChanges.test.ts` › still accepts an unexpired offer; › counteroffer needing a new response → REJECTED / task REJECTED |
| US-3.10 | `sellerNegotiation.test.ts` › ROUND_LIMIT_EXCEEDED after the final offer; › round 4 not expressible under the strict schema |
| US-4.1 | `timeline.test.ts` › merges both exports chronologically (occurredAt, agent role, seq); › table columns |
| US-4.2 | `timeline.test.ts` › LIVE on every line; › missing or unknown truth label reported as an error |
| US-4.3 | `timeline.test.ts` › no secrets; `test/security/secrets.test.ts` (stores and WAL, exports, CLI output, all agent logs) |
| US-5.1 | `test/security/marketAuth.test.ts` › 11 invalid credentials → identical 401 with `WWW-Authenticate: Bearer`, no negotiation rows; › another audience refused |
| US-5.2 | `marketAuth.test.ts` › 403 for a valid token whose subject is not ACTIVE |
| US-5.3 | `test/security/boundaries.test.ts` › URL-shaped product text never contacted; only the Registry, issuer and selected endpoint |
| US-5.4 | `boundaries.test.ts` › production-like profiles refuse http://localhost configuration, card-copy endpoints and egress; `test/unit/config.test.ts` › profile guard |
| US-5.5 | `boundaries.test.ts` › every method to the Personal Agent → -32004 without parsing; `startup.test.ts` (separate process) |

## Success criteria

| Criterion | Evidence |
|---|---|
| SC-001 (a negotiation completes in under 30 s) | Live walkthrough: about 0.11 s from discovery to both `NEGOTIATION_FINISHED` events; `processes.test.ts` runs `negotiate` as a separate process |
| SC-002 | `concurrency.test.ts` › identical message sequences and outcomes over 10 consecutive runs (relaxed Registry read policy through the test seam, D-041) |
| SC-003 | `concurrency.test.ts` › identical outcome and terms in both stores for every finished negotiation (at least 13 compared); `negotiation.test.ts` › agreed terms equal on both sides |
| SC-004 | `timeline.test.ts` › LIVE on every line; the `agent_event.truth_label` CHECK and `events.test.ts` › LIVE only |
| SC-005 | `marketAuth.test.ts` (all invalid-token and non-ACTIVE cases); `issuer.test.ts` refusals |
| SC-006 | `boundaries.test.ts` › egress spy across a full negotiation; `discovery.test.ts` › no live card fetch |
| SC-007 | `timeline.test.ts` › outcome and agreed terms readable from the timeline alone |

## Decisions and other requirements

| Item | Evidence |
|---|---|
| D-034 (both layers) | `sellerNegotiation.test.ts`, `quote.test.ts`, `taskAccess.test.ts`, `catalogChanges.test.ts` assert the task state and the outcome together |
| D-035 / D-039 | `test/contract/negotiation-contract.test.ts` (byte-identical schema, URI = `$id`); `test/contract/cards.test.ts` (served card matches the contract and passes Feature 001 validation) |
| D-036 | `test/security/jwks.test.ts` (accepted at exp and exp + 59 s, refused at exp + 60 s with a controlled clock; unknown kid within and after the 5 s cooldown; failed or timed-out fetch → 401; egress-only fetch); `issuer.test.ts` (claims, public-only JWKS, non-extractable key, no key in logs or files); `processes.test.ts` (real issuer restart: old-key token accepted from the cache, refused at exp + 61 s with the key cached; new-key token through the unknown-kid refresh) |
| D-037 | `test/integration/store/store.test.ts` (WAL, versioned migrations, identity, restart persistence, cross-process BEGIN IMMEDIATE with no lost update, rollback, append-only triggers, replay survives restart, Node pin); `processes.test.ts` › Market Agent restart |
| D-038 | `workspace-baseline.md` (T001–T003, T008–T010); `test/unit/lintRule.test.ts` |
| D-040 | `expiry.test.ts` (on access, sweep, resume after restart, race with one outcome) |
| D-041 | `test/integration/demoRateLimit.test.ts` (default limits, paced runs without 429, measured reads 7 and 13, unpaced burst throttled with a bounded reason) |
| D-043 / D-044 | `config.test.ts` (24 cases), `startup.test.ts`, `processes.test.ts` (shell-exported key refused), `store.test.ts` (identity), `discovery.test.ts` (self-negotiation), `issuer.test.ts` (agentId = audience) |
| FR-010b / C-012 | `issuer.test.ts` (Registry owner lookup always consulted; uniform 403/401; 503) |
| FR-015 / FR-015a / I-3 | `catalog.test.ts` (owner authority, uniform 404/401, owner ID refused, validation, soft delete, events, no shipped data) |
| FR-021 | `quote.test.ts`, `concurrency.test.ts`, `negotiation.test.ts` › unreachable seller (one retry of the same `outbound_message`) |
| FR-023 | `negotiation.test.ts` › invalid seller → FAILED / INVALID_SELLER_RESPONSE; › unreachable → FAILED / SELLER_UNREACHABLE; C-008 → FAILED / COUNTERPART_NOT_ACTIVE, observed by the buyer only |
| FR-027b / I-2 | `quote.test.ts` › zero stock; `catalogChanges.test.ts` › stock never affects or is changed by negotiation |
| Contracts (FR-006, Constitution XIII) | `test/contract/audit.test.ts`; every harness audits every Market Agent and issuer response and fails its file on any violation; `issuer.test.ts` and `catalog.test.ts` validate each response against OpenAPI |

## Known limits of the evidence

- The exact `exp + 59 s` / `exp + 60 s` boundary is proven with fake timers (`jwks.test.ts`). The
  process-level restart test probes `exp + 58 s` and `exp + 61 s`, because real time passes between
  shifting the child's clock (a test-only preload) and the request.
- `test/support/clockShift.ts` is loaded only by `processes.test.ts` through `node --import`; no
  production entry point loads it.
- Test-only clock injection, accepted as D-046 (2026-12-11):
  - The optional store clock (`now`) sets the agent store's record timestamps: events, catalog,
    negotiation, offer issue and expiry, outcome decision time, and the duplicate-message log. Through
    that clock it also sets the buyer's 30 s token-refresh margin.
  - Only tests pass it. Production entry points and CLIs pass none, and no environment variable,
    configuration key or CLI option sets it.
  - The issuer no longer accepts a clock (F-A): `iat`, `nbf` and `exp` come from real time.
  - Production JWT verification uses real time: `jwtVerify` has no `currentDate`.
  - T034's fake timers and T060's `clockShift.ts` preload are the only test mechanisms that move the
    time `jose` sees, and both stay in `test/`.
  - Verification run (2026-12-11), after removing the issuer parameter:
    - `typecheck`: 0.
    - `lint`: 0.
    - Agents suite: 32 files, 273 passed, 0 failed.
    - `lintRule.test.ts`: 3/3.
- Test-first deviations, accepted as documented process deviations in D-045 (2026-12-11): the tests of
  T013, T034, T036 and T047 were written before their implementation but first executed after it, so
  no red run was recorded for them. Every other test-first pair was observed failing before its
  implementation.
