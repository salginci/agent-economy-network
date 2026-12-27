# Tasks: Multi-Capability Personal Assistant (Phase 1)

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md),
[contracts/](contracts/), [quickstart.md](quickstart.md). Tests are required (constitution X).
**Status**: implemented on `feature/008-multi-capability-assistant`; evidence in [checklists/acceptance.md](checklists/acceptance.md).
Beyond the list: the buyer retries a busy seller (research.md R8), and `test/buy.test.ts`.

"PA" means `examples/personal-assistant`. New source files carry the SPDX header (`scripts/license-check.sh`).

## Phase 1: Setup

- [x] T001 Record D-071 (skill identifier `commerce-negotiation`, additive; the old one stays; same negotiation and order extensions) in `docs/decisions/ARCHITECTURE_DECISIONS.md`
- [x] T002 Create the workspace `examples/personal-assistant` (`package.json`, `tsconfig.json`, `eslint.config.js`, `.env.example`, `README.md` stub) following `examples/seller-agent`, and update `package-lock.json`

## Phase 2: Foundational (blocks all stories)

- [x] T003 Add failing SDK tests in `packages/agent-sdk/test/commerceSkill.test.ts` for every row of the behaviour table in `contracts/sdk-changes.md`, including byte-identical default card output (FR-006, FR-007)
- [x] T004 Implement `contracts/sdk-changes.md` in `packages/agent-sdk/src/negotiation/contract.ts`, `card.ts`, `selection.ts`, `identity.ts`
- [x] T005 [P] Document the second identifier in `docs/protocol/AEN_A2A_PROTOCOL.md` and add a D-071 note to `specs/002-a2a-agent-interaction-negotiation/contracts/negotiation-extension.md`
- [x] T006 Turn the research probe into `examples/e2e/test/assistant.test.ts`: one agent registered once buys and sells, concurrently too, and never selects itself, using the existing seller handlers (FR-001, FR-002, FR-008; research.md R1)
- [x] T007 [P] Write failing tests in `examples/personal-assistant/test/items.test.ts`, then implement `items.ts`, enforcing the rules in `data-model.md` for `ForSaleItem.productId`, `ForSaleItem.name`, `ForSaleItem.unit`, `ForSaleItem.tag`, `ForSaleItem.listCents`, `ForSaleItem.floorCents`, `ForSaleItem.stock`, `WantedItem.productId`, `WantedItem.tag`, `WantedItem.quantity`, `WantedItem.targetCents`, `WantedItem.maxCents` (FR-010, FR-016)
- [x] T008 [P] Write failing tests in `examples/personal-assistant/test/limits.test.ts`, then implement `limits.ts` for every row of `data-model.md` "Limit checks", at and one cent beyond `ForSaleItem.floorCents` and `WantedItem.maxCents` (FR-013, FR-014)
- [x] T009 Implement `examples/personal-assistant/card.ts` (skills per `data-model.md` "Capabilities derived from the file") with a test in `test/card.test.ts` (FR-004, FR-005, FR-009)
- [x] T010 Write failing tests in `examples/personal-assistant/test/shop.test.ts`: the seller rules of `data-model.md`, floor, final third counter, one order per unit of stock, two buyers and one item, cancel restores stock, resent message has one effect, expired offer, late order, another caller sees nothing (FR-011, FR-012, FR-014)
- [x] T011 Implement `examples/personal-assistant/shop.ts` and `messages.ts` to pass T010, checking limits before each offer, agreement and order confirmation and reporting each decision (FR-015, FR-017, FR-019)
- [x] T012 Implement `examples/personal-assistant/agent.ts`: lifecycle commands and `serve` per `contracts/cli.md`, with the `SIMULATED` labels (FR-018)

## Phase 3: US1 The assistant buys (P1)

**Independent test**: with a shop configuration serving, `buy` places an order within the maximum.

- [x] T013 [US1] Implement `examples/personal-assistant/buy.ts`: select by `commerce-negotiation` and the item's tag; bargain by `data-model.md` "Bargaining rules"; check limits immediately before `counter`, `accept`, `placeOrder`; resend once on an unconfirmed order; print status; `--cancel`; one labelled line per step (FR-003, FR-013, FR-015, FR-017, FR-018, FR-019)
- [x] T014 [US1] Add `items.json`, `items.shop.json`, `items.purchaser.json` in `examples/personal-assistant/` (tags `laptops-new`, `laptops-used`; research.md R6) and add scenario A as separate processes to `examples/e2e/test/assistant.test.ts`

## Phase 4: US2 The assistant sells (P1)

**Independent test**: a purchaser configuration orders the item; the order names the assistant as seller.

- [x] T015 [US2] Add scenario B to `examples/e2e/test/assistant.test.ts`, with `serve` and `buy` sharing one data directory; assert the same Agent ID and key ID, exactly one order for two purchasers, and `SIMULATED` in the output (SC-002, SC-004)

## Phase 5: US3 Limits hold (P1)

**Independent test**: unsatisfiable limits commit nothing.

- [x] T016 [US3] Add to `examples/e2e/test/assistant.test.ts`: shop floor above the maximum, purchaser maximum below the floor, missing items file; no order exists and the message names item, price and limit (SC-003, FR-017)

## Phase 6: US4 Existing examples unchanged (P1)

- [x] T017 [US4] Run the existing suites and `scripts/quickstart-check.sh`, `byoa-check.sh`, `sdk-consumer-check.sh` without changing what they assert (FR-007, SC-005)

## Phase 7: Polish

- [x] T018 Add `scripts/assistant-check.sh` running `quickstart.md` on a disposable local network (SC-001)
- [x] T019 [P] Add the new workspace and check to `.github/workflows/ci.yml` and `scripts/linux/run.sh`
- [x] T020 [P] Finish `examples/personal-assistant/README.md` with commands and demo limits: fixed items, agreed product IDs, in-memory state, no later status command, simulated goods, local only (FR-018)
- [x] T021 Record evidence per requirement in `specs/008-multi-capability-assistant/checklists/acceptance.md` and update `specs/README.md`

## Dependencies

T001 → T004. T002 → T007–T012. T003 → T004 → T006, T009, T011, T013.
T007, T008 → T010 → T011 → T012 → T013 → T014 → T015 → T016. T017 can run any time after T004.
Parallel: T005, T007, T008; T019, T020.

## Delivery

First demonstrable slice: T001–T006 (one identity buying and selling, in a test). Then US1, US2, US3.
The seller logic is foundational, because the shop that US1 buys from runs it.
