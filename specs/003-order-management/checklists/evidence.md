# Feature 003 — Implementation Evidence

These are actual command results only. Nothing is recorded as met without output.

## Baseline (T001, before any Feature 003 source change)

- **Commit:** `801d709334d60ba01c1a97c3de0018af71b5e5f7`, branch `feature/003-order-management`. The
  working tree held only Feature 003 specification and decision documents.
- **Runtime:** Node.js 26.13.1; Docker 29.9.3 (Testcontainers).

| Command (from repository root) | Result |
|---|---|
| `npm run lint -w services/agents` | exit 0 |
| `npm run typecheck -w services/agents` | exit 0 |
| `npm test -w services/agents` | exit 0; 32 test files, 273 tests passed |
| `npm test -w services/registry` | exit 0; 55 test files, 544 tests passed |
| `npm run lint -w services/registry` and `npm run typecheck -w services/registry` | exit 0 |

## Phase 1–2 (T001–T028), 2026-12-12

### Final validation (from repository root)

| Command | Result |
|---|---|
| `npm run lint -w services/agents` | exit 0 |
| `npm run typecheck -w services/agents` | exit 0 |
| `npx prettier --check src test` (in `services/agents`) | all files formatted; the vendored schemas are ignored and byte-identical to `specs/` |
| `npm test -w services/agents` | exit 0; 43 test files, 453 tests passed (baseline 32 / 273) |
| `npm test -w services/registry` | exit 0; 55 test files, 544 tests passed (unchanged from baseline) |
| `npm run lint` / `typecheck -w services/registry` | exit 0 |
| `git diff -- services/registry` | empty: no Registry change |

### New test files (all passing)

| File | Tasks | Tests |
|---|---|---|
| `test/unit/orderContract.test.ts` | T005 | 15 |
| `test/unit/events.test.ts` (extended) | T007 | +4 |
| `test/integration/store/migrationV2.test.ts` | T009 | 14 (7 cases × Market, Personal) |
| `test/integration/store/marketOrderSchema.test.ts` | T011 | 29 |
| `test/integration/store/buyerOrderSchema.test.ts` | T013 | 9 |
| `test/contract/cards.test.ts` (extended) | T015 | +2 |
| `test/contract/orderEnvelope.test.ts` | T017 | contract-level activation, classification, extraction, builders, source scan |
| `test/integration/orderActivation.test.ts` | T017 | end-to-end error distinction with no-state checks |
| `test/integration/orderRepository.test.ts` | T019 | 11 |
| `test/contract/orderTasks.test.ts` | T021 | GetTask/CancelTask on order tasks |
| `test/integration/noNetworkInTransaction.test.ts` | T023 | 2 |
| `test/unit/buyerOrderCompare.test.ts` | T024 | 11 |
| `test/integration/orderCardCheck.test.ts` | T026 | 21 |

### Migration v2 preservation (T009; both agents)

- **(a) Row preservation:** every Feature 002 event row is identical in every persisted column and
  in order; `order_id` is NULL. The rows were written as raw v1 rows of every Feature 002 type, with
  null and non-null IDs and nested Unicode summaries.
- **(b) Numbering:** `sqlite_sequence` for `agent_event` is carried over, and the next event gets
  `max(seq) + 1`.
- **(c) Unchanged objects:** every `sqlite_master` object other than the `agent_event` table is
  byte-identical. The recreated `agent_event_negotiation`, `agent_event_no_update` and
  `agent_event_no_delete` are identical after whitespace normalization. The only new objects are the
  v2 tables, their triggers and indexes, and `agent_event_order`.
- **(d) Rollback:** a failure after the full script, or between the copy and the rename, leaves the
  full `sqlite_master` and every event row identical. `schema_migration` stays at version 1, and no
  `agent_event_v2` remains. A later correct open upgrades.
- **(e) Newer schema:** a v2 store is refused by v1-only software.
- **(f) Convergence:** fresh and upgraded stores have identical schemas.
- **Generated SQL:** the v1 SQL text generated after the change is byte-identical to the merged
  Feature 002 code for both roles. This was checked by loading both versions with `tsx`.

### Feature 002 tests amended (designed changes, recorded)

- `test/unit/events.test.ts`: the exact export key list gains `orderId` (R-8).
- `test/contract/cards.test.ts`: the Market card's extensions now include the order entry (D-047).
- `test/integration/store/store.test.ts`: two tests counted on exactly one shipped migration; they
  now count the shipped migrations and keep the same assertions.
- `test/contract/a2a.test.ts`: header present but `Message.extensions` omits the negotiation URI is
  now `-32602` `NEGOTIATION_CONTRACT_INVALID`, not `-32008` (owner correction, 2026-12-12).
- `test/support/contractAudit.ts`: also audits order responses (`aen.order` error domain, order
  schema). `test/support/harness.ts`: records the Market store transaction state per egress call
  (T023, observation only).

## US1 — Place an order (T029–T034), 2026-12-12

| Command | Result |
|---|---|
| `npm run lint -w services/agents` | exit 0 |
| `npm run typecheck -w services/agents` | exit 0 |
| `npx prettier --check src test` (in `services/agents`) | all files formatted; vendored schemas byte-identical to `specs/` |
| `npm test -w services/agents` | exit 0; 46 test files, 476 tests passed |
| `npm test -w services/registry` | exit 0; 55 test files, 544 tests passed |
| `git diff -- services/registry` | empty |
| `git diff --check` | clean |

**New test files**

| File | Tests | What they establish |
|---|---|---|
| `test/integration/orderPlace.test.ts` | 11 (corrected; first recorded as 12 by a counting error. Verbose run: 4 + 4 + 3 parameterized) | See the list below |
| `test/security/orderInput.test.ts` | 10 | FR-002 commercial and owner fields → `ORDER_CONTRACT_INVALID` with no state; terms in `Message.metadata` ignored; buyer = the token's `sub`; 401 (missing, malformed, expired, wrong audience; identical body), 403 (not ACTIVE), 503 (Registry down), each with no order state |
| `test/integration/orderDispute.test.ts` | 2 | A seller double reports a different price → `DISPUTED` / `ORDER_TERMS_MISMATCH`, `mismatch_json`, both records kept, CLI exit 1 showing the discrepancy; a later `place` is refused locally |

`orderPlace.test.ts` establishes:
- CLI `order place` gives exactly one order with the seller's agreed terms; `agreed_at` = the
  negotiation's `updated_at`; stock S − q; one `STOCK_DECREMENTED` (before/after); within 10 s;
- the buyer copy is `CONFIRMED`; `orderWindowEndsAt` = `agreedAt` + 24 h; the not-paid notice;
- the task has a new ID, the negotiation `contextId`, `referenceTaskIds` and `extensions = [order URI]`;
- the agreed price is kept after a catalog price change;
- a local second `place` sends nothing;
- raw A2A `PLACED` carries no `A2A-Extensions` response header;
- `INSUFFICIENT_STOCK` is `REJECTED` with no order or stock change, the agreement stays `AGREED`, and
  a later attempt succeeds;
- `ALREADY_ORDERED` is `REJECTED` with the existing order;
- T017 completed: the same `messageId` after an activation refusal is placed normally;
- the buyer rejects missing or different response `extensions` as `INVALID_SELLER_RESPONSE`.

**Known gap until T039:** the 24-hour order window (check 4) is not yet enforced.

## US2 — Genuine, owned agreements and the 24-hour window (T035–T040), 2026-12-12

| Command | Result |
|---|---|
| `npm run lint` / `typecheck -w services/agents` | exit 0 / exit 0 |
| `npx prettier --check src test` (in `services/agents`) | all files formatted; vendored schemas byte-identical |
| `npm test -w services/agents` | exit 0; 51 test files, 504 tests passed (+28 from 476) |
| `npm test -w services/registry` | exit 0; 55 test files, 544 tests passed |
| `git diff -- services/registry` / `git diff --check` | empty / clean |

**New test files.** Counts are from the verbose reporter: 9 + 7 + 8 + 1 + 3 = 28.

| File | Tests | What they establish |
|---|---|---|
| `test/security/orderOwnership.test.ts` | 9 | Foreign and unknown negotiations give a byte-identical `-32001` / `NEGOTIATION_NOT_FOUND`, even with the foreign negotiation's correct correlation; 5 correlation mismatches on the caller's own negotiation give `-32602` / `ORDER_CORRELATION_MISMATCH`; every refusal leaves the order, task, duplicate, event and stock state unchanged; controls succeed |
| `test/integration/orderNotAgreed.test.ts` | 7 | `OFFERED`, `REJECTED` (declined), `REJECTED` (product not available), `CANCELED` and `EXPIRED` come from the real flow; `NO_AGREEMENT` and `FAILED` are test-data rows. Each → `TASK_STATE_REJECTED` / `REFUSED` / `NEGOTIATION_NOT_AGREED`, with no order, no `orderWindowEndsAt`, no stock change and one `ORDER_REFUSED` event |
| `test/integration/orderWindow.test.ts` | 8 | See the list below |
| `test/integration/agreedAt.test.ts` | 1 | Seller `AGREED` `updated_at` = buyer `OUTCOME.decidedAt` = `market_order.agreed_at`; the `NEGOTIATION_STATE_CHANGED` event lag is in [0, 1 s); `updated_at` is unchanged after placement, the expiry sweep and a catalog change; an UPDATE aborts |
| `test/integration/orderClientRefusals.test.ts` | 3 | `-32001` → `REFUSED NEGOTIATION_NOT_FOUND` (exit 0, `last_refusal_reason`); an `INSUFFICIENT_STOCK` refusal, then a restock and a new attempt → `PLACED`; a correlation mismatch → `FAILED` (exit 1), no order, stock unchanged |

`orderWindow.test.ts` establishes, with an exact store clock (D-046) driving the real handler:
- `agreedAt` is written with the store clock;
- `+24 h − 1 ms` → `PLACED`;
- exactly `+24 h`, `+24 h + 1 ms` and `+7 d` → `AGREEMENT_ORDER_WINDOW_EXPIRED`, with
  `orderWindowEndsAt`; the negotiation stays `AGREED` with the same `updated_at`; no order; stock
  unchanged; the stored response for that `messageId` is the refusal, and a replay is identical;
- refusals, the expiry sweep, `GetTask` and catalog changes never move `agreedAt`.

Through the harness:
- a buyer clock 2 days ahead → `PLACED`;
- a seller clock 25 h later → `REFUSED`, with stock unchanged.

**Test-count correction:** the US1 section first recorded 12 tests for `orderPlace.test.ts`. The
verbose run shows 11, so US1 added 11 + 10 + 2 = 23, matching the suite run.

## US3 — Duplicates, concurrency and OD-9 owner stock edits (T041–T048), 2026-12-12

| Command | Result |
|---|---|
| `npm run lint` / `typecheck -w services/agents` | exit 0 / exit 0 |
| `npx prettier --check src test` (in `services/agents`) | all files formatted; vendored schemas byte-identical |
| `npx redocly lint` on the amended Feature 002 owner OpenAPI | valid |
| `npm test -w services/agents` | exit 0; 54 test files, 537 tests passed (+33 from 504) |
| `npm test -w services/registry` | exit 0; 55 test files, 544 tests passed |
| `git diff -- services/registry` / `git diff --check` | empty / clean |
| Repetition | `orderConcurrency`, `catalogExpectedStock` and `orderIdempotency` run 3 more times: 33/33 each time |

**New test files.** Counts are from the verbose reporter.

| File | Tests | What they establish |
|---|---|---|
| `test/integration/orderIdempotency.test.ts` | 5 | See the list below |
| `test/integration/orderConcurrency.test.ts` | 20 | 20 runs, each with stock 10 and 12 genuine agreements (total 22) ordered in parallel. Every response is `PLACED` or `INSUFFICIENT_STOCK`; placed total ≤ 10; final stock = 10 − placed ≥ 0; every refused quantity exceeds final stock; `STOCK_DECREMENTED` count = placed count; the order rows match |
| `test/integration/catalogExpectedStock.test.ts` | 8 | See the list below |

`orderIdempotency.test.ts` establishes:
- 10 parallel identical sends → 1 order, 1 `STOCK_DECREMENTED`, 9 `DUPLICATE_MESSAGE_REPLAYED`,
  identical bodies;
- 10 parallel new `messageId`s → 1 `PLACED`, 9 `ALREADY_ORDERED` with the same order, 1 decrement;
- the same `messageId` with a different request → `-32602 MESSAGE_ID_REUSED`, state unchanged;
- a business refusal is stored and replayed, even after a restock; a new `messageId` is placed;
- activation, contract and correlation failures store nothing, and the corrected request with the
  same `messageId` is placed.

`catalogExpectedStock.test.ts` establishes OD-9 cases 1–7, each its own test except case 7:
1. a metadata-only update keeps stock (API and CLI);
2. a matching expected value is applied;
3. a missing expected value → 400 `EXPECTED_STOCK_REQUIRED`, CLI exit 2, nothing changed;
4. a stale value → 409 `STOCK_CHANGED` with `currentStockQuantity`, CLI exit 1;
5. a stale `put` on a removed product with metadata changes leaves the row, `removed_at` and events
   unchanged;
6. a re-add without stock keeps stock restored after a real order. The restoration is done with the
   repository's `restoreStock` until US7.
7. cross-process: a second process makes 41 compare-and-set owner edits, one deliberately stale,
   during 12 parallel orders of 3. All are serialized; final stock = 30 + applied − placed; at least
   one `STOCK_CHANGED`; never negative.

Plus the unchanged rules: a new product needs stock and refuses an expected value; stock and
expected-stock validation; an expected value without stock is refused.

**Feature 002 artifacts amended (OD-9, owner-approved):**
- `market-agent-owner.openapi.yaml`;
- `src/market/catalog/repository.ts` and `routes.ts`;
- `src/cli/catalogCommand.ts`;
- `test/integration/catalog.test.ts`: one raw re-add now carries `expectedStockQuantity`;
- `test/support/a2a.ts`: `putProduct` sends the current stock as the expected value.

The other Feature 002 tests pass unchanged.

## US4 — Product removed and insufficient stock (T049–T050), 2026-12-12

| Command | Result |
|---|---|
| `npm run lint` / `typecheck -w services/agents` | exit 0 / exit 0 |
| `npx prettier --check src test` (in `services/agents`) | all files formatted |
| `npm test -w services/agents` | exit 0; 55 test files, 543 tests passed (+6 from 537) |
| `npm test -w services/registry` | exit 0; 55 test files, 544 tests passed |
| `git diff -- services/registry` / `git diff --check` | empty / clean |
| API contracts | unchanged in this step (no redocly run needed) |

`test/integration/orderRefusals.test.ts` (6 tests, verbose count) establishes:
- **Removed with stock left** → `PRODUCT_REMOVED`; stock unchanged; the seller agreement row is
  unchanged; `STOCK_CHECKED` shows `productActive: false` with available and required; no
  `STOCK_DECREMENTED`; no order. Both agents recorded the request and the refusal (US4-AC4).
- **Re-added by the owner** without `--stock` and at a higher list price → placed at the agreed
  price and quantity; stock 6 → 4.
- **Stock below the quantity** (set with `--expected-stock`) → `INSUFFICIENT_STOCK`; nothing
  partially taken; still `AGREED`. A restock with `--expected-stock`, then a new attempt → placed.
- **Stock set to 0** → `INSUFFICIENT_STOCK`.
- **D-051, for both reasons:** the same `messageId` replays the original refusal after the cause is
  fixed; a new `messageId` is evaluated against current state and placed.

**Mutation check:** removing the removed-product check fails 2 of 6 tests; making the decrement
unconditional fails 3 of 6. Both were reverted, and the files are byte-identical to before.

**Production code:** none changed (test-only).

## US5 — Order status, reconciliation and owner listing (T051–T057), 2026-12-18

| Command | Result |
|---|---|
| Baseline re-run before US5 | agents 55 files / 543 tests; Registry 55 / 544. The first agents run failed 35 files only because Docker Desktop was not running (environment); it passed after Docker started. |
| `npm test -w services/agents` | exit 0; 58 test files, 577 tests passed |
| `npm test -w services/registry` | exit 0; 55 test files, 544 tests passed |
| `npx redocly lint …/market-agent-owner-orders.openapi.yaml` | valid, no warnings |

**New test files:**
- `test/integration/orderStatus.test.ts` (14);
- `test/integration/orderReconcile.test.ts` (4);
- `test/security/ownerOrders.test.ts` (16), which validates responses against the Feature 003 OpenAPI.

**Mutation checks:** three temporary mutations were each caught (4, 1 and 6 failures) and reverted
byte-identical.

## US6 — Order timeline (T058–T060), 2026-12-18

| Command | Result |
|---|---|
| `npm test -w services/agents` | exit 0; 59 test files, 598 tests passed |
| `npm test -w services/registry` | exit 0; 55 test files, 544 tests passed |

**Tests:**
- `test/integration/timeline.test.ts`, extended to 22 tests;
- `test/security/orderEvents.test.ts`, 8 tests.

The US6 report split these as 21 and 9. The verbose reporter shows 22 and 8; the total of 30 is
unchanged.

**Red first:** exactly 6 timeline tests failed before T060.

**Feature 002 timeline output:** pinned against output captured from the pre-T060 code. The table
differs only by the inserted ORDER ID column; the NDJSON output is byte-identical.

## US7 — Cancellation and Q-R1 (T061–T066), 2026-12-18

| Command | Result |
|---|---|
| `npm test -w services/agents` | exit 0; 62 test files, 646 tests passed |
| `npm test -w services/registry` | exit 0; 55 test files, 544 tests passed |

**New test files:**
- `test/integration/orderCancel.test.ts` (17 at US7);
- `test/integration/orderCancelConcurrency.test.ts` (25 runs);
- `test/integration/orderCancelRemoved.test.ts` (4);
- `test/contract/orderTasks.test.ts`, extended to 7.

`catalogExpectedStock` case 6 now runs through a real cancellation.

**Red first:** 47 failures before T065/T066.

**Mutation checks:**
- double restoration → 25/25 concurrency runs fail;
- reactivating the removed product → 4 Q-R1 tests fail;
- skipping the buyer-side dispute → 2 tests fail.

## Finalization (T067–T075), 2026-12-18

**Accepted clarifications applied first:**
1. **Disputed order cancellation.** contracts/cli.md now says what a "confirmed order ID" is: an
   order ID received in a validated seller answer and kept by the buyer. It is not a copy whose
   `request_state` is `CONFIRMED`. The Market Agent independently checks the buyer, negotiation
   ownership, the order ID and its own `PLACED` state; this is already covered by `orderCancel.test.ts`.
2. **Disputed cancellation.**
   - **Already implemented:** the contradictory answer closes the stored request (D-051), the
     dispute is durable (`request_state = DISPUTED` with `mismatch_json` and `ORDER_DISPUTED`), and
     `cancel_state` stays `REQUESTED`, never `CONFIRMED` or `REFUSED`.
   - **New:** owner-facing "Manual review required" output in `order cancel`, `order status` and
     `order list`.
   - **Regression test:** `orderCancel.test.ts` › "clarified 2026-12-18: a disputed cancellation is
     kept, never resent by status, and needs manual review". Two `status` runs send no CANCEL_ORDER and
     record no resend event; the request record is unchanged; exit 1 with "Manual review required".
   - **No change to:** schema, architecture or seller state.

**New tests in this phase:**

| File | Task | Tests | Establishes |
|---|---|---|---|
| `test/contract/orderMapping.test.ts` | T067 | 28 | See the list below |
| `test/integration/orderPrereqs.test.ts` | T068 | 6 | For `place`, `cancel` and `status`: a deactivated seller gives `COUNTERPART_NOT_ACTIVE` with `ACTIVE_CHECK_FAILED` (reason `NOT_ACTIVE`); an unavailable Registry gives `REGISTRY_UNAVAILABLE`. Each exits 1, the double receives no request (not even a card fetch), and nothing is recorded as sent |
| `test/integration/orderProcesses.test.ts` | T069 | 1 | The quickstart §2 walkthrough with the issuer, Market Agent and Personal Agent as real processes and every command as its own process: `catalog put`, `limits`, `negotiate`, `order place` / repeat / `status` / `cancel` / repeat / `place` after cancel / `list`, `orders list` (`--status`), `events export`, `timeline` (`--negotiation`, `--order`). Stock 5 → 3 → 5; the lifecycle order holds; every line is `LIVE` |
| `test/integration/orderCancel.test.ts` (+2) | clarification 2, SC-005 | 19 total | The disputed-cancellation regression; 10 parallel new `PLACE_ORDER` for a `CANCELED` order → all `ALREADY_ORDERED`, one order, one `STOCK_DECREMENTED`, stock unchanged |

`orderMapping.test.ts` establishes:
- all 10 §4 result rows, plus a `CANCELED`-order `ALREADY_ORDERED` row and a removed-product
  `CANCELED` row, on both layers: task state; result, reason and order presence; stock delta; stored
  and replayed;
- all 10 JSON-RPC §5 rows: code, reason and domain, with no state change and nothing stored. `-32008`
  and `-32602 ORDER_EXTENSION_NOT_ACTIVATED` are separate rows;
- the HTTP 401, 403 and 503 rows.

**Finding recorded by T067 (no code change).** `MESSAGE_ID_REUSED` on the order path carries
ErrorInfo domain `aen.negotiation`.
- **Why it is by design:** it is the shared Feature 002 duplicate-message rule, unchanged (research
  R-3, "unchanged"; `OrderErrorReason` excludes it; the contract audit accepts it).
- **What is missing:** a2a-order-mapping.md §5 does not name the domain for that row.

**Documentation (T070–T072):**
- **Feature 002 (T070):**
  - C-003 is annotated: amended for order operations only by D-052;
  - `agent-cards.md` shows the second extension entry (`required: false`, D-047) and the D-052
    live-card use;
  - Feature 002 `cli.md` `catalog put` references the OD-9 amendment.
- **READMEs (T071):** `services/agents/README.md` and the root `README.md` describe the `order` and
  `orders` commands, the `catalog put` amendment, `timeline --order`, and the truth labels: orders
  `LIVE`, never paid, fulfillment `SIMULATED`.
- **Roadmap (T072):** `TODO.md` gains two checked Feature 003 items, and the decision range becomes
  D-052. Payment, wallet, AP2, x402, MCP, settlement, Supplier Agent and fulfillment items stay
  unchecked. The `specs/README.md` Feature 003 row is updated.
- **Quickstart:** the status says implemented; the repeat-cancel expectation is corrected.

### T073 — final validation (from the repository root)

| Command | Result |
|---|---|
| `npm run lint -w services/agents` / `-w services/registry` | exit 0 / exit 0 |
| `npm run typecheck -w services/agents` / `-w services/registry` | exit 0 / exit 0 |
| `npm run format:check -w services/agents` / `-w services/registry` | exit 0 / exit 0 |
| `npm test -w services/agents` | exit 0; **65 test files, 683 tests passed** at finalization; superseded by the final run below (T001 baseline: 32 / 273) |
| `npm test -w services/registry` | exit 0; **55 test files, 544 tests passed** (T001 baseline: 55 / 544, identical) |
| `npx redocly lint` Feature 003 `market-agent-owner-orders.openapi.yaml` | valid |
| `npx redocly lint` Feature 002 `market-agent-owner.openapi.yaml` (OD-9 amended) | valid |
| `npx redocly lint` Feature 001 `openapi.yaml` | valid (unchanged) |
| `git diff --check` | clean |
| `git diff 801d709 -- services/registry` | empty: no Registry change |
| Vendored `order-v1.schema.json` vs `specs/003-order-management/contracts/` | byte-identical |

**Comparison with the T001 baseline.** Every Feature 001 test passes unchanged (544/544). Every
Feature 002 test passes. The Feature 002 test assertions that changed, each recorded in its phase
above:
- `events.test.ts`: the export key `orderId` (R-8);
- `cards.test.ts`: the order extension entry (D-047);
- `store.test.ts`: it counts the shipped migrations;
- `a2a.test.ts`: the owner-approved `-32602 NEGOTIATION_CONTRACT_INVALID` correction;
- `catalog.test.ts`: OD-9, T044;
- `timeline.test.ts`: the ORDER ID column, T058.

T073's wording originally named only T044 and T058. The other four were owner-approved, designed
amendments recorded in Phase 1–2; T073 was reworded (2026-12-18) to name them, so the task text and
this evidence now agree.

Feature 002 test-support changes add capabilities only; no existing helper behaviour changed:
- `a2a.ts`: OD-9 `putProduct`;
- `contractAudit.ts`;
- `harness.ts`: transaction observation;
- `openapi.ts`: the Feature 003 contracts directory;
- `storeChild.ts`: the `a2a-burst` operation.

### T074 — success criteria (from the finalization verbose run, 683/683; later counts are in the final section)

| SC | Evidence (file › test) | Observed |
|---|---|---|
| SC-001 | `orderPlace.test.ts` › "places exactly one order with the agreed terms; stock S − q; both sides record it within 10 s"; `orderProcesses.test.ts` › "product → agreement → order → …" (real processes) | pass. The in-process timing assertion is under 10 s. The process test asserts the outcome, not timing |
| SC-002 | `orderPlace.test.ts` › "uses the agreed price after the owner changes list and floor prices (US1-AC4)"; `orderRefusals.test.ts` (re-added at a higher list price, placed at the agreed price); `timeline.test.ts` › "SC-008: both agents record the same result …" (buyer and seller terms equal); `orderStatus.test.ts` › "FOUND: …" | pass |
| SC-003 | `orderNotAgreed.test.ts` (7); `orderOwnership.test.ts` (9); `orderWindow.test.ts` (8, including +24 h − 1 ms placed and exactly +24 h refused); `orderRefusals.test.ts` (removed product); `orderMapping.test.ts` rows 2, 3 and 6 | pass. Every refusal leaves no order and no stock change, and the negotiation stays `AGREED` |
| SC-004 | `orderConcurrency.test.ts` › "run 1–20 of 20" | 20/20 runs pass |
| SC-005 | `orderIdempotency.test.ts` › "10 parallel identical sends …" and "10 parallel distinct requests …" (`PLACED`); `orderCancel.test.ts` › "SC-005: 10 parallel new PLACE_ORDER requests for a CANCELED order …" | pass. One order and one decrement each time |
| SC-005a | `orderCancelConcurrency.test.ts` › "run 1–20 of 20" (10 sequential + 10 parallel, mixed messageIds) and "process run 1–5 of 5" (second OS process) | 20/20 and 5/5 pass. One `STOCK_RESTORED`, final stock S, a single winning messageId |
| SC-006 | `timeline.test.ts` › "SC-006: the order events follow the negotiation, in lifecycle order, merged across both agents" and "SC-008: both agents record the same result for a placed and for a refused request"; `orderProcesses.test.ts` (the lifecycle including cancellation) | pass |
| SC-007 | `orderEvents.test.ts` (8): every order event `LIVE`; no secret shapes in stores, WAL, exports, CLI output or logs; no event type, key or value implies paid, shipped or delivered (the fixed notice aside); statuses only `PLACED`, `CANCELED` and `NO_ORDER`. `orderContract.test.ts` refuses `PAID`, `SHIPPED`, `DELIVERED`, `HELD` and `CONFIRMED` | pass |
| SC-008 | `timeline.test.ts` › "the table has an ORDER ID column …", "--order keeps exactly the events …", "SC-008: …". From the timeline alone, the ORDER_PLACED summary carries the terms; ORDER_REFUSED carries the reason; STOCK_DECREMENTED and STOCK_RESTORED carry before and after; the negotiation and order IDs identify the agreement | content evidence: pass. **The "observer within 2 minutes" timing has not been measured with a human observer, and is not claimed as met** |

### T074 — quickstart scenarios

| # | Evidence (file › test) | Observed |
|---|---|---|
| Q1 | `orderPlace.test.ts` (11); `orderProcesses.test.ts` | pass |
| Q2 | `orderInput.test.ts` › FR-002 cases (10 total); `orderMapping.test.ts` › "schema violation: a commercial field"; `orderCancel.test.ts` › "correlation and contract are checked before any change" | pass |
| Q3 | `orderOwnership.test.ts` (9); `orderStatus.test.ts` › "US5-AC4 …"; `orderCancel.test.ts` › "US7-AC4 …" | pass |
| Q4 | `orderNotAgreed.test.ts` (7); `orderMapping.test.ts` row 2 | pass |
| Q5 | `orderWindow.test.ts` (8); `orderMapping.test.ts` row 3 | pass |
| Q6 | `agreedAt.test.ts` (1) | pass |
| Q7 | `orderRefusals.test.ts` (removed with stock left; re-added); `orderMapping.test.ts` row 6 | pass |
| Q8 | `orderRefusals.test.ts`; `orderPlace.test.ts` › "INSUFFICIENT_STOCK …"; `orderClientRefusals.test.ts` | pass |
| Q9 | `orderConcurrency.test.ts` | 20/20 |
| Q10 | `orderIdempotency.test.ts` (5); `orderCancel.test.ts` › "SC-005 …" | pass |
| Q11 | `orderCancel.test.ts` (19); `orderCancelConcurrency.test.ts` | 20/20 + 5/5 |
| Q12 | `orderCancelRemoved.test.ts` (4); `catalogExpectedStock.test.ts` case 6 (real cancellation); `orderMapping.test.ts` row 9 | pass |
| Q13 | `orderTasks.test.ts` › "CancelTask on the real order-creation task → -32002 …", "is always -32002 and changes nothing" | pass |
| Q14 | `orderTasks.test.ts` › "returns the stored task exactly", "another caller, or an unknown ID → uniform -32001" | pass |
| Q15 | `orderReconcile.test.ts` (4: seller stopped, processed-response-lost, refusal replay, bounds); `orderCancel.test.ts` › D-051 cancellation reconciliation (2) | pass |
| Q16 | `orderDispute.test.ts` (2); `orderStatus.test.ts` contradictions (4); `orderCancel.test.ts` disputed answers (3, including clarification 2) | pass |
| Q17 | `catalogExpectedStock.test.ts` › case 7 (cross-process owner edits during an order burst) | pass |
| Q18 | `ownerOrders.test.ts` (16) | pass |
| Q19 | `orderEvents.test.ts` (8); `events.test.ts` (unit); `timeline.test.ts` US6 | pass |
| Q20 | `migrationV2.test.ts` (14: cases a–f × both agents); the Feature 002 suite passes | pass |
| Q21 | `cards.test.ts` (7); `orderEnvelope.test.ts` (43); `orderPlace.test.ts` › "the order task: …"; `orderActivation.test.ts` (14) | pass |
| Q21a | `orderCardCheck.test.ts` (21, cases 1–9) | pass |
| Q22 | `orderPrereqs.test.ts` (6) | pass |

### T075 — scope and secret scans

- **Scope scan.** `rg -n -i "wallet|x402|ap2|mcp|settle|paid|shipped|delivered"` over all 99 files
  changed or added since `801d709` (`.agents/` and `AGENTS.md` excluded) gave 143 matches. Every one
  is one of these:
  - a negative statement ("not paid", "never paid", "outside Feature 003", "No order status … MAY
    represent");
  - an explicit refusal in a test (`PAID`, `SHIPPED`, `paymentStatus`, `shippedAt` rejected);
  - the CLI's `NOT_PAID` notice constant;
  - "shipped" in the software sense ("nothing is shipped", "shipped migrations");
  - unchanged roadmap or decision text: root `README.md` technology table and target-demo text, D-005
    and D-006, Feature 002 C-005. These describe future targets and follow the explicit "not
    implemented yet" statement.

  No match claims payment, settlement, wallet, AP2, x402, MCP or fulfillment functionality.
- **Secrets.**
  - `git status` shows no real `*.env` file, and none exists on disk outside `node_modules`.
    `services/agents/.gitignore` ignores `config/*.env`.
  - The config examples hold placeholders only (`<buyer-owner-registry-credential>`,
    `<market-owner-registry-credential>`).
  - The only secret-shaped strings in changed files are pre-existing Feature 002 test fixtures (a
    fake JWT and PEM in `events.test.ts`, present at `801d709`) that exercise the secret-rejection
    rule, and a literal invalid credential in `ownerOrders.test.ts`.
  - `orderEvents.test.ts` and `secrets.test.ts` sweep the stores, WAL files, exports, CLI output and
    logs at run time: pass.
- **Traceability.**
  - Every Feature 003 FR in spec.md (47 of them; FR-015a and FR-027b are Feature 002 references) is
    in the tasks.md requirement-traceability table.
  - All 69 `SA/test` and `SA/src` paths named in tasks.md exist.
  - T001–T075 are all checked.

### Review resolution (2026-12-18): cancellation classification and place-answer disputes

Owner-requested, narrowly scoped changes after the finalization review. Decision reference: D-051
"Cancellation observation classification"; spec Clarifications; `contracts/cli.md` `cancel`.

- **Buyer-side `FAILED` state** (`buyer_order.cancel_state`; the seller's statuses stay `PLACED` and
  `CANCELED`). Mapping, each proven in `test/integration/orderCancel.test.ts` ("cancellation error
  classification …"):

  | Seller outcome | `cancel_state` | Event |
  |---|---|---|
  | `CANCELED`, `ALREADY_CANCELED` | `CONFIRMED` | `ORDER_CANCELED` |
  | `-32001 ORDER_NOT_FOUND` | `REFUSED` | `ORDER_REFUSED` |
  | HTTP 401, 403, 503 | `FAILED` | `ORDER_REQUEST_FAILED` |
  | other definitive JSON-RPC error (`-32602`, `-32001 NEGOTIATION_NOT_FOUND`) | `FAILED` | `ORDER_REQUEST_FAILED` |
  | no valid response (HTTP 500 / lost) | `REQUESTED`, same messageId and body, resent by `order status` | `ORDER_REQUEST_UNCONFIRMED` |
  | contradictory result | `REQUESTED` + `request_state DISPUTED` | `ORDER_DISPUTED` |

  A `FAILED` request is closed: `order status` sends no CANCEL_ORDER (checked by counting seller POSTs);
  an explicit retry uses a new messageId (two distinct IDs stored) and ends `CONFIRMED`.
- **Migration v2 (unmerged), no v3:** `cancel_state` CHECK gained `FAILED` (Personal `schema.ts`) and
  `EVENT_TYPES` gained `ORDER_REQUEST_FAILED` (so the rebuilt `agent_event` CHECK includes it).
  Feature 002 rows and guarantees are unchanged (store, migration and event tests pass).
- **Place-answer disputes** (`test/integration/orderPlaceDispute.test.ts`, 3 tests, through
  `order status` reconciliation with a seeded unconfirmed PLACE_ORDER): another order ID than the one
  held → `DISPUTED`; PLACED reported after a confirmed cancellation → `DISPUTED`; ID, terms and
  cancellation data preserved; no `ORDER_CONFIRMED` added; the local "new PLACE_ORDER" guard is
  unchanged (`ALREADY_ORDERED` / `ORDER_DISPUTED`). Mutation check: disabling the new guard fails
  2 of the 3 tests.
- **Defect found by those tests and fixed:** on a `DISPUTED` copy a later consistent answer
  overwrote `agreed_at`, `placed_at` and `canceled_at`. These now keep their existing values while
  disputed (`recordObservedOrder`).
- **Results:** agents 66 files / 695 tests pass; lint, typecheck, format and `git diff --check`
  clean. The Registry suite (55 / 544) is unaffected: no Registry or shared-with-Registry code changed
  (`git diff 801d709 -- services/registry` is empty). No OpenAPI contract changed.
- **`PLACE_ORDER` classification (follow-up, same day):** see the next section.

### Review resolution (2026-12-18): PLACE_ORDER classification

- **Why the schema change:** `buyer_order.request_state` had no `FAILED` value (its CHECK allowed
  `REQUESTED`, `CONFIRMED`, `REFUSED`, `DISPUTED`), so a technical failure could only be stored as
  `REFUSED`. `FAILED` was added to that CHECK in the unmerged v2 (no v3). `ORDER_REQUEST_FAILED` is
  reused; no new event type.
- **Mapping** (`test/integration/orderPlaceClassification.test.ts`, 8 tests; business refusals stay in
  `orderRefusals.test.ts`):

  | Seller outcome | `request_state` | Event |
  |---|---|---|
  | stored business refusal, `-32001 NEGOTIATION_NOT_FOUND` | `REFUSED` | `ORDER_REFUSED` (`refusal: true`) |
  | HTTP 401, 403, 503; other JSON-RPC errors | `FAILED` | `ORDER_REQUEST_FAILED` |
  | lost or invalid response | `REQUESTED`, reconciled by `order status` (same messageId and body) | `ORDER_REQUEST_UNCONFIRMED` |
  | contradictory response | `DISPUTED`, copy not overwritten | `ORDER_DISPUTED` |

  No technical error produces `ORDER_REFUSED`; a `FAILED` request is not resent by `order status`,
  and an explicit new `place` uses a new messageId and ends `CONFIRMED`.
- **Own Feature 003 test amended:** `orderClientRefusals.test.ts` › "a correlation mismatch is a failure,
  not a refusal" now expects `request_state FAILED` (it expected `REFUSED`, contradicting its own title).

### Final pre-commit audit (2026-12-18)

- **Final results:** agents **67 files / 703 tests pass** (the 65/683 and 66/695 figures above are
  superseded intermediate runs); lint, typecheck, format and `git diff --check` clean. Registry
  **55 / 544** from the finalization run remains valid: `git diff 801d709 -- services/registry` is empty
  and no shared Registry dependency changed.
- **Defect found by the audit and fixed:** on `PLACE_ORDER`, an answer naming the same order ID with
  other terms was written to the copy (`recordObservedOrder`) before the dispute was recorded. A
  contradiction no longer overwrites an order the buyer already holds. Regression test:
  `orderPlaceDispute.test.ts` › "the same order ID with other terms …" (mutation check: fails without
  the guard).
- **T073 exception list (exact):** the six owner-approved Feature 002 test amendments, which are the
  only tracked Feature 002 test files that differ from `801d709`: `catalog.test.ts` (T044),
  `timeline.test.ts` (T058), `events.test.ts`, `cards.test.ts`, `store.test.ts`, `a2a.test.ts`.
  Test-support files (`a2a.ts`, `contractAudit.ts`, `harness.ts`, `openapi.ts`, `storeChild.ts`) only
  gain capabilities.
- **Inventory:** branch `feature/003-order-management`, HEAD `801d709334d60ba01c1a97c3de0018af71b5e5f7`,
  nothing staged; all 75 tasks checked; every `SA/` path named in `tasks.md` exists.
