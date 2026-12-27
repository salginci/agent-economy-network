# Tasks: Agent-to-Agent Payments

**Input**: [spec](spec.md), [plan](plan.md), [data model](data-model.md), [contract](contracts/payment-extension.md), [lifecycle](payment-lifecycle.md). T001 to T020, T022 and T023 are done (2026-12-27); T021 is not started. Size: S, M, L. Tests are written with each task and must fail first where they cover a refusal or a race.

## Phase 1: Setup

- [X] T001 Create the payments workspace (S)
  - **Objective**: An empty, checked package that CI runs. **Traces**: FR-023
  - **Files**: `packages/payments/{package.json,tsconfig.json,eslint.config.js,.prettierrc,src/index.ts}, package-lock.json, .github/workflows/ci.yml`
  - **Depends on**: —
  - **Accept when**: `viem` pinned exactly and imports on Node 26.13.1; typecheck, lint, format, licence checks pass
  - **Tests**: Smoke test: sign typed data with an ephemeral key
  - **External access**: npm registry only

## Phase 2: Payment domain (local)

- [X] T002 Fix network, token and amounts (S)
  - **Objective**: Constants and guard that no configuration can widen. **Traces**: FR-018, FR-022
  - **Files**: `packages/payments/src/{network,amounts}.ts`
  - **Depends on**: T001
  - **Accept when**: Only `eip155:84532` and its USDC pass; `atomic = cents × 10000`; non-integer, negative or out-of-range amounts refused
  - **Tests**: Unit: mainnet ID, other token, wrong RPC chain ID, amount edges
  - **External access**: None

- [X] T003 Build the authorization and local signer (M)
  - **Objective**: Nonce, lifetime, EIP-712 data and a signer port with a local-key implementation. **Traces**: FR-001, FR-008, FR-010, FR-019
  - **Files**: `packages/payments/src/{authorization,signer}.ts`
  - **Depends on**: T002
  - **Accept when**: Nonce as in data-model (changes with payer or order); `validAfter` 0; `validBefore = placedAt + 900`; refuses outside the 60 s to 16 min window; signed data uses built-in domain values only, never the seller's `extra`; key file owner-only, not a link, never printed; no code path creates a key implicitly
  - **Tests**: Unit: fixed vectors, signature recovers to payer, window edges, file-mode refusals, ephemeral keys only
  - **External access**: None

- [X] T004 Persist payments, states and events (M)
  - **Objective**: One durable, audited record per order. **Traces**: FR-007, FR-008, FR-009, FR-016, FR-021
  - **Files**: `packages/payments/src/{store,states,events}.ts`
  - **Depends on**: T002
  - **Accept when**: `node:sqlite`, owner-only; unique `orderId`; only the transitions in the data-model table; the order gate is stored here; each appends one event in the same transaction; authorization removed once final; events carry no signature or payload
  - **Tests**: Unit: illegal transitions, duplicate order, restart, two connections, redaction
  - **External access**: None

- [X] T005 [US2] Enforce owner policy, limits and allowlist (M)
  - **Objective**: Refuse before anything is signed. **Traces**: FR-002 to FR-006, FR-024, FR-026
  - **Files**: `packages/payments/src/policy.ts`
  - **Depends on**: T004
  - **Accept when**: Per-payment ≤ 5 USDC and rolling 24 h ≤ 10 USDC, owner may only lower; wallet balance over 20 USDC refuses; payee is an exact (Agent ID, address) pair; missing or unreadable policy or balance refuses; check and reservation in one transaction; a `precheck(seller, amount)` without reservation for use before ordering; no write path to the policy; the wallet balance is read through an interface that T010 implements
  - **Tests**: Unit: every refusal, two concurrent reservations at the limit, outstanding and settled amounts, 24 h edge
  - **External access**: None

## Phase 3: Message contract and SDK (local)

- [X] T006 Define the `aen.payment` v1 contract (M)
  - **Objective**: Types and strict schema as in the contract file. **Traces**: FR-007, FR-015
  - **Files**: `packages/agent-sdk/src/payment/{contract.ts,payment-v1.schema.json}, src/index.ts`
  - **Depends on**: T001
  - **Accept when**: Every request and result validates; unknown fields fail; `order-v1` files unchanged; SDK has no new dependency; the built SDK contains the schema (`sdk-consumer-check`)
  - **Tests**: Schema tests; `git diff` of `src/order` empty
  - **External access**: None

- [X] T007 Dispatch payments in the seller and card (M)
  - **Objective**: Optional capability that old buyers ignore. **Traces**: FR-023
  - **Files**: `packages/agent-sdk/src/{seller.ts,card.ts}, src/a2a/{envelope,messages}.ts`
  - **Depends on**: T006
  - **Accept when**: Activation checked like orders; no handler → unsupported; extension `required: false`; agents without payment behave identically; default cards byte-identical
  - **Tests**: Receiver tests with signed requests; existing SDK, buyer and seller tests pass
  - **External access**: None

- [X] T008 Add the buyer payment call (M)
  - **Objective**: Send payment messages from stored identifiers. **Traces**: FR-011
  - **Files**: `packages/agent-sdk/src/{buyer.ts,selection.ts}`
  - **Depends on**: T006
  - **Accept when**: Works without a live `Session`; live card check requires the payment extension; every retry has a new `messageId`; response correlated to the order
  - **Tests**: Unit and fake-seller tests: lost answer, 429, foreign order ID, extension missing
  - **External access**: None

## Phase 4: Chain and facilitator adapters (simulated)

- [X] T009 Write the local fake chain and facilitator (M)
  - **Objective**: One loopback server to test the real adapters against. **Traces**: FR-020
  - **Files**: `packages/payments/src/fake/chainServer.ts`
  - **Depends on**: T003
  - **Accept when**: RPC subset (chain ID, blocks with timestamps, receipt, logs with range limit, `authorizationState`, `balanceOf`) and `/verify`, `/settle`; enforces signature, strict time window, one use per nonce; scriptable: pending, revert, drop, timeout, lie; binds loopback only
  - **Tests**: Unit: each token rule from research
  - **External access**: None

- [X] T010 [US1] Read the chain and verify settlement (M)
  - **Objective**: The only source of `SETTLED` and of "unusable". **Traces**: FR-012, FR-013, FR-014, FR-025
  - **Files**: `packages/payments/src/{chain,verify}.ts`
  - **Depends on**: T002, T009
  - **Accept when**: Requires both logs from USDC at 25 blocks' depth; reads the nonce at that block; a used nonce with no transfer found is unknown, a canceled one unusable; finds a transaction by nonce with log queries ≤ 200 blocks (the first range, then the one block found by halving on `authorizationState`); "unusable" only from a confirmed block ≥ `validBefore` with nonce unused or canceled; an RPC error is never a negative answer
  - **Tests**: Against the fake: each mismatched field, shallow block, chunk boundaries, RPC failure, wrong chain
  - **External access**: None

- [X] T011 Write the x402 facilitator client (S)
  - **Objective**: `verify` and `settle` over HTTP. **Traces**: FR-012
  - **Files**: `packages/payments/src/facilitator.ts`
  - **Depends on**: T003, T009
  - **Accept when**: Request body as verified in research; strict response parsing; timeout, bad JSON and `settlement_pending` become `UNKNOWN`; HTTPS except loopback; no redirects; payload never logged
  - **Tests**: Against the fake; a recorded body shape checked against the x402 v2 field list
  - **External access**: None

## Phase 5: Buyer and seller flows (simulated)

- [X] T012 [US1] Implement the buyer flow (M)
  - **Objective**: Terms → check → reserve → sign → submit → verify. **Traces**: FR-005, FR-009, FR-011, FR-013, FR-026, FR-027
  - **Files**: `packages/payments/src/buyerPayments.ts`
  - **Depends on**: T003, T004, T005, T008, T010
  - **Accept when**: Amount from the buyer's own order; record precedes signature; at most one signature per order, even after a crash; signature stored before sending; chain asked before any resend; polls `GET_PAYMENT` at most once a second for at most 60 s, then leaves it to resume; `SETTLED` and limit release only from its own chain proof
  - **Tests**: Unit with fakes: terms mismatches, crash after each step (including between reservation and storing the signature: no second signature), second run signs nothing, polling bounded, `429` retried
  - **External access**: None

- [X] T013 [US1] Implement the seller flow and order gate (L)
  - **Objective**: Accept one authorization, submit it, verify. **Traces**: FR-008, FR-012, FR-016
  - **Files**: `packages/payments/src/sellerPayments.ts`
  - **Depends on**: T004, T007, T010, T011
  - **Accept when**: Gate `OPEN` → `PAYMENT_HELD` or `CANCELED` atomically; every field, the recomputed nonce and the signature checked **before** the gate; answers `PENDING` at once and settles in the background; record before facilitator call; no submit within 30 s of expiry, after cancel, or for an order it no longer knows; identical resubmission returns the state, and calls the facilitator again only from `FAILED`; never from `UNKNOWN`; different authorization refused; only the order's buyer
  - **Tests**: Unit and concurrency: submit against cancel both orders, double submit, each wrong field leaves the gate `OPEN`, other caller, slow facilitator, restart before and after acceptance
  - **External access**: None

## Phase 6: Order integration, first demonstration (simulated)

- [X] T014 [US1] Wire payments into the assistant (L)
  - **Objective**: Order, then pay, in both roles. **Traces**: FR-007, FR-014, FR-015, FR-016, FR-020, FR-022, FR-026, FR-027
  - **Files**: `examples/personal-assistant/{agent.ts,buy.ts,shop.ts,payments.ts,items.pay-shop.json,items.pay-buyer.json,.env.example}`
  - **Depends on**: T012, T013
  - **Accept when**: Pays only if configured and advertised; all demo prices 1.00 to 5.00, with tags of their own so another shop is not selected; `CANCEL_ORDER` goes through the gate and answers `-32004` when a payment is held; no order is placed when the precheck refuses; `buy --cancel` cancels without paying; a cancel never claims to revoke; busy answers are retried; output shows order notice and payment status separately, never "delivered"; without payment settings behaviour is unchanged
  - **Tests**: Existing 49 tests unchanged; new unit tests for both roles
  - **External access**: None

- [X] T015 [US1] Prove the simulated happy path (**M1**) (M)
  - **Objective**: Two signed agents over loopback. **Traces**: AC-02 (simulated), AC-07
  - **Files**: `examples/e2e/test/payment.test.ts`
  - **Depends on**: T009, T014
  - **Accept when**: Discovery, negotiation, order, payment; both records `SETTLED` with one transaction for the agreed total; labelled `SIMULATED`; audit joins order and negotiation
  - **Tests**: This is the test
  - **External access**: None (local Registry)

## Phase 7: Expiry, cancellation, retries (simulated)

- [X] T016 [US3] Expiry, cancellation and stock release (M)
  - **Objective**: Never release what can still be paid. **Traces**: FR-016, FR-017, FR-025, FR-027
  - **Files**: `examples/personal-assistant/shop.ts, packages/payments/src/sellerPayments.ts`
  - **Depends on**: T014
  - **Accept when**: Release rule of the lifecycle document, run on a timer and before each request; stock returned once; canceled unpaid negotiations may be dropped
  - **Tests**: Controlled clock and fake chain: every release and hold case, late submit, submit that lost to a cancel then executed by a dishonest seller (buyer records `SETTLED`), revocation on chain before and after execution, old buyer expiring, RPC down holds
  - **External access**: None

- [X] T017 [US3] Retry, timeout and reconciliation (L)
  - **Objective**: Both sides converge after any interruption. **Traces**: FR-009, FR-011, FR-025
  - **Files**: packages/payments/src/{buyerPayments,sellerPayments,reconcile}.ts, examples/personal-assistant/agent.ts (`payments status|resume`)
  - **Depends on**: T016
  - **Accept when**: Unsettled records reconciled at start and on request; `UNKNOWN` resolved only from chain; resend is the stored payload; only the transitions in the data-model table; reverted may resend, unknown and expired never at the seller; limit released only when proven
  - **Tests**: Fault matrix with the fake: lost answer, facilitator timeout, pending, revert, drop, late settle, canceled nonce, failure claimed without proof, restart of each side
  - **External access**: None

## Phase 8: Acceptance and documentation (simulated)

- [X] T018 [US3] End-to-end failure suite and check script (L)
  - **Objective**: Evidence for the offline criteria. **Traces**: AC-03 to AC-06, AC-08 to AC-10
  - **Files**: `examples/e2e/test/paymentFailures.test.ts, scripts/payment-check.sh, .github/workflows/ci.yml`
  - **Depends on**: T016, T017
  - **Accept when**: Each criterion has a named test; log and secret scan of a run is clean; existing buyer pays nothing and its order expires; `order-v1` unchanged
  - **Tests**: The suite; repeated 5 times without flakes
  - **External access**: None

- [X] T019 Document the simulated demo and risks (S)
  - **Objective**: A reader can run it and knows what it is not. **Traces**: FR-020
  - **Files**: `examples/personal-assistant/README.md, docs/security/THREAT_MODEL.md, README.md, specs/009-agent-payments/{quickstart.md,checklists/acceptance.md}`
  - **Depends on**: T018
  - **Accept when**: README commands run as written in a clean clone; truth labels and accepted risks stated; evidence recorded
  - **Tests**: Scripted run of the commands
  - **External access**: None

## Phase 9: Testnet (approval required)

- [X] T020 Prepare testnet configuration and preflight (S)
  - **Objective**: Everything ready without signing. **Traces**: FR-004, FR-018, AC-05
  - **Files**: `examples/personal-assistant/{payments.ts,.env.example,README.md}, scripts/payment-preflight.sh`
  - **Depends on**: T011, T019
  - **Accept when**: Preflight checks chain ID, token name, version, decimals, facilitator `supported` and policy, and signs nothing; an explicit key-creation command that says it creates a wallet
  - **Tests**: Against the fake; one read-only run against public endpoints
  - **External access**: Read-only testnet

- [X] T022 Refuse a second purchase while a payment is unresolved (S)
  - **Objective**: No double payment by buying again. **Traces**: FR-028
  - **Files**: `packages/payments/src/{policy,reconcile}.ts`, `examples/personal-assistant/{agent,buy}.ts`
  - **Depends on**: T017
  - **Accept when**: Same pair refused and never signed twice; other products and sellers allowed; lifted only by chain proof; holds after a restart
  - **Tests**: `duplicatePurchase.test.ts`, `policy.test.ts`, `payment.test.ts`
  - **External access**: None

- [X] T023 Check the token before signing or submitting (M)
  - **Objective**: Fail closed if the token is not the reviewed code. **Traces**: FR-029
  - **Files**: `packages/payments/src/{token,chain,buyerPayments,sellerPayments}.ts`, `examples/personal-assistant/{payments,facilitatorProbe,testnetCheck}.ts`
  - **Depends on**: T020
  - **Accept when**: A changed address or code, another chain or a failed read leads to no signature and no facilitator call, on buy, resume and serve
  - **Tests**: `tokenGuard.test.ts`, end-to-end `payment.test.ts`, against the fake chain
  - **External access**: None

- [ ] T021 [US1] Run the testnet demonstration (**M3**) (S)
  - **Objective**: Real test-USDC evidence. **Traces**: AC-01 to AC-07
  - **Files**: `specs/009-agent-payments/checklists/acceptance.md`
  - **Depends on**: T020, T022, T023 and **explicit owner approval**
  - **Accept when**: Owner creates and funds the wallet (≤ 20 USDC) by hand; facilitator accepts nonce and lifetime; transaction verified by both; hashes and labels recorded; on refusal, stop and report
  - **Tests**: Manual, not in CI
  - **External access**: **Testnet, faucet, facilitator**

## Parallel work

T002 then T003 and T004 · T006 to T008 beside T003 to T011 · T012 beside T013.

## Coverage of the owner's areas

| Area | Tasks |
|---|---|
| Domain model and persistence | T002, T004 |
| Limits and owner authorization | T005 |
| Seller address allowlist | T005, T012 |
| Intent and authorization | T003, T012 |
| A2A contract and SDK | T006 to T008 |
| x402 adapter | T011 |
| Settlement verification | T010 |
| Order integration | T013, T014 |
| Expiry, cancellation, stock | T016 |
| Retry, timeout, idempotency | T017 |
| Simulated end-to-end tests | T015, T018 |
| Testnet demonstration | T020, T021 |
