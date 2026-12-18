# Quickstart and Validation Guide: Order Management (Feature 003)

**Status:** implemented (2026-12-18, branch `feature/003-order-management`). The `order` and `orders`
commands, the order extension and migration v2 exist, as defined in [contracts/cli.md](contracts/cli.md)
and [data-model.md](data-model.md).
- **§2 walkthrough:** run end to end with real processes by
  `services/agents/test/integration/orderProcesses.test.ts`.
- **§3 scenarios:** each mapped to its tests in
  [checklists/evidence.md](checklists/evidence.md).

## 1. Prerequisites

- The Feature 002 quickstart environment:
  - Node.js 26.13.1;
  - `npm ci` at the repository root;
  - Docker for the Registry's Testcontainers PostgreSQL in tests;
  - the Registry, token issuer, Market Agent and Personal Agent, each with its own `--config` file
    (D-043).
- Both agents registered and ACTIVE in the Registry. Development uses the guarded local/test profile,
  `http://localhost` and Simulated DNS, all labelled development-only.
- **No sample data.** The seller's owner enters real products with `catalog put`. Automated tests use
  test-only data that is never presented as real.

## 2. Manual walkthrough

1. **Seller's owner adds a product:** `npm run catalog -- --config <catalog file> put <productId> …
   --stock <n>`.
2. **Buyer's owner sets limits and negotiates to `AGREED`** (Feature 002): `limits set …` and
   `negotiate --product <productId> --quantity <q>`. Note the negotiation ID.
3. **Place the order:** `npm run order -- --config <personal file> place <negotiationId>`.
   - Expected: `PLACED`, the agreed terms, the order-window end (`agreedAt` + 24 h), and the "not
     paid" notice.
   - `catalog list` shows stock reduced by exactly `q`.
4. **Repeat the place:** expected `ALREADY_ORDERED`, refused locally. Stock is unchanged.
5. **Check the status:** `order status <negotiationId>`. Expected `PLACED`, from the Market Agent.
6. **Cancel:** `order cancel <negotiationId>`.
   - Expected `CANCELED`; `catalog list` shows stock restored by `q`.
   - Repeat it: reported again as already canceled (exit 0, the seller is not contacted), with stock
     unchanged.
7. **Place again after cancelling:** expected `ALREADY_ORDERED`. A cancelled order is never replaced
   (OD-2, OD-3).
8. **Seller view:** `npm run orders -- --config <catalog file> list` shows the order as `CANCELED`.
9. **Timeline:** export each agent's events with `npm run events -- --config <…> export`, then run
   `npm run timeline -- <market.ndjson> <personal.ndjson> --negotiation <id>`.
   - Expected: the negotiation events, then the order events in order:
     - `ORDER_REQUESTED`;
     - `STOCK_CHECKED`;
     - `ORDER_PLACED` and `STOCK_DECREMENTED`;
     - `ORDER_CONFIRMED`;
     - `ORDER_CANCELED` and `STOCK_RESTORED`.

     Every line is `LIVE`, and nothing says paid, shipped or delivered.

## 3. Scenario → requirement → test level

| # | Scenario | Spec | Test level |
|---|---|---|---|
| 1 | Place from an `AGREED` negotiation; terms equal the agreement after a catalog price change; stock −q once | US1, FR-005–FR-008, SC-001, SC-002 | integration, contract |
| 2 | Request carrying product, quantity or price → `ORDER_CONTRACT_INVALID`, no state | FR-002, US1-AC3 | contract, security |
| 3 | Unknown or another buyer's negotiation → uniform `-32001` | US2-AC2, FR-017 | security |
| 4 | Not `AGREED` (each other outcome, and still open) → `NEGOTIATION_NOT_AGREED` | US2-AC1 | integration |
| 5 | Window: just before `agreedAt` + 24 h placed; at or after it `AGREEMENT_ORDER_WINDOW_EXPIRED`; negotiation still `AGREED`; allowance not consumed (test clock, D-046) | US2-AC4/5, FR-009a, OD-5 | integration |
| 6 | `agreedAt` equals the seller's `AGREED` `updated_at` and the buyer's `OUTCOME.decidedAt`; the `NEGOTIATION_STATE_CHANGED` (`to: AGREED`) event is within 1 s | R-4 | integration |
| 7 | Product removed (even with stock left) → `PRODUCT_REMOVED`; re-added → placeable at agreed terms | US4-AC1/5, OD-8, A-7 | integration |
| 8 | Insufficient stock → `INSUFFICIENT_STOCK`, no partial order, retry after restock succeeds | US4-AC2/3, OD-1, OD-3 | integration |
| 9 | Parallel placements over stock S, ≥ 10 agreements, 20 runs → no oversell, final = S − placed | US3-AC3, SC-004 | integration (concurrency) |
| 10 | 10 duplicates of one `messageId`, and 10 new requests for one agreement → 1 order, 1 decrement | US3-AC1/2, SC-005 | integration (concurrency) |
| 11 | Cancel `PLACED` → `CANCELED`, +q once; 10 sequential and 10 parallel repeats, 20 runs → 1 restore | US7, FR-020–FR-020c, SC-005a | integration (concurrency) |
| 12 | Cancel after product removal → +q to the existing record; product stays removed and not orderable; owner re-add keeps the restored units (OD-9 option B) | Q-R1, FR-020e | integration |
| 13 | `CancelTask` on an order task → `-32002`; the order is unchanged | US7-AC6, OD-7 | contract |
| 14 | `GetTask` on an order task → stored snapshot; another caller → `-32001` | R-2 | contract, security |
| 15 | Lost response: the seller processed it, the buyer reconciles with `order status` → replay; the copy becomes `CONFIRMED`; never reported before confirmation | US5-AC2, FR-031 | integration. Simulated without production test hooks: the test delivers a recorded `outbound_message` body to the seller directly, leaves the buyer's copy unconfirmed, then runs `status`. Also tested with the seller stopped, then restarted |
| 16 | Seller reports different terms (test double) → `DISPUTED`, neither record overwritten | US1-AC5, FR-016, OD-6 | integration |
| 17 | Owner stock edit during an order burst (second process) → serialized; with OD-9 B, a stale `--expected-stock` gives `STOCK_CHANGED` | FR-013, R-6 | integration (cross-process) |
| 18 | Seller listing is owner-only; another owner or no credential → uniform 401 or 404 | FR-018 | security |
| 19 | Order events are labelled `LIVE`, contain no secrets, and nothing implies paid, shipped or delivered | FR-027, FR-028, SC-007 | unit, security |
| 20 | Migration v2: Feature 002 events are preserved row for row (seq, event_id, content); the Feature 002 suite passes unchanged | R-8, FR-033 | integration |
| 21 | Card declares both extensions (`required: true` / `false`); Registry copy and discovery unchanged. Every order request carries both the `A2A-Extensions` header and `Message.extensions`; responses list the order URI in `status.message.extensions` | R-1, a2a-order-mapping.md §2 | contract |
| 21a | D-052 live card check: valid card proceeds; missing extension, endpoint mismatch, invalid card, fetch failure or redirect block the request; checked before every order message; negotiation never fetches the card | FR-003a, D-052 | integration |
| 22 | Buyer refuses when the seller is not ACTIVE before an order message; no message sent | FR-003 | integration |

## 4. Commands for validation

```text
npm run lint -w services/agents
npm run typecheck -w services/agents
npm run test -w services/agents         # unit, integration, contract, security
npm test -w services/registry           # Feature 001 regression
```

Every test runs locally. No external network, wallet, funds, mainnet, paid infrastructure or LLM is
used (Constitution VIII).
