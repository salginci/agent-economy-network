# Implementation Plan: Order Management

**Branch**: `feature/003-order-management` | **Date**: 2026-12-12 | **Spec**: [spec.md](spec.md)

**Input:** the feature specification in `specs/003-order-management/spec.md`. It is clarified: owner
decisions OD-1 to OD-10 and Q-R1 were recorded on 2026-12-12, and architecture decisions D-047 to
D-052 were accepted the same day. The base is `main` at `801d709`
(Features 001 and 002 merged).

> **Amendment (D-058, 2026-12-22; approved, not implemented):** the D-052 card check becomes the common
> [security bootstrap](../002-a2a-agent-interaction-negotiation/contracts/agent-cards.md#security-bootstrap-d-058).
> This plan describes what was built.

## Summary

A buyer's owner turns one of the buyer's `AGREED` Feature 002 negotiations into a real order with the
Market Agent that agreed it.

**Placing an order:**
- The Personal Agent sends a standard A2A `SendMessage`. It creates a new task in the negotiation's
  context and references the negotiation task.
- The message carries a new strictly versioned **AEN order extension** payload. The payload names
  only the negotiation.
- The Market Agent authenticates the buyer exactly as in Feature 002.
- It decides deterministically, in one SQLite `BEGIN IMMEDIATE` transaction:
  - ownership, `AGREED`, the 24-hour window from `agreedAt`, one order ever, product active, and
    stock;
  - then it creates the authoritative order and decrements stock atomically.

**Cancelling and querying:**
- The buyer's owner can cancel a `PLACED` order through a separate business request in its own new
  task. Stock is restored exactly once, even if the product was removed (Q-R1).
- `GET_ORDER` reports the authoritative status.

**Records, reuse and limits:**
- Both agents record order events in their existing stores, and the existing timeline shows them.
- Everything is `LIVE`. Orders are never paid, and fulfillment is not performed.
- The plan reuses the existing processes, token issuer, Registry, egress, A2A helpers, stores,
  idempotency table and timeline. It adds no service, dependency or Registry change.

## Technical Context

**Language/Version:** TypeScript on Node.js **26.13.1**, the pinned runtime (D-037, unchanged).

**Primary Dependencies:** none added. The plan reuses:
- Fastify 5;
- `undici` via the Feature 001 egress;
- `jose` 6.3.1;
- `ajv` 8.20 in strict mode, for the order schema;
- `pino`;
- built-in `node:sqlite`;
- `tsx`.

**Storage:** the existing per-agent SQLite stores, in WAL mode, with `BEGIN IMMEDIATE` transactions
(D-037). Migration v2 is additive (data-model.md). The `agent_event` table is rebuilt only to extend
its event-type CHECK and add `order_id` (research R-8).

**Testing:** Vitest projects (unit, integration, contract, security), the existing harness,
Testcontainers for the Registry, the D-041 rate-policy seam, and D-046 test clock injection for the
24-hour window.

**Target Platform:** a local developer machine. The final LIVE demonstration has the unchanged
Feature 002 prerequisites (D-042).

**Project Type:** an extension of the existing `services/agents` package. There are no new processes.

**Performance Goals:** order placed and confirmed on both sides within 10 s (SC-001). Processing is
synchronous per message.

**Constraints:**
- Deterministic decisions (FR-010).
- One order per agreement ever (OD-3).
- A 24-hour window on the Market Agent clock (OD-5).
- No A2A inventions (FR-021).
- Feature 002 negotiation contract and behaviour unchanged (FR-033).
- Registry public-read rate limits (Feature 002 R-12), so concurrency tests use the D-041 seam.

**Scale/Scope:** two agents, one order per agreement, and concurrency tests with at least 10 parallel
requests.

**Unknowns:** none. TQ-1 to TQ-7 are resolved (research.md; D-047 to D-051). OD-9 is decided as
option B (D-050). The live-card check is decided as D-052.

## Constitution Check

*Gate before Phase 0; re-checked after Phase 1 design.*

| Principle | Status | Evidence |
|---|---|---|
| I. Demonstration-first | ✅ | Two CLI commands and code paths inside the existing agents. No dashboard, broker, service or cloud |
| II. Specification before implementation | ✅ | Spec clarified (OD-1 to OD-10, Q-R1). D-047 to D-052 accepted. The OD-9 amendment to the Feature 002 owner interface and the D-052 amendment to C-003 are owner-approved |
| III. Human ownership and explicit authority | ✅ | Ordering and cancelling only on the buyer owner's command. Catalog and stock changes stay owner-only, apart from the order effects decided by OD-1 and OD-2. Identity always from the token's `sub`. Owner listing via Registry-verified ownership |
| IV. Portable agent identity | ✅ | Orders name canonical AEN Agent IDs. Endpoints are re-read from the Registry mapping |
| V. Cloud-agnostic participation | ✅ | Unchanged. Each agent keeps its own store |
| VI. Protocol composition | ✅ | A2A only, standard `SendMessage` / `GetTask`, with correlation via `contextId` and `referenceTaskIds` (validated against pinned v1.0.1). No AP2, x402, MCP or settlement |
| VII. Security by deterministic enforcement | ✅ | Strict schema, no terms from callers, uniform not-found, conditional SQL decrement, DB-level UNIQUE and transition triggers, idempotency, no LLM |
| VIII. Financial safety (non-negotiable) | ✅ | No payment, wallets or funds. Orders carry a fixed not-paid notice. Tests are local only |
| IX. Observable and honest | ✅ | Order and stock events with before and after quantities, all `LIVE`. Timeline extended. Nothing implies paid, shipped or delivered. Fulfillment `SIMULATED` and not performed |
| X. Testable requirements | ✅ | quickstart.md §3 maps 22 scenarios to test levels, including concurrency (SC-004, SC-005, SC-005a) and security |
| XI. Minimal justified architecture | ✅ | No new package, process, table family or dependency beyond two order tables per the data model. See Complexity Tracking for the `agent_event` rebuild |
| XII. Decision traceability | ✅ | D-047 to D-052 recorded in `docs/decisions/ARCHITECTURE_DECISIONS.md`. OD-9 recorded in spec §12 |
| XIII. Documentation and implementation aligned | ✅ | Contracts precede code. At planning time the quickstart marked the new commands as not yet existing; README and TODO updates were planned (§6) and are done |

**Gate result:** passes. Task generation is authorized (owner, 2026-12-12).

## Project Structure

### Documentation (this feature)

```text
specs/003-order-management/
├── spec.md                 # clarified specification (OD-1..OD-10, Q-R1)
├── plan.md                 # this file
├── research.md             # Phase 0: TQ-1..TQ-7, D-047..D-051 (accepted), OD-9 options
├── data-model.md           # Phase 1: migration v2 tables, events, lifecycle
├── quickstart.md           # Phase 1: validation guide (22 scenarios)
├── contracts/
│   ├── order-extension.md                    # A2A extension spec (order v1)
│   ├── order-v1.schema.json                  # payload schema (JSON Schema 2020-12, Ajv strict)
│   ├── a2a-order-mapping.md                  # headers, correlation, state and error mapping
│   ├── market-agent-owner-orders.openapi.yaml  # owner-only order listing
│   └── cli.md                                # order / orders commands; catalog put (OD-9 B)
└── checklists/requirements.md
```

### Source Code (repository root)

All of the changes below are inside the existing `services/agents` package. `services/registry` is
unchanged.

```text
services/agents/
├── package.json                      # + scripts: "order", "orders"
├── src/
│   ├── shared/
│   │   ├── order/
│   │   │   ├── contract.ts           # NEW: ORDER_EXTENSION_URI (only place it is written), types,
│   │   │   │                         #      strict validator, notice text, window constant (24 h)
│   │   │   └── order-v1.schema.json  # NEW: copy of contracts/order-v1.schema.json (consistency test)
│   │   ├── a2a/envelope.ts           # + extractOrderData(), routing on Message.extensions,
│   │   │                             #   order-URI header check; negotiation path unchanged
│   │   ├── a2a/messages.ts           # + buildOrderUserMessage / buildOrderAgentMessage with contextId and
│   │   │                             #   referenceTaskIds (negotiation builders unchanged)
│   │   ├── cards.ts                  # + order extension entry (required: false) in the Market card
│   │   ├── eventTypes.ts             # + order event types; FEATURE_002_EVENT_TYPES frozen for migration v1
│   │   ├── events.ts                 # + optional orderId on events and export
│   │   └── store/agentEventTable.ts  # + v2 rebuild SQL (adds order_id, extended CHECK)
│   ├── market/
│   │   ├── store/schema.ts           # + migration v2: market_order, order_task, agent_event rebuild
│   │   ├── order/
│   │   │   ├── repository.ts         # NEW: order and order_task persistence; conditional stock SQL
│   │   │   └── engine.ts             # NEW: placement, cancellation and status decisions (deterministic,
│   │   │                             #      synchronous, inside the caller's transaction)
│   │   ├── a2a/handler.ts            # + route order messages; GetTask/CancelTask on order tasks
│   │   ├── order/routes.ts           # NEW: GET /owner/v1/orders (reuses catalog owner auth)
│   │   └── catalog/                  # OD-9 B: expected stock, keep-on-omit, STOCK_CHANGED (D-050)
│   ├── personal/
│   │   ├── store/schema.ts           # + migration v2: buyer_order, agent_event rebuild
│   │   └── order/
│   │       ├── repository.ts         # NEW: buyer_order persistence and comparisons
│   │       ├── cardCheck.ts          # NEW: live card fetch and order-extension check (D-052)
│   │       └── client.ts             # NEW: place / cancel / status (ACTIVE + endpoint via Registry,
│   │                                 #      token, outbound_message, bounded retry, validation, dispute)
│   └── cli/
│       ├── order.ts, orderCommand.ts     # NEW
│       ├── orders.ts, ordersCommand.ts   # NEW
│       └── timelineCommand.ts            # + order column and --order filter
└── test/
    ├── unit/        # order contract validation, window arithmetic, comparison and dispute logic
    ├── contract/    # schema parity, card extensions, a2a order mapping (all rows), GetTask/CancelTask
    ├── integration/ # placement, refusals, window, cancellation, Q-R1, reconciliation, timeline,
    │                #   migration v2, concurrency (SC-004/005/005a), cross-process owner edits
    └── security/    # non-disclosure, commercial-field refusal, owner-only listing, no secrets
```

**Structure decision:** the existing package and processes are extended in place, with order code in
`order/` folders beside `negotiation/`. Feature 002 negotiation modules are not modified, except:
- the shared A2A routing;
- the handler dispatch for `GetTask` / `CancelTask`;
- event types and the event export;
- the card entry;
- the owner catalog (OD-9);
- the Personal Agent's card-source rule for orders (D-052, amending C-003).

## Design overview

### 1. Order placement (Market Agent)

`handler.sendMessage` routes on `Message.extensions`. On the order path, it validates the payload and
then runs one `store.transaction`:
1. idempotency check;
2. negotiation resolution (caller-scoped);
3. correlation check;
4. the fixed check sequence (data-model §4);
5. the conditional stock decrement;
6. the `market_order` and `order_task` inserts;
7. events;
8. the `processed_message` insert.

The response is the terminal task. Details: research R-3 and R-5, and
[contracts/a2a-order-mapping.md](contracts/a2a-order-mapping.md).

### 2. Cancellation and status (Market Agent)

- **`CANCEL_ORDER`:** the same transaction pattern, with the guarded `PLACED → CANCELED` update and
  an unconditional restore to the product record (Q-R1).
- **`GET_ORDER`:** reads in the same transaction pattern, records `ORDER_STATUS_REPORTED`, and
  returns `FOUND` or `NO_ORDER`.
- **`GetTask`:** returns the stored order task.
- **`CancelTask`:** answers `-32002` for order tasks.

### 3. Buyer client (Personal Agent)

`personal/order/client.ts` mirrors Feature 002's `exchange()` steps:
1. Registry public profile for the seller: the ACTIVE check plus a fresh endpoint through
   `selectEndpoint`;
2. the live card check: card fetched from the verified origin, endpoint match, order extension
   advertised (D-052);
3. a token;
4. record in `outbound_message` and update `buyer_order`, committed before any network call;
5. send, with at most 2 transport attempts;
6. validate the A2A shape, the schema, the correlation (`contextId`, a new task ID, `negotiationId`)
   and the result/state pairing;
7. compare the terms and record `CONFIRMED`, `REFUSED` or `DISPUTED`.

`order status` performs reconciliation (R-7).

### 4. `agreedAt` and the window

`agreedAt` is the Market Agent's `negotiation.updated_at` for the `AGREED` row. It is frozen by the
Feature 002 trigger and equal to the buyer's `OUTCOME.decidedAt` (R-4). An order is allowed while
`store.now() < agreedAt + 86,400,000 ms`.

### 5. Owner stock edits (OD-9, option B, accepted)

All writes are already serialized (FR-013). Option B adds a compare-and-set on stock in the same
write transaction, with a mismatch giving `STOCK_CHANGED` and nothing applied. It keeps the current
stock when `--stock` is omitted on an existing product, so Q-R1 re-adds keep the restored units
(FR-030a–FR-030d; D-050).

### 5a. Live card check (D-052)

Before each order message, the buyer fetches and validates the live card from the verified origin,
and requires both the endpoint match and the order extension entry (`personal/order/cardCheck.ts`).
It uses the agents package's existing `pinnedRequest` egress path (D-038, D-045) and the existing
`validateAgentCard`, with no Registry change and no new networking dependency (D-052 as corrected).

### 6. Documentation alignment (with implementation)

The work also includes:
- D-047 to D-052 are recorded in `docs/decisions/ARCHITECTURE_DECISIONS.md` (done 2026-12-12);
- annotating C-003 (Feature 002 clarifications) with the D-052 amendment, and the Feature 002 owner
  OpenAPI with the OD-9 amendment;
- updating the Feature 002 agent-card contract to note the second extension entry;
- updating `README.md`, `TODO.md` and `specs/README.md` status rows when the feature was done (completed in T071–T072).

Payment, wallet and fulfillment items stay unchecked.

## Risks and open items

| ID | Item | Handling |
|---|---|---|
| K-5 | The D-052 live card fetch adds one outbound GET per order message | Reuses the pinned SSRF-safe egress and its limits; the verified origin only; no URLs from the card are contacted |
| K-1 | The `agent_event` rebuild touches Feature 002 data | The only intentional schema exception is the `agent_event` table definition. Rows, order, numbering and the recreated index and trigger definitions are preserved. Every other Feature 002 object is byte-identical. Single migration transaction with a rollback test; fresh and upgraded stores converge (T009). The Feature 002 suite must pass |
| K-6 | Distinguishing the required-extension error from the order-activation error | Resolved by OD-10: `-32008` only for the required negotiation extension; `-32602` `ORDER_EXTENSION_NOT_ACTIVATED` for order activation; tested in T017 and T067 |
| K-2 | Registry rate limits under concurrency tests | D-041 rate-policy seam, as in the Feature 002 concurrency tests |
| K-3 | `node:sqlite` is a release candidate in Node 26.13.1 | Unchanged isolation behind the store helpers (D-037) |
| K-4 | Buyer endpoint can change within 24 h | Endpoint re-selected from the Registry before every order message (R-2) |

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
|---|---|---|
| Rebuild of `agent_event` in migration v2 | SQLite can't alter the event-type CHECK. Order events must live in the same append-only table to keep one export and timeline path | A separate event table splits the timeline. Dropping the CHECK weakens a Feature 002 guarantee |
| A second A2A extension (order v1) | The negotiation extension is strict v1 (D-035) and can't carry new message types | A negotiation v2 would replace an approved contract and change Feature 002 |
| `order_task` table | `GetTask` must return order tasks, and order tasks must be caller-scoped | Re-deriving tasks from orders can't represent refusals or `GET_ORDER` tasks |
