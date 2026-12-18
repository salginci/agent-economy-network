# Tasks: Order Management (Feature 003)

**Input:** design documents in `specs/003-order-management/`:
- [spec.md](spec.md): FR-001 to FR-033, including FR-003a, FR-009a, FR-020a–FR-020e, FR-021a/b and
  FR-030a–FR-030d; US1–US7; SC-001 to SC-008; owner decisions OD-1 to OD-9 and Q-R1;
- [plan.md](plan.md), [research.md](research.md) (R-1 to R-12) and [data-model.md](data-model.md);
- [contracts/](contracts/) and [quickstart.md](quickstart.md) (scenarios Q1–Q22 (including Q21a));
- accepted decisions D-047 to D-052 in `docs/decisions/ARCHITECTURE_DECISIONS.md`.

**Tests:** test-first is required (CLAUDE.md; Constitution X). Each test task comes before the code
it covers, and must fail before that code exists.

**Paths:** all paths are relative to the repository root. The package is `services/agents`, written
`SA/` below. For example, `SA/src/market/order/engine.ts` means
`services/agents/src/market/order/engine.ts`.

**Constraints for every task:**
- **Scope and safety:**
  - no new dependency, process, service, Registry change or skill;
  - no payment, wallet, AP2, x402, MCP, blockchain, dashboard or fulfillment;
  - no sample data shipped; test data stays in tests;
  - secrets are never logged or recorded;
  - no SQLite write transaction is held across a network call (D-050, D-051);
  - production code never imports test support.
- **Protocol:** A2A methods, fields and task states are used only as pinned in v1.0.1 (D-024).
- **Feature 002 compatibility:** the negotiation contract and behaviour stay backward-compatible. The
  only Feature 002 changes are those listed in §"Feature 002 changes" at the end.

## Format: `[ID] [P?] [Story] Description`

- **[P]:** can run in parallel (different files, no dependency on an incomplete task).
- **[Story]:** US1–US7 from spec.md. The Setup, Foundational and Polish phases have no story label.

---

## Phase 1: Setup

**Purpose:** a regression baseline and package wiring. No behaviour changes.

- [X] T001 Record the regression baseline before any change. Run from the root:
  - `npm run lint -w services/agents`, `npm run typecheck -w services/agents`,
    `npm test -w services/agents` and `npm test -w services/registry`.

  Save the command lines, pass counts and the commit (`801d709`) in
  `specs/003-order-management/checklists/evidence.md` (new file), under "Baseline".
- [X] T002 Add the npm scripts `"order": "tsx src/cli/order.ts"` and `"orders": "tsx src/cli/orders.ts"`
  to `SA/package.json` (contracts/cli.md). Add no dependency, and change no existing script.
- [X] T003 [P] Copy `specs/003-order-management/contracts/order-v1.schema.json` byte-for-byte to
  `SA/src/shared/order/order-v1.schema.json` (D-047). It is the runtime copy; the contract file stays
  canonical.
- [X] T004 [P] Add `SA/test/support/order.ts`, test-only helpers that production code can't import
  (the existing ESLint rule). It provides:
  - `agreedNegotiation(h, { productId, quantity })`, which drives the real Feature 002 negotiation
    flow to `AGREED` through the harness and returns `{ negotiationId, taskId, contextId }`;
  - `orderMessage(type, ids, extra?)` and `sendOrder(h, token, message, headers?)`, which build and
    send order requests with explicit `contextId`, `referenceTaskIds` and both `A2A-Extensions`
    values;
  - `stockOf(h, productId)`, which reads stock through the owner catalog API.

---

## Phase 2: Foundational (blocking prerequisites)

**Purpose:** the contract, events, migration v2, card, A2A routing, repositories and client
pipeline. Every user story depends on them.

**⚠️ No user-story work starts until this phase is complete.**

### Order contract (D-047)

- [X] T005 [P] Write unit tests in `SA/test/unit/orderContract.test.ts`:
  - The runtime schema equals the contract file byte-for-byte.
  - Ajv strict compiles it.
  - Valid and invalid cases for each payload type, including:
    - `PLACE_ORDER` with `productId`, `quantity`, `unitPrice` or `totalPrice` → invalid (FR-002);
    - `CANCEL_ORDER` without `orderId` → invalid;
    - the `ORDER_RESPONSE` result/reason/order rules;
    - `Order.status` other than `PLACED` or `CANCELED` → invalid;
    - `canceledAt` only when `CANCELED`;
    - an unknown field → invalid;
    - the notice is a constant;
    - `version` other than `1.0` → invalid.
  - The identifier `urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296` appears in `src/` only in
    `shared/order/contract.ts`. This uses a source scan, as the Feature 002 negotiation test does.
- [X] T006 Implement `SA/src/shared/order/contract.ts`:
  - `ORDER_EXTENSION_URI`, `ORDER_CONTRACT = 'aen.order'`, `ORDER_VERSION = '1.0'` and
    `ORDER_NOTICE`;
  - `ORDER_WINDOW_MS = 86_400_000` (D-049);
  - payload TypeScript types;
  - `validateOrderPayload()` (Ajv 2020 strict, compiled once, loading T003's copy);
  - the refusal-reason and result enums.

  This makes T005 pass.

### Events and the `agent_event` migration (R-8, D-050)

- [X] T007 [P] Write unit tests in `SA/test/unit/events.test.ts`, extending the existing file:
  - `FEATURE_002_EVENT_TYPES` equals the Feature 002 list exactly (frozen).
  - `EVENT_TYPES` contains it plus the 13 order event types (data-model.md §3; `ORDER_REQUEST_FAILED` added 2026-12-18).
  - `appendEvent` accepts an optional `orderId` and exports it as `orderId`. It is `null` for events
    without one.
  - Order summaries containing token-, credential- or key-shaped values are refused.
  - No new event type or summary key contains `PAID`, `SHIPPED`, `DELIVERED` or `payment`.
- [X] T008 Update `SA/src/shared/eventTypes.ts`:
  - add `FEATURE_002_EVENT_TYPES` (frozen);
  - extend `EVENT_TYPES` with `ORDER_REQUESTED`, `ORDER_REQUEST_UNCONFIRMED`, `ORDER_CONFIRMED`,
    `ORDER_REFUSED`, `ORDER_REQUEST_FAILED`, `ORDER_DISPUTED`, `ORDER_STATUS_OBSERVED`, `STOCK_CHECKED`, `ORDER_PLACED`,
    `STOCK_DECREMENTED`, `ORDER_CANCELED`, `STOCK_RESTORED` and `ORDER_STATUS_REPORTED`.

  Update `SA/src/shared/events.ts`: add `orderId?` to `EventInput`, `ExportedEvent` and the
  read/export SQL. `exportEvents` gains an optional `orderId` filter.
- [X] T009 [P] Write migration tests in `SA/test/integration/store/migrationV2.test.ts`, for both the
  Market and Personal stores:
  **Preservation boundary** (data-model.md §3):
  - `agent_event` is the **one intentional exception**. Its table definition changes: the extended
    event-type CHECK and the added `order_id` column.
  - Everything else from Feature 002 must be unchanged.

  Test cases:
  - **(a) Row preservation:**
    - Create a v1 store with the Feature 002 schema, append events of every Feature 002 type (including
      ones with null and non-null `negotiation_id` and `message_id`, and nested summaries), and capture
      `SELECT * FROM agent_event ORDER BY seq`.
    - Open the store with v1+v2.
    - Every persisted value is identical, in the same order: `seq`, `event_id`, `occurred_at`,
      `agent_role`, `agent_id`, `negotiation_id`, `message_id`, `event_type`, `truth_label`, and
      `summary_json` byte-for-byte.
    - `order_id` is NULL on every old row, and the row count is equal.
  - **(b) Numbering:**
    - after the upgrade, the next appended event gets `seq = max(old seq) + 1`;
    - the `sqlite_sequence` value for `agent_event` equals the old maximum;
    - no `seq` is reused, even after the latest Feature 002 rows had been the highest.
  - **(c) Unchanged objects:** for every `sqlite_master` entry other than the `agent_event` table, the
    stored SQL is byte-identical before and after. That covers:
    - all Feature 002 tables (`catalog_product`, `negotiation`, `offer`, `processed_message`,
      `store_identity`, `schema_migration`, and on the Personal Agent `buyer_limit` and
      `outbound_message`);
    - their triggers and indexes.

    The `agent_event` index `agent_event_negotiation` and the triggers `agent_event_no_update` and
    `agent_event_no_delete` are recreated with **identical definitions**: SQL compared after
    whitespace normalization. They still block UPDATE and DELETE. The only new objects are the v2
    tables, their triggers, and the index `agent_event_order`.
  - **(d) Rollback:**
    - Use a test-only migration list in which v2 is followed by a failing statement, and separately
      inject a failure between the copy and the rename.
    - The open fails and the database is exactly the pre-migration database: the full `sqlite_master`
      dump and `agent_event` rows are identical, `schema_migration` has no version 2, and no
      `agent_event_v2` or other v2 object remains.
    - A later open with the correct migrations upgrades successfully.
  - **(e) Newer schema:** opening a v2 store with v1-only migrations is refused by the existing
    "newer schema version" check.
  - **(f) Convergence:** a fresh store (v1 then v2 on an empty file) and an upgraded store (v1 with
    data, then v2) have identical `sqlite_master` SQL for every table, index and trigger, compared
    after whitespace normalization.
- [X] T010 In `SA/src/shared/store/agentEventTable.ts`:
  - keep `agentEventTableSql(role)` for v1 using `FEATURE_002_EVENT_TYPES`;
  - add `agentEventRebuildV2Sql(role)`. It creates `agent_event_v2` with the extended CHECK and
    `order_id TEXT NULL`, runs `INSERT INTO agent_event_v2 (…) SELECT …` with explicit `seq`, then
    `DROP TABLE agent_event`, renames the table, and recreates `agent_event_negotiation`, the new
    `agent_event_order (order_id, seq)` index and both append-only triggers.

  The recreated index and trigger SQL must be generated from the same constants as v1, so their
  definitions are identical (T009 (c)). The rebuild runs only inside the migration's single
  `BEGIN IMMEDIATE` transaction (T009 (d)).

  Data-model.md §3.

### Market Agent store v2 (data-model.md §1)

- [X] T011 [P] Write schema tests in `SA/test/integration/store/marketOrderSchema.test.ts`:
  - **`market_order` constraints** (data-model.md §1.1):
    - `market_order.negotiation_id` is UNIQUE (a second insert fails);
    - `market_order.status` ∈ {PLACED, CANCELED};
    - `market_order.total_cents` = `unit_price_cents` × `quantity`;
    - `market_order.currency` = 'USD';
    - `market_order.quantity` is 1–10000;
    - `market_order.product_name` is 1–200 characters;
    - `market_order.unit` is 1–32 characters;
    - `market_order.canceled_at` and `market_order.cancel_task_id` are set if and only if `CANCELED`;
    - `market_order.creation_task_id` is unique.
  - **The transition trigger:**
    - `PLACED → CANCELED` with `canceled_at` and `cancel_task_id` is allowed;
    - `CANCELED → PLACED`, a second `CANCELED` update, or any change to terms, IDs,
      `market_order.agreed_at` or `market_order.placed_at` aborts;
    - DELETE aborts.
  - **`order_task`** (data-model.md §1.2):
    - `order_task.request_type` and `order_task.task_state` enums;
    - `order_task.task_json` must be `json_valid`;
    - the table is immutable (no UPDATE or DELETE).
- [X] T012 Add migration v2 to `SA/src/market/store/schema.ts`. It covers:
  - `market_order`, with all columns and constraints as data-model.md §1.1 defines them (cite
    `market_order.order_id` … `market_order.cancel_task_id`);
  - the `market_order_transition` and `market_order_no_delete` triggers;
  - `order_task`, as data-model.md §1.2 defines it (`order_task.task_id` … `order_task.created_at`);
  - `agentEventRebuildV2Sql('MARKET_AGENT')`.

  The v1 SQL text stays unchanged. This makes T009 and T011 pass for the Market Agent.

### Personal Agent store v2 (data-model.md §2)

- [X] T013 [P] Write schema tests in `SA/test/integration/store/buyerOrderSchema.test.ts`, for the
  data-model.md §2.1 constraints:
  - `buyer_order.negotiation_id` is the primary key and references `negotiation`;
  - `buyer_order.request_state` ∈ {REQUESTED, CONFIRMED, REFUSED, FAILED, DISPUTED};
  - `buyer_order.observed_status` ∈ {PLACED, CANCELED} or NULL;
  - `buyer_order.cancel_state` ∈ {NONE, REQUESTED, CONFIRMED, REFUSED, FAILED}, default NONE;
  - `buyer_order.order_id` is unique;
  - `buyer_order.mismatch_json` must be `json_valid`;
  - the trigger forbids changing `negotiation_id`, or clearing or changing a set `order_id`;
  - DELETE aborts.
- [X] T014 Add migration v2 to `SA/src/personal/store/schema.ts`. It covers:
  - `buyer_order`, with all columns as data-model.md §2.1 defines them (cite
    `buyer_order.negotiation_id` … `buyer_order.updated_at`, including the `reported_*` columns) and
    its triggers;
  - `agentEventRebuildV2Sql('PERSONAL_AGENT')`.

  This makes T009 and T013 pass for the Personal Agent.

### Market Agent card (D-047)

- [X] T015 [P] Extend `SA/test/contract/cards.test.ts`:
  - The Market card's `capabilities.extensions` has exactly two entries: the negotiation URI with
    `required: true` (unchanged) and the order URI with `required: false`.
  - The card has no new skill and still passes Feature 001 card validation.
  - The Personal card is unchanged.
  - The Registry verified-copy projection of the Market card is identical before and after: no
    `capabilities.extensions`, and the same skills.
- [X] T016 Add the order extension entry to `buildMarketCard` in `SA/src/shared/cards.ts`
  (order-extension.md §2). This makes T015 pass.

### A2A routing and message builders (D-047, D-048)

- [X] T017 [P] Write contract tests in `SA/test/contract/orderEnvelope.test.ts` for
  `extractOrderData`, header handling and classification. Cover **every row** of the acceptance
  matrix in a2a-order-mapping.md §2 (OD-10): the header with and without the order URI and the
  negotiation URI, crossed with `Message.extensions` = `[order]`, `[order, negotiation]`,
  `[negotiation]`, `[]` and absent, and with an `aen.order` or an `aen.negotiation` payload.
  - **The `-32008` versus `-32602` distinction (OD-10), as separate named tests:**
    - **Required negotiation extension missing** from the header, for an order request and for a
      negotiation request → `-32008` `ExtensionSupportRequiredError`, exactly as in Feature 002.
    - **Order URI missing from the header**, with `Message.extensions` = `[order]` → `-32602`,
      `ErrorInfo.reason = ORDER_EXTENSION_NOT_ACTIVATED`, `domain = "aen.order"`. Never `-32008`.
    - **Order URI missing from `Message.extensions`** (`[]`, absent, or `[negotiation]`) with an
      `aen.order` payload → `-32602` `ORDER_EXTENSION_NOT_ACTIVATED`.
    - **Inconsistent activation:** `Message.extensions` = `[order, negotiation]` or contains any other
      URI → `-32602` `ORDER_EXTENSION_NOT_ACTIVATED`.
    - **Both mechanisms correct** → the order path.
  - **No state change on refusal.** For each refused row, run against a real Market Agent store and
    assert no `processed_message`, `order_task`, `market_order` or `agent_event` row is added, and no
    `catalog_product` change. A later correct request with the **same** `messageId` is processed
    normally, because nothing was recorded for it.
  - **Not an order request:** a negotiation payload with `Message.extensions` = `[negotiation]` and
    both URIs in the header takes the negotiation path unchanged. The header alone never makes a
    request an order request.
  - **Search check:** a source scan asserts that `rpcErrors.extensionRequired` (`-32008`) is called
    only in `checkA2AHeaders`, the HTTP-header activation check. No order module and no
    message-level check calls it (owner correction, 2026-12-12).
  - **Regression (owner correction, 2026-12-12):** negotiation header present but `Message.extensions`
    omits the negotiation URI → `-32602` `NEGOTIATION_CONTRACT_INVALID`, not `-32008`. Valid Feature
    002 negotiation behaviour is unchanged.
  - **Deferred to T029:** "a later correct request with the same `messageId` is processed normally"
    is asserted only up to "not `MESSAGE_ID_REUSED` and not a replayed refusal" until the placement
    engine exists. T029 completes it.
  - **Header parsing:** the header is parsed as one comma-separated field (§9.2), with surrounding
    whitespace tolerated. Duplicate header fields are joined as Feature 002 does today.
  - **Feature 002 unchanged:** negotiation requests with only the negotiation URI keep their Feature
    002 results exactly.
  - `role` must be `ROLE_USER`.
  - Exactly one JSON data Part.
  - `taskId` present → `-32602` `ORDER_CORRELATION_MISMATCH`.
  - `referenceTaskIds` must have exactly one element.
  - `buildOrderUserMessage` and `buildOrderAgentMessage` output validates against the pinned A2A
    `Message` schema, including `referenceTaskIds`.
  - `buildOrderAgentMessage` sets `extensions` to exactly `[order URI]`; that is the response-side
    report, proto field 7. No response header is defined for this: the Market Agent's order responses
    carry no `A2A-Extensions` response header, and add no invented field.
  - The existing Feature 002 envelope tests pass unchanged.
- [X] T018 Implement `extractOrderData()` and `routeByExtension()` in `SA/src/shared/a2a/envelope.ts`,
  and `buildOrderUserMessage` / `buildOrderAgentMessage` (with `contextId`, `referenceTaskIds` and
  `extensions: [ORDER_EXTENSION_URI]`) in `SA/src/shared/a2a/messages.ts`. Add
  `isOrderRequest(message)`, which is true when `Message.extensions` contains the order URI or the
  single data Part has `contract: "aen.order"`. Add `checkOrderActivation(headers, message)`, which
  requires the order URI in the `A2A-Extensions` header **and** `Message.extensions` exactly
  `[order URI]`. Otherwise it throws `-32602` with reason `ORDER_EXTENSION_NOT_ACTIVATED` (OD-10). Both
  run before any transaction. `checkA2AHeaders`, with its `-32008` for the required negotiation
  extension, stays unchanged and runs first (a2a-order-mapping.md §2).
  Also export an `ORDER_A2A_EXTENSIONS_HEADER` constant. It holds the exact single-field value for
  clients: negotiation URI, then order URI, comma-separated, no spaces. Add the reasons
  `ORDER_CONTRACT_INVALID`, `ORDER_CORRELATION_MISMATCH`, `NEGOTIATION_NOT_FOUND` and
  `ORDER_NOT_FOUND` and `ORDER_EXTENSION_NOT_ACTIVATED` (domain `aen.order`) to `SA/src/shared/a2a/errors.ts`. `checkA2AHeaders` and the
  negotiation builders stay unchanged. This makes T017 pass.

### Market Agent order repository and handler dispatch

- [X] T019 [P] Write integration tests in `SA/test/integration/orderRepository.test.ts` for
  `SA/src/market/order/repository.ts`:
  - **`decrementStock`:** changes exactly one row only when the product is active and has enough
    stock; otherwise zero rows, with stock unchanged.
  - **`restoreStock`:** adds the quantity whatever `removed_at` is, and never changes `removed_at`.
  - **`insertOrder`, `getOrderForNegotiation`, `getOrderForCaller` and `markCanceled`:**
    `markCanceled` returns 1 only from `PLACED`, otherwise 0.
  - **`insertOrderTask` and `getOrderTaskForCaller`:** scoped by `buyer_agent_id`.
- [X] T020 Implement `SA/src/market/order/repository.ts`:
  - the conditional SQL from D-050 and research R-5;
  - an `agreedAtOf(negotiation)` that returns `negotiation.updated_at` only for `state = 'AGREED'`
    (D-049);
  - product name and unit read from the agreed `offer` row keyed by `current_offer_id` (R-11).

  This makes T019 pass.
- [X] T021 [P] Write contract tests in `SA/test/contract/orderTasks.test.ts`:
  - `GetTask` on an order task returns the stored task JSON unchanged.
  - `GetTask` for another caller's order task, or an unknown ID → `-32001`.
  - `CancelTask` on any order task → `-32002`, with the order and stock unchanged (OD-7).
  - `GetTask` and `CancelTask` on negotiation tasks behave exactly as in Feature 002.
- [X] T022 Update `SA/src/market/a2a/handler.ts`:
  - `SendMessage` classifies with `isOrderRequest` and checks order activation with
    `checkOrderActivation` before any transaction (OD-10). It routes with `routeByExtension`:
    - the negotiation path stays byte-identical;
    - the order path validates the payload, then calls the order engine (T029 and later) inside one
      `store.transaction` that also performs the existing `processed_message` check and insert;
  - `GetTask` and `CancelTask` fall back to `order_task` when no negotiation task matches;
  - an unexpected error on the order path rolls back and returns `-32603`, with no `failTask` call.

  Authentication and the Registry ACTIVE check stay before any transaction. This makes T021 pass.
- [X] T023 [P] Write a test in `SA/test/integration/noNetworkInTransaction.test.ts` (D-050, D-051). It
  wraps the egress `onRequest` observer and the Registry client, and asserts that
  `store.db.isTransaction` is false on both agents at every outbound network call during an order
  placement, a cancellation, a status query and an owner catalog `put`.

### Buyer copy, live card check and client pipeline (D-051, D-052)

- [X] T024 [P] Write unit tests in `SA/test/unit/buyerOrderCompare.test.ts`:
  - comparing a reported order with the agreed terms (the negotiation row plus the agreed offer)
    flags each differing field: product, name, unit, quantity, unit price and total;
  - a status contradiction (`PLACED` observed after a confirmed `CANCELED`) is flagged;
  - neither input is modified.
- [X] T025 Implement `SA/src/personal/order/repository.ts`:
  - `buyer_order` upserts and state transitions (data-model.md §2.1 rules);
  - `compareWithAgreement()` (pure);
  - `recordDispute()`, which writes `buyer_order.mismatch_json` and sets `buyer_order.request_state`
    = DISPUTED without overwriting the `buyer_order.reported_*` values or the negotiation's agreed
    terms (OD-6).

  This makes T024 pass.
- [X] T026 [P] Write integration tests in `SA/test/integration/orderCardCheck.test.ts` (D-052,
  FR-003a).
  - **Setup:** a loopback Market Agent test double whose served card and responses are controlled per
    test. It records every inbound request: method, path, headers and body.
  - **How "nothing sent" is checked:** the egress `onRequest` observer list, plus the double's inbound
    log, show zero `POST /a2a/jsonrpc`.

  Cases:
  1. **Valid card with the order extension**, interface equal to the Registry-selected endpoint → the
     request proceeds. The transmitted request carries **both** activation mechanisms: header
     `A2A-Extensions` equals `ORDER_A2A_EXTENSIONS_HEADER` exactly, and `params.message.extensions`
     equals `[order URI]`.
  2. **Valid card without the order extension** (including a card that lists only the negotiation
     extension) → `ORDER_EXTENSION_NOT_ADVERTISED`, blocked.
  3. **Card interface URL differs from the Registry-verified endpoint** → `COUNTERPART_CARD_ENDPOINT_MISMATCH`,
     blocked.
  4. **Invalid card:** not JSON, schema-invalid, or over the card limits → `COUNTERPART_CARD_INVALID`,
     blocked.
  5. **Card fetch failure:** connection refused, timeout, non-200, or a non-JSON content type →
     `COUNTERPART_CARD_UNAVAILABLE`, blocked.
  6. **Egress protections still enforced:**
     - a 301, 302 or 307 to another path or host → `REDIRECT_NOT_ALLOWED`, mapped to
       `COUNTERPART_CARD_UNAVAILABLE`, and the redirect target is **not** requested;
     - an oversize body → blocked;
     - in the production-like profile, a Registry origin resolving to a forbidden address
       (loopback or private) → `DESTINATION_FORBIDDEN`, blocked;
     - the fetch sends `User-Agent: AEN-Agent/…`, never the Registry verifier's.
  7. **Ordering:** for a passing case, the observer sequence is: Registry profile GET → card GET →
     token request → order POST. No order POST happens before a successful card verification.
  8. **Every order message performs the check:** `PLACE_ORDER`, `CANCEL_ORDER`, `GET_ORDER`, and the
     `order status` reconciliation resend each cause their own card GET immediately before their
     POST. There is no caching between messages. If the card changes to drop the extension between
     two messages, the second message is blocked.
  9. **Negotiation is unchanged (C-003):** a full Feature 002 negotiation (`negotiate`, then
     `negotiate cancel`) performs **no** live card GET.

  In every case:
  - the only card URL fetched is `<Registry-verified origin>/.well-known/agent-card.json`;
  - no URL taken from the card body is contacted;
  - `COUNTERPART_VALIDATED` or `COUNTERPART_REJECTED` is recorded with `cardSource: "LIVE_CARD"` and
    the reason;
  - the card body is not stored.
- [X] T027 Implement `SA/src/personal/order/cardCheck.ts`:
  - **The fetch (D-052):** one `egress.request({ method: 'GET', url: <verified origin> + AGENT_CARD_PATH })`
    through the agents package's existing `pinnedRequest` egress path (`SA/src/shared/egress.ts`;
    D-038, D-045). It keeps:
    - `User-Agent: AEN-Agent`;
    - DNS validation and IP pinning;
    - TLS and connected-peer validation;
    - redirect refusal;
    - the existing size and timeout limits, SSRF protections and local/test profile boundaries.

    `AGENT_CARD_PATH` comes from `SA/src/shared/cards.ts`. Make no Registry change, and add no
    networking dependency.
  - **Validation:** the existing `validateAgentCard` (`@aen/registry/a2a/validateCard`);
  - the endpoint equality check;
  - the order-extension check against the pinned A2A `AgentExtension` definition.

  It returns a bounded reason. This makes T026 pass.
- [X] T028 Implement the shared send pipeline in `SA/src/personal/order/client.ts`, as plan §3 steps
  1–6:
  1. `registry.getActiveProfile(seller_agent_id)` (ACTIVE plus `selectEndpoint`; `endpointChanged`
     is recorded);
  2. `cardCheck`;
  3. a token;
  4. a committed transaction that inserts the `outbound_message` body and updates `buyer_order`
     (`ORDER_REQUESTED`). The card check (step 2) always runs before this step, so nothing is
     recorded as sent for a blocked message;
  5. send, with at most 2 transport attempts of the identical body. Every attempt carries header
     `A2A-Extensions: ORDER_A2A_EXTENSIONS_HEADER` and a body whose `params.message.extensions` is
     `[order URI]`. Both mechanisms are always present (a2a-order-mapping.md §2);
  6. validate the response: the A2A `Send Message Response` schema, `validateOrderPayload`, `task.id`
     ≠ the negotiation task, `contextId` equals the negotiation's, `status.message.extensions` is
     exactly `[order URI]`, `negotiationId` matches, and the result/state pairing per
     a2a-order-mapping.md §4.

  The bounded failure reasons are those of Feature 002 `FailureReason` plus the D-052 reasons. With
  no valid response, it records `ORDER_REQUEST_UNCONFIRMED` and leaves `response_json` NULL (R-7).
  The pipeline is exercised by the story tests.

**Checkpoint:** migration v2, the card, routing, repositories and the client pipeline are in place.
The Feature 002 suite still passes. Run it now.

---

## Phase 3: User Story 1 — Buyer places an order from an agreed negotiation (P1) 🎯 MVP

**Goal:** an `AGREED` negotiation becomes a `PLACED` order. The terms are copied from the agreement,
stock is decremented once in the same transaction, and the buyer confirms the order.

**Independent test:** after `agreedNegotiation`, run `order place`. Check:
- the order exists on both sides with the agreed terms and the negotiation ID;
- stock went down by exactly q;
- the order is `LIVE`, and carries the not-paid notice.

### Tests for User Story 1

- [X] T029 [P] [US1] Write integration tests in `SA/test/integration/orderPlace.test.ts` (Q1, SC-001,
  SC-002):
  - The happy path ends in `TASK_STATE_COMPLETED`, with `result: PLACED`.
  - The order carries the agreed product, name, unit, quantity, unit price and total.
  - Stock is S − q.
  - Both agents record it within 10 s.
  - The buyer's `buyer_order.request_state` is CONFIRMED.
  - `orderWindowEndsAt` = `agreedAt` + 24 h.
  - The notice is present.
  - After the owner changes the list and floor price post-agreement, the order still uses the agreed
    price (US1-AC4).
  - The new task has a new ID and the negotiation's `contextId`, and the status message has
    `referenceTaskIds = [negotiation taskId]` and `extensions = [order URI]`.
  - The HTTP response has no `A2A-Extensions` header (none is defined by v1.0.1).
  - The buyer rejects, as `INVALID_SELLER_RESPONSE`, a seller test-double response whose
    `status.message.extensions` is missing or different.
- [X] T030 [P] [US1] Write security and contract tests in `SA/test/security/orderInput.test.ts` (Q2,
  FR-002):
  - A request whose payload carries `productId`, `quantity`, `unitPrice` or `totalPrice` → `-32602`
    `ORDER_CONTRACT_INVALID`, no task, and no state change.
  - A request whose `Message.metadata` carries terms → the terms are ignored, and the order uses the
    agreement.
  - No owner ID is accepted anywhere.
  - A missing, invalid, expired or wrong-audience token, or a non-ACTIVE caller → the Feature 002
    401, 403 or 503, with no order state (US2-AC3).
- [X] T031 [P] [US1] Write an integration test in `SA/test/integration/orderDispute.test.ts` (Q16,
  US1-AC5, FR-016). A seller test double returns an order with a different unit price. The buyer
  records DISPUTED with `ORDER_TERMS_MISMATCH` and `buyer_order.mismatch_json`. The agreed terms and
  the reported values are both kept, and the CLI never shows the order as matching.

### Implementation for User Story 1

- [X] T032 [US1] Implement `placeOrder(ctx, message, payload)` in `SA/src/market/order/engine.ts`. It
  is synchronous and runs inside the caller's transaction:
  - resolve the caller-scoped negotiation;
  - check the correlation;
  - run the fixed check sequence (data-model.md §4, checks 3–7);
  - call `decrementStock`;
  - `insertOrder`, with `market_order.agreed_at` from `agreedAtOf` and terms from the negotiation and
    agreed offer;
  - build the terminal task and call `insertOrderTask`;
  - append the events `STOCK_CHECKED`, `ORDER_PLACED`, `STOCK_DECREMENTED` (with before and after)
    and `MESSAGE_SENT`.

  The refusal branches build a `TASK_STATE_REJECTED` task and append `ORDER_REFUSED`. The reason
  logic is completed in US2 and US4; this task implements the sequence frame and the `PLACED` path.

  **As implemented (2026-12-12):** at the owner's instruction, the US1 business behaviour includes
  availability and stock refusals. So T032 implements checks 1, 2, 3, 5, 6 and 7:
  - caller-scoped resolution with the uniform `-32001`;
  - correlation;
  - `NEGOTIATION_NOT_AGREED`;
  - `ALREADY_ORDERED`;
  - `PRODUCT_REMOVED`;
  - `INSUFFICIENT_STOCK`, through the conditional decrement.

  **Check 4, the 24-hour window, is not enforced until T039 (US2).**
- [X] T033 [US1] Implement `place(negotiationId)` in `SA/src/personal/order/client.ts`:
  - local refusals (unknown or not `AGREED`; copy already ordered; an unconfirmed message exists);
  - a new `messageId` per logical attempt;
  - the `PLACE_ORDER` send through the pipeline;
  - on a response: record the copy, compare (T025), and append `ORDER_CONFIRMED` or
    `ORDER_DISPUTED`.
- [X] T034 [US1] Implement `SA/src/cli/order.ts` and `SA/src/cli/orderCommand.ts`, with the `place`
  subcommand (contracts/cli.md: output lines, not-paid notice, exit codes 0/1/2, `--config` per
  D-043).

  Make T029–T031 pass.

**Checkpoint:** the MVP. One agreement can be ordered end to end.

---

## Phase 4: User Story 2 — Only genuine, owned agreements can become orders (P1)

**Goal:** the order is refused unless the negotiation exists, is the caller's, is `AGREED` and is
inside the 24-hour window.

**Independent test:** each invalid case gives a stable refusal, no order and unchanged stock.

### Tests for User Story 2

- [X] T035 [P] [US2] Write security tests in `SA/test/security/orderOwnership.test.ts` (Q3):
  - an unknown negotiation and another buyer's negotiation give an identical `-32001` /
    `NEGOTIATION_NOT_FOUND` (same body apart from the JSON-RPC id);
  - a correlation mismatch on the caller's own negotiation (wrong `contextId` or `referenceTaskIds`)
    → `-32602` `ORDER_CORRELATION_MISMATCH`;
  - no task is created and no stock changes.
- [X] T036 [P] [US2] Write integration tests in `SA/test/integration/orderNotAgreed.test.ts` (Q4,
  US2-AC1). Negotiations that are `REJECTED`, `NO_AGREEMENT`, `EXPIRED`, `CANCELED`, `FAILED`, or
  still open (`OFFERED`) → `TASK_STATE_REJECTED`, `REFUSED` / `NEGOTIATION_NOT_AGREED`, with no
  order.
- [X] T037 [P] [US2] Write integration tests in `SA/test/integration/orderWindow.test.ts` (Q5, OD-5,
  FR-009a), with the D-046 test clock on the Market store:
  - at `agreedAt` + 24 h − 1 ms → `PLACED`;
  - at exactly `agreedAt` + 24 h, and later → `AGREEMENT_ORDER_WINDOW_EXPIRED`;
  - the negotiation is still `AGREED`, and the allowance isn't consumed (no `market_order` row);
  - no operation extends the window;
  - production entry points pass no clock (the existing D-046 checks still pass).
- [X] T038 [P] [US2] Write integration tests in `SA/test/integration/agreedAt.test.ts` (Q6, D-049).
  For a fresh agreement:
  - `market_order.agreed_at` equals the seller negotiation `updated_at`;
  - it equals the buyer's stored `OUTCOME.decidedAt` (from `outbound_message.response_json`);
  - the seller `NEGOTIATION_STATE_CHANGED` (`to: AGREED`) `occurred_at` is at or after it and less
    than 1 s later;
  - attempting to UPDATE the `AGREED` row aborts (the Feature 002 trigger).

### Implementation for User Story 2

- [X] T039 [US2] Complete checks 1–5 in `SA/src/market/order/engine.ts`. Checks 1, 2, 3 and 5 exist
  since T032. This task adds check 4, the window, and makes the US2 tests pass:
  - uniform not-found (no task);
  - correlation mismatch;
  - `NEGOTIATION_NOT_AGREED`;
  - the window `store.now() < agreedAt + ORDER_WINDOW_MS`;
  - `ALREADY_ORDERED`, with the existing order. It answers for `PLACED` and `CANCELED` orders alike.

  Each refusal appends `ORDER_REFUSED` with its reason. Make T035–T038 pass.
- [X] T040 [US2] In `SA/src/personal/order/client.ts`, map the refusals:
  - `REFUSED`, with `buyer_order.last_refusal_reason`;
  - `-32001` → REFUSED / `NEGOTIATION_NOT_FOUND`.

  Refused agreements stay orderable locally while the seller allows it. Print the reasons in
  `SA/src/cli/orderCommand.ts`.

  **As implemented (2026-12-12):** only `-32001` / `NEGOTIATION_NOT_FOUND` maps to `REFUSED` (exit
  0). Other definitive errors (contract, correlation, HTTP 401/403/503) are `FAILED` (exit 1). In
  both cases the copy records the reason and stays orderable. Tests:
  `SA/test/integration/orderClientRefusals.test.ts`.

---

## Phase 5: User Story 3 — Inventory stays correct under duplicates and concurrency (P1)

**Goal:** no duplicate orders, no double decrements and no oversell. Owner stock edits are safe
(OD-9).

**Independent test:** repeated and concurrent requests, plus concurrent owner edits, give exact
order counts and final stock.

### Tests for User Story 3

- [X] T041 [P] [US3] Write integration tests in `SA/test/integration/orderIdempotency.test.ts` (Q10,
  SC-005, FR-011):
  - 10 parallel sends of an identical `PLACE_ORDER` (same `messageId`) → one order, one
    `STOCK_DECREMENTED` and 9 `DUPLICATE_MESSAGE_REPLAYED`, and every response is identical;
  - 10 new-`messageId` requests for the same agreement → one order, 9 `ALREADY_ORDERED`, and one
    decrement;
  - a `messageId` reused with a different payload → `MESSAGE_ID_REUSED`;
  - a duplicate of a refused request replays the refusal, while a new `messageId` after the cause is
    fixed is placed (R-7).
- [X] T042 [P] [US3] Write concurrency tests in `SA/test/integration/orderConcurrency.test.ts` (Q9,
  SC-004), with the D-041 rate-policy seam. Stock S, and at least 10 distinct agreements whose
  quantities sum to more than S, sent in parallel and repeated 20 runs. Each run asserts:
  - stock is never below 0, and every response is `PLACED` or `INSUFFICIENT_STOCK`;
  - the placed total is at most S;
  - final stock = S − the placed total;
  - the count of `STOCK_DECREMENTED` events equals the placed count.
- [X] T043 [P] [US3] Write owner catalog tests in `SA/test/integration/catalogExpectedStock.test.ts`
  for OD-9 and FR-030a–FR-030d. These are the owner-required cases, each its own test:
  1. **Metadata only:** an existing product's name, unit or prices are updated without `--stock`, and
     stock is unchanged.
  2. **Matching expected value:** an existing-product stock update with `--expected-stock` equal to
     the persisted stock is applied.
  3. **Missing expected value:** changing existing stock without `--expected-stock` gives 400, with
     nothing changed. The CLI exits 2.
  4. **Stale expected value:** the stock changed in between → 409 `STOCK_CHANGED` with
     `currentStockQuantity`.
  5. **No partial update after a mismatch:** a stale `put` that also changes name and prices leaves
     every column, `removed_at` and the event log unchanged.
  6. **Re-add keeps restored stock:** re-adding a removed product without `--stock` keeps the stock
     that a Q-R1 cancellation restored. It is set up through a real order and cancellation once US7
     exists; until then, through a direct `restoreStock` call.
  7. **Concurrency:** owner stock updates and order placement run concurrently from a second process
     (`test/support/storeChild.ts`) during an order burst. All writes serialize, final stock equals
     the sequential result, any stale `put` gets `STOCK_CHANGED`, and stock is never negative.

  Also tested:
  - new-product creation is unchanged (`--stock` required, `--expected-stock` refused);
  - stock validation is unchanged (integer ≥ 0).
- [X] T044 [P] [US3] Update the existing owner-catalog contract coverage in
  `SA/test/integration/catalog.test.ts`, and the OpenAPI audit in `SA/test/support/contractAudit.ts`,
  for the amended `PUT` schema:
  - `stockQuantity` is optional for existing products;
  - `expectedStockQuantity` is added;
  - there is a 409 `STOCK_CHANGED` response.

  Existing scenarios that re-put an existing product with a new stock value gain
  `expectedStockQuantity`. Every other Feature 002 scenario passes unchanged.

### Implementation for User Story 3

- [X] T045 [US3] Amend
  `specs/002-a2a-agent-interaction-negotiation/contracts/market-agent-owner.openapi.yaml`:
  - optional `stockQuantity` for existing products;
  - `expectedStockQuantity`;
  - 409 `STOCK_CHANGED` with `currentStockQuantity`;
  - a description line "Amended by Feature 003 OD-9 / D-050".

  Lint it with `npx redocly lint`.
- [X] T046 [US3] Implement OD-9 in `SA/src/market/catalog/repository.ts` (`upsertProduct`) and
  `SA/src/market/catalog/routes.ts`, as data-model.md §1.4 describes:
  - one `BEGIN IMMEDIATE` transaction;
  - the expected-stock comparison before any write;
  - `STOCK_CHANGED` throws, so nothing is written;
  - stock kept when omitted for an existing product;
  - the new-product path unchanged;
  - `CATALOG_PRODUCT_UPSERTED` gains `stockChanged`.

  The owner-auth Registry call stays before the transaction. Make T043 and T044 pass.
- [X] T047 [US3] Update `SA/src/cli/catalog.ts` and `SA/src/cli/catalogCommand.ts`: optional `--stock`
  for existing products, `--expected-stock`, and usage errors per contracts/cli.md. Print the
  current stock on `STOCK_CHANGED`.
- [X] T048 [US3] Make sure T041 and T042 pass. If either fails, fix only the order path in
  `SA/src/market/order/engine.ts` or `SA/src/market/a2a/handler.ts`, keeping the single-transaction
  rule (D-050).

  **Result (2026-12-12):** no order-path change was needed. The one failure was a test error: it
  compared full JSON-RPC envelopes, whose `id` is the caller's own per request. It now compares
  `result`.

  **Implementation notes:**
  - OD-9 rule violations are distinct 400 codes: `STOCK_REQUIRED`, `EXPECTED_STOCK_REQUIRED` and
    `EXPECTED_STOCK_NOT_ALLOWED`. The CLI maps them to exit 2. `STOCK_CHANGED` is 409 with
    `currentStockQuantity`, and the CLI exits 1 and prints it.
  - The test helper `putProduct` sends the current stock as `expectedStockQuantity` on re-puts.

---

## Phase 6: User Story 4 — Product removal and insufficient stock are refused transparently (P1)

**Goal:** stable `PRODUCT_REMOVED` and `INSUFFICIENT_STOCK` refusals, with no partial order. The
agreement stays orderable.

**Independent test:** a removed product and an understocked product each give a refusal, unchanged
stock and recorded events on both sides.

### Tests for User Story 4

- [X] T049 [P] [US4] Write integration tests in `SA/test/integration/orderRefusals.test.ts` (Q7, Q8):
  - a product removed while stock remains → `PRODUCT_REMOVED`, no substitute, stock unchanged, and
    the negotiation and terms unchanged;
  - the owner re-adds it → placeable at the agreed terms (A-7);
  - stock below q → `INSUFFICIENT_STOCK`, no partial order;
  - the owner restocks (with `--expected-stock`) → a new attempt is placed within the window;
  - stock set to 0 → `INSUFFICIENT_STOCK`;
  - both agents record the request and the refusal, and neither shows an order (US4-AC4).

### Implementation for User Story 4

- [X] T050 [US4] Complete checks 6–7 in `SA/src/market/order/engine.ts`. They exist since T032; this
  task makes the US4 edge-case tests (T049) pass and fixes anything they reveal:
  - `PRODUCT_REMOVED` comes from `catalog_product.removed_at`;
  - `INSUFFICIENT_STOCK` comes from the conditional decrement changing zero rows on an active
    product;
  - `STOCK_CHECKED` records `available`, `required` and `productActive`.

  Make T049 pass.

  **Result (2026-12-12): test-only.** The checks from T032 already met every T049 criterion, so no
  production code changed. To show the tests detect real faults, two temporary engine mutations were
  run and reverted:
  - removed-product check disabled → 2 of 6 tests fail;
  - stock condition removed from the decrement → 3 of 6 tests fail.

  Both files were then restored byte-identical.

---

## Phase 7: User Story 5 — Buyer and seller observe orders and their status (P2)

**Goal:** `GET_ORDER` status, buyer reconciliation after a lost response, buyer list, and the owner
order listing.

**Independent test:** after placing and refusing orders, `order status` and `orders list` match the
records, and an unconfirmed request reconciles correctly.

### Tests for User Story 5

- [X] T051 [P] [US5] Write integration tests in `SA/test/integration/orderStatus.test.ts` (US5-AC1,
  AC4):
  - `GET_ORDER` returns `FOUND` with the current status, or `NO_ORDER`, both as
    `TASK_STATE_COMPLETED`;
  - it records `ORDER_STATUS_REPORTED` and `ORDER_STATUS_OBSERVED`;
  - another buyer's negotiation → `-32001`.
- [X] T052 [P] [US5] Write integration tests in `SA/test/integration/orderReconcile.test.ts` (Q15,
  FR-031, R-7). The cases:
  - **Processed, response lost:** the test delivers a recorded `outbound_message` body directly to
    the seller, leaving the buyer's copy unconfirmed. `order status` resends the same `messageId`
    once → the replay, and the copy becomes `CONFIRMED`.
  - **Seller stopped:** `order place` makes at most 2 attempts and stays unconfirmed (exit 1, never
    reported as placed or refused). A second `place` is refused locally. After restart, `status`
    resends and places.
  - **Lost response after a refusal:** replays the refusal.
  - **Bounds:** at most 1 stored-message resend per `status`.
- [X] T053 [P] [US5] Write security tests in `SA/test/security/ownerOrders.test.ts` (Q18, FR-018):
  - `GET /owner/v1/orders` works for the Registry-verified owner, with an optional `status` filter;
  - no credential → 401;
  - another owner → 404;
  - an invalid filter → 400;
  - Registry down → 503;
  - the response is valid against `market-agent-owner-orders.openapi.yaml`;
  - the not-paid notice is present;
  - no cancel route exists (`DELETE` or `POST` → 404 or 405).
- [X] T054 [P] [US5] Lint `specs/003-order-management/contracts/market-agent-owner-orders.openapi.yaml`,
  and add it to the OpenAPI validation helper used by contract tests (`SA/test/support/openapi.ts`).

### Implementation for User Story 5

- [X] T055 [US5] Implement `getOrder()` in `SA/src/market/order/engine.ts`. It is read-only on
  orders and stock, records the `order_task` and `ORDER_STATUS_REPORTED`, and returns `FOUND` or
  `NO_ORDER`.
- [X] T056 [US5] Implement `status(negotiationId)` in `SA/src/personal/order/client.ts`:
  - resend the stored unconfirmed body once, with a fresh token;
  - then send `GET_ORDER` with a new `messageId`;
  - update the copy only from validated responses;
  - record contradictions with `recordDispute`.

  Add the `status` and `list` subcommands to `SA/src/cli/orderCommand.ts`.
- [X] T057 [US5] Implement `SA/src/market/order/routes.ts` (`GET /owner/v1/orders`), reusing the
  catalog owner-auth helper from `SA/src/market/catalog/routes.ts` without changing it. Register it
  in `SA/src/market/server.ts`. Add `SA/src/cli/orders.ts` and `SA/src/cli/ordersCommand.ts`.

  Make T051–T054 pass.

  **Result (2026-12-18):** T051–T054 pass (`orderStatus` 14, `orderReconcile` 4, `ownerOrders` 16
  tests). The full agents suite has 58 files and 577 tests, all passing; the Registry suite has 544,
  all passing. Notes for review:
  - **Owner auth reuse (T057).** The catalog owner check was a closure inside
    `registerCatalogRoutes`. It is now the exported `authorizeOwner`, and `problem` is exported too.
    Its behaviour is unchanged: the catalog tests pass as before. The orders route calls it.
  - **Pending requests (T056).** `unconfirmed()` now counts only PLACE_ORDER and CANCEL_ORDER. An
    unanswered GET_ORDER is read-only, so it neither blocks `place` nor gets resent.
  - **Result pairing (T056).** The buyer now also checks that a result belongs to the request type
    (a2a-order-mapping.md §4). For example, PLACED answering GET_ORDER is an invalid answer.
  - **`status` exit code (T056).** It exits 1 while a PLACE_ORDER is still unconfirmed, even if the
    seller answered NO_ORDER (contracts/cli.md: unconfirmed → 1).
  - **Contradictions (T056).** When the copy already holds an order, a contradicting answer (other
    terms, another order ID, NO_ORDER, or a status the buyer could not have caused) is recorded only
    as a dispute; the copy keeps its values. `ORDER_DISPUTED` carries `ORDER_TERMS_MISMATCH` only
    when a term differs. No new reason code was added.
  - **CANCEL_ORDER reconciliation** is left to T066. `status` resends only a pending PLACE_ORDER.
  - **Seller-stopped simulation (T052).** The test helper `interruptMarketA2A` resets every A2A POST
    before processing while the card stays served. This is a stopped A2A endpoint, not a process
    restart; persistence across restarts is already covered by `processes.test.ts`.
  - **Mutation checks.** Three temporary mutations were each caught, then reverted byte-identical:
    no resend → 4 failures; contradiction overwrites the copy → 1; no owner check → 6.

---

## Phase 8: User Story 6 — The timeline shows the order lifecycle (P2)

**Goal:** order events from both agents appear after the negotiation in the existing timeline. They
are labelled, and contain no secrets.

**Independent test:** after a negotiation, an order and a cancellation, the timeline shows the order
events in order, correlated by negotiation and order ID.

### Tests for User Story 6

- [X] T058 [P] [US6] Extend `SA/test/integration/timeline.test.ts` (US6, SC-006, SC-008):
  - export both stores and merge them;
  - the order events follow the negotiation events, in the order `ORDER_REQUESTED` → `STOCK_CHECKED`
    → `ORDER_PLACED` / `STOCK_DECREMENTED` → `ORDER_CONFIRMED` (and later the cancellation events);
  - the table has an `order` column;
  - `--order <id>` filters, and `--negotiation <id>` includes order events;
  - both agents record the same result for placed and refused requests;
  - Feature 002 timeline outputs are unchanged apart from the added column.
- [X] T059 [P] [US6] Write security tests in `SA/test/security/orderEvents.test.ts` (Q19, SC-007,
  FR-028):
  - every order event is `LIVE`;
  - a full scenario's exports and logs contain no token-, key- or credential-shaped strings;
  - no event type, summary key or value says or implies paid, shipped or delivered.

### Implementation for User Story 6

- [X] T060 [US6] Update `SA/src/cli/timelineCommand.ts` and `SA/src/cli/eventsCommand.ts`: add the
  order column, the `--order` filter and the `orderId` export field. Merge order and truth-label
  handling are unchanged. Make T058 and T059 pass.

  **Result (2026-12-18):** T058 and T059 pass (`timeline` 21 tests, `orderEvents` 9). The full
  agents suite has 59 files and 598 tests, all passing; the Registry suite has 544, all passing.
  - **Red first.** Before T060, exactly 6 timeline tests failed: the column, `--order` and `orderId`
    validation. T059 passed before T060 because event recording already met its criteria; it is a
    guard test.
  - **Table.** ORDER ID is a new column after NEGOTIATION ID. It shows `-` when an event has no order
    ID, which includes every Feature 002 event.
  - **`--order <id>`.** Keeps only events whose `orderId` equals it, and combines with `--negotiation`
    (both must match). Events recorded before an order exists carry no order ID, so they appear only
    under `--negotiation`: the buyer's `ORDER_REQUESTED`, the seller's `STOCK_CHECKED`, and refusals.
  - **Validation.** A record without `orderId` (a pre-Feature 003 export) stays valid. A non-string,
    non-null `orderId` is rejected as "not an event record".
  - **Export.** `events export` already wrote `orderId` (T008); only its header comment changed.
  - **Feature 002 compatibility.** The timeline output for a fixed Feature 002 export was captured
    from the pre-T060 code and pinned in the test. The table output differs only by the inserted
    column, and the NDJSON output is byte-identical.
  - **Not done here.** The cancellation events in the timeline are left to US7 (T061–T066). The
    `--order` row in `services/agents/README.md` is left to T071.

---

## Phase 9: User Story 7 — Buyer's owner cancels a placed order (P2)

**Goal:** a `CANCEL_ORDER` business request in a new task. It moves `PLACED` → `CANCELED`, restoring
stock exactly once in the same transaction, even for a removed product (Q-R1). The order is never
replaced.

**Independent test:** place, cancel, and repeat the cancellation sequentially and concurrently.
Check status `CANCELED`, stock + q exactly once, and that the agreement can't be ordered again.

### Tests for User Story 7

- [X] T061 [P] [US7] Write integration tests in `SA/test/integration/orderCancel.test.ts` (Q11,
  US7-AC1/2/5, FR-020–FR-020c):
  - cancel → `TASK_STATE_COMPLETED` `CANCELED`, stock + q, and `ORDER_CANCELED` and `STOCK_RESTORED`
    (before and after) on the seller, `ORDER_CANCELED` on the buyer;
  - a repeat with the same `messageId` → replay;
  - a new `messageId` → `ALREADY_CANCELED`, stock unchanged;
  - `PLACE_ORDER` afterwards → `ALREADY_ORDERED` with the `CANCELED` order;
  - another buyer's or an unknown order → uniform `-32001` `ORDER_NOT_FOUND`;
  - an order ID from a different negotiation → `-32001`.
- [X] T062 [P] [US7] Write concurrency tests in `SA/test/integration/orderCancelConcurrency.test.ts`
  (SC-005a). Per run: 10 sequential and 10 parallel `CANCEL_ORDER` requests for one `PLACED` order,
  with mixed `messageId`s. Exactly one `STOCK_RESTORED`, final stock S, and every response reports
  `CANCELED`. Repeat 20 runs.
- [X] T063 [P] [US7] Write integration tests in `SA/test/integration/orderCancelRemoved.test.ts` (Q12,
  Q-R1, FR-020e):
  - remove the product after placement, then cancel → stock restored once to the existing record;
  - `removed_at` is unchanged, `PLACE_ORDER` for another agreement on that product →
    `PRODUCT_REMOVED`, and negotiation quotes still see it as removed;
  - the owner re-adds it with no `--stock` → the restored stock is available;
  - a repeat cancellation never restores again.

  This also completes T043 case 6 with a real cancellation.
- [X] T064 [P] [US7] Extend `SA/test/contract/orderTasks.test.ts` (Q13, US7-AC6/7):
  - `CancelTask` on the order-creation task → `-32002`, with the order still `PLACED` and stock
    unchanged;
  - the seller owner has no cancellation route or command.

### Implementation for User Story 7

- [X] T065 [US7] Implement `cancelOrder()` in `SA/src/market/order/engine.ts`:
  - resolve the negotiation and the order, scoped to the caller;
  - `markCanceled`;
  - if exactly one row changed, `restoreStock`. Append `ORDER_CANCELED` and `STOCK_RESTORED` with
    before, after and `productRemoved`;
  - otherwise answer `ALREADY_CANCELED`;
  - build the task and call `insertOrderTask`.

  The response is stored in `processed_message` in the same transaction.
- [X] T066 [US7] Implement `cancel(negotiationId)` in `SA/src/personal/order/client.ts`:
  - local refusals (no confirmed order ID; an unconfirmed cancellation pending);
  - a repeat with a confirmed `CANCELED` copy → exit 0 without contacting the seller;
  - `buyer_order.cancel_state` transitions.

  Add the `cancel` subcommand to `SA/src/cli/orderCommand.ts`. Make T061–T064 pass.

  **Result (2026-12-18):** T061–T064 pass: `orderCancel` 17 tests, `orderCancelConcurrency` 25 runs,
  `orderCancelRemoved` 4, `orderTasks` 7, and `catalogExpectedStock` with case 6 now done through a
  real cancellation. The full agents suite has 62 files and 646 tests, all passing; the Registry suite
  has 544, all passing.
  - **Red first.** Before T065/T066, 47 of the new and extended tests failed.
  - **Mutation checks.** Each was caught, then reverted byte-identical:
    - restoring stock on ALREADY_CANCELED → all 25 concurrency runs fail, plus 1 cancel test;
    - restoration clearing `removed_at` → 4 Q-R1 tests fail;
    - the buyer accepting a contradicting answer → 2 tests fail.
  - **Concurrency (T062).** 20 runs over HTTP, each with 10 sequential and 10 parallel requests using
    mixed messageIds; the parallel burst goes first on odd runs. 5 more runs add a second OS process
    that handles its own cancellations through the real A2A handler on the same store
    (`storeChild a2a-burst`). Every run: one STOCK_RESTORED, final stock S, exactly one winning
    messageId (CANCELED, repeated by its replays), and every other answer ALREADY_CANCELED.
  - **Rollback (T061).** A temporary SQLite trigger aborts the restoration. The answer is -32603, the
    order stays PLACED, and nothing is recorded (no task, duplicate record, event or stock change).
    The same messageId then cancels once.
  - **Seller errors.** All not-found cases (an unknown negotiation, another buyer's, an unknown order,
    or another negotiation's order) answer -32001 ORDER_NOT_FOUND, as data-model.md §4 says.
  - **Buyer client (T066).**
    - **Local precondition.** `cancel` needs an order ID in the copy, which is written only from a
      validated seller answer. A DISPUTED copy that holds an order ID may still be canceled.
    - **Contradictions.** A contradicting answer (another order ID, other terms, or an order not
      reported CANCELED) is a dispute; cancel_state stays REQUESTED and is never CONFIRMED.
    - **Refusals and failures.** A -32001 ORDER_NOT_FOUND answer sets cancel_state to REFUSED and exits
      1. HTTP 401/403/503 and any other definitive JSON-RPC error set cancel_state to FAILED
      (`ORDER_REQUEST_FAILED`, exit 1); neither is auto-resent, and an explicit retry uses a new
      messageId. A lost or invalid response stays REQUESTED (clarified 2026-12-18).
    - **Reconciliation.** `status` resends an unconfirmed CANCEL_ORDER exactly as it does a
      PLACE_ORDER: at most one resend, the oldest pending first. `unconfirmedOf` keeps a pending
      cancellation apart from a pending placement.

---

## Phase 10: Polish, documentation and regression

- [X] T067 [P] Write `SA/test/contract/orderMapping.test.ts`, a single table-driven test that asserts
  **both layers** (task state and `result` / `reason` / `order` presence) for every row of
  a2a-order-mapping.md §4, and every error row of §5. That includes the two separate rows
  `-32008` (required negotiation extension) and `-32602` / `ORDER_EXTENSION_NOT_ACTIVATED` (optional
  order extension, OD-10).
- [X] T068 [P] Write `SA/test/integration/orderPrereqs.test.ts` (Q22, FR-003). The seller is
  deactivated in the Registry before `order place`, `cancel` or `status` → no order message is sent,
  and `ACTIVE_CHECK_FAILED` / `COUNTERPART_NOT_ACTIVE` is recorded. The Registry is unavailable →
  `REGISTRY_UNAVAILABLE`, and nothing is sent.
- [X] T069 [P] Write the end-to-end process test `SA/test/integration/orderProcesses.test.ts`. It
  starts the issuer, Market Agent and Personal Agent as real processes with `--config` files, and
  runs the quickstart §2 walkthrough through the CLIs:
  - `catalog put`, `negotiate`, `order place`, `order status`, `order cancel` and `orders list`;
  - the `events export` and `timeline` checks.
- [X] T070 [P] Annotate `specs/002-a2a-agent-interaction-negotiation/clarifications.md` C-003 with
  "Amended for order operations only by Feature 003 D-052". Update
  `specs/002-a2a-agent-interaction-negotiation/contracts/agent-cards.md` to show the second extension
  entry (`required: false`, D-047) and the D-052 live-card consumption. Update
  `specs/002-a2a-agent-interaction-negotiation/contracts/cli.md` `catalog put` to reference the OD-9
  amendment. No other Feature 002 document changes.
- [X] T071 [P] Update `services/agents/README.md` and the root `README.md` with the
  `order` and `orders` commands, the `catalog put` amendment, and the truth labels: orders `LIVE`,
  never paid, fulfillment `SIMULATED`.
- [X] T072 [P] Update `TODO.md`: check only the order-management items that are implemented and
  tested. Keep payment, wallet, AP2, x402, MCP, settlement, Supplier Agent and fulfillment unchecked.
  Update the Feature 003 row in `specs/README.md`.
- [X] T073 Run the full validation from the root:
  - `npm run lint -w services/agents`, `npm run typecheck -w services/agents`,
    `npm test -w services/agents` and `npm test -w services/registry`;
  - `npx redocly lint` on both owner OpenAPI files;
  - `git diff --check`.

  Compare with the T001 baseline. Every Feature 001 and Feature 002 test must still pass; only tests
  amended by exactly these six owner-approved changes may change: `catalog.test.ts` (T044),
  `timeline.test.ts` (T058), and the designed amendments `events.test.ts`, `cards.test.ts`,
  `store.test.ts` and `a2a.test.ts` (recorded in `checklists/evidence.md`, "Feature 002 tests
  amended", with the T044 and T058 entries in the same file, and "Final pre-commit audit"). Feature 002 test-support files only gain capabilities. Record the actual results in
  `specs/003-order-management/checklists/evidence.md`.
- [X] T074 Write an evidence entry per success criterion SC-001 to SC-008, and per quickstart scenario
  Q1–Q22 (including Q21a), in `specs/003-order-management/checklists/evidence.md`. Each entry names the test file and
  test name and the observed result (for example SC-004: 20/20 runs). Nothing is marked met without
  test output (Constitution X).
- [X] T075 Scan for forbidden scope and secrets. Run `rg -n -i "wallet|x402|ap2|mcp|settle|paid|shipped|delivered"`
  over the changed source and docs, and confirm every match is a negative statement or a refusal.
  Confirm `git status` shows no real `*.env` file and that config examples hold placeholders only.
  Record the result in `specs/003-order-management/checklists/evidence.md`.

  **Result (2026-12-18), T067–T075:** recorded in checklists/evidence.md ("Finalization").
  - **Suites:** agents 65 files / 683 tests at finalization (final count after the review fixes: 67 /
    703, see evidence.md "Final pre-commit audit"); Registry 55 / 544 (unchanged).
  - **Static checks:** lint, typecheck and format clean in both packages; Redocly valid on all three
    OpenAPI files; `git diff --check` clean; no Registry change.
  - **Accepted clarifications applied:** the meaning of a confirmed order ID (cli.md); disputed
    cancellation shows "Manual review required" and is never resent (regression test added).
  - **SC-005:** gained a 10-request test for a `CANCELED` order.
  - **SC-008:** its 2-minute human-observer timing is not claimed.
  - **T067 finding:** `MESSAGE_ID_REUSED` keeps the Feature 002 `aen.negotiation` domain on the order
    path, by design. a2a-order-mapping.md §5 does not name that row's domain.

---

## Requirement traceability

| Requirement | Tests | Implementation |
|---|---|---|
| FR-001, FR-002 | T030, T005 | T006, T033 |
| FR-003, FR-003a | T068, T026 | T027, T028 |
| FR-004 | T030 | T022 (existing auth reused) |
| FR-005, FR-006 | T029, T035, T036, T037 | T032, T039 |
| FR-007 | T049 | T050 |
| FR-008, FR-013 | T019, T042, T043 | T020, T032, T046 |
| FR-009, FR-009a | T036, T037, T049 | T039, T050 |
| FR-010 | T029, T067 (deterministic table) | T032 |
| FR-011, FR-012 | T041 | T022, T039 |
| FR-014, FR-015 | T011, T013, T029 | T012, T014, T025 |
| FR-016 | T024, T031 | T025, T033 |
| FR-017 | T051 | T055, T056 |
| FR-018 | T053 | T057 |
| FR-019 | T005, T011, T059 | T006, T012 |
| FR-020, FR-020a–FR-020e | T061, T062, T063, T064 | T065, T066 |
| FR-021, FR-021a, FR-021b | T017, T021, T064, T067 | T018, T022 |
| FR-022 | T005, T015 | T006, T016 |
| FR-022a | T017, T026 (case 1), T067 | T018, T022, T028 |
| FR-023 | T067 | T032, T055, T065 |
| FR-024, FR-025 | T007, T009, T058 | T008, T010, T012, T014 |
| FR-026, FR-027 | T058, T059 | T060 |
| FR-028 | T059, T075 | T008 |
| FR-029 | T075 | All tasks (no shipped data) |
| FR-030, FR-030a–FR-030d | T043, T044 | T045, T046, T047 |
| FR-031, FR-032 | T052, T031 | T028, T056 |
| FR-033 | T001, T009, T073 | All tasks |
| SC-001, SC-002 | T029 | — |
| SC-003 | T035, T036, T037, T049 | — |
| SC-004 | T042 | — |
| SC-005, SC-005a | T041, T062 | — |
| SC-006, SC-008 | T058, T069 | — |
| SC-007 | T059 | — |
| D-050 (no network inside a transaction) | T023 | T022, T028, T046 |
| D-050 (migration preservation and rollback) | T009 | T010, T012, T014 |
| D-047 (both activation mechanisms; response `status.message.extensions`) | T017, T026 (case 1), T029 | T018, T028 |
| OD-10 / D-048 (`-32008` only for the required negotiation extension; `-32602` `ORDER_EXTENSION_NOT_ACTIVATED`) | T017, T067 | T018, T022 |
| D-052 (live card check, order-only) | T026 (cases 1–9) | T027, T028 |

## Dependencies and execution order

**Phases:**
- **Setup (T001–T004)** comes first. T001 must run before any source change.
- **Foundational (T005–T028)** blocks every story. Within it:
  - T005 → T006;
  - T007 → T008;
  - T009 needs T008 and T010, then T012 and T014;
  - T011 → T012;
  - T013 → T014;
  - T015 → T016;
  - T017 → T018;
  - T019 → T020;
  - T021 → T022, which needs T018 and T020;
  - T024 → T025;
  - T026 → T027;
  - T028 needs T018, T025 and T027;
  - T023 can be written early, but passes only once US1 and US3 exist.
- **US1 (T029–T034)** is first and is the MVP.
- **US2, US3 and US4** each depend on US1, because they extend `placeOrder`. They touch different
  checks but the same `engine.ts`, so their implementation tasks T039, T048 and T050 run
  sequentially. Their tests can be written in parallel.
- **US5** depends on US1.
- **US6** depends on US1. It is more complete after US7.
- **US7** depends on US1. T063 and T043 case 6 meet here.
- **Polish (T067–T075)** comes after all the stories. T073–T075 are last.

**Story completion order:** US1 → (US2, US3, US4) → US5 → US7 → US6 → Polish.

## Parallel examples

- **Foundational tests:** T005, T007, T009, T011, T013, T015, T017, T019, T021, T024 and T026 are in
  separate files.
- **US1:** T029, T030 and T031 together, then T032 → T033 → T034.
- **US3:** T041, T042, T043 and T044 together, then T045 ∥ T046 → T047 → T048.
- **US5:** T051, T052, T053 and T054 together, then T055 → T056 ∥ T057.
- **US7:** T061, T062, T063 and T064 together, then T065 → T066.

## Implementation strategy

1. **MVP:** Setup, Foundational, then US1. That gives one agreed negotiation ordered end to end, with
   an atomic decrement. Stop and validate.
2. **P1 hardening:** US2, US3 (including OD-9) and US4. All P1 safety properties (ownership, window,
   idempotency, concurrency, refusals) are then proven.
3. **P2:** US5 (status, reconciliation, owner listing), US7 (cancellation and Q-R1), then US6
   (timeline over the full lifecycle).
4. **Polish:** the mapping table test, processes, documentation, then regression and evidence.

## Feature 002 changes (complete list, all owner-approved)

| Area | Change | Decision |
|---|---|---|
| `agent_event` table | Rebuilt in migration v2 (extended CHECK, `order_id`). Every row preserved | D-050 (R-8) |
| `shared/eventTypes.ts`, `shared/events.ts` | Order event types; optional `orderId` on events and export | D-050 |
| `shared/a2a/envelope.ts`, `messages.ts`, `errors.ts` | Routing on `Message.extensions`; order builders; new error reasons. Negotiation path unchanged | D-047, D-048 |
| `shared/cards.ts` | Market card gains the order extension entry (`required: false`) | D-047 |
| `market/a2a/handler.ts` | Order dispatch; `GetTask` / `CancelTask` fall back to order tasks | D-048 |
| `market/catalog/*`, `cli/catalog*` and owner OpenAPI | `put` keep-on-omit, `expectedStockQuantity`, 409 `STOCK_CHANGED` | OD-9, D-050 |
| `cli/timelineCommand.ts`, `cli/eventsCommand.ts` | Order column, `--order` filter, `orderId` field | R-8 |
| C-003 (card source) | Live card fetched for order messages only | D-052 |
| Feature 002 docs | C-003 annotation, agent-cards contract, cli contract, owner OpenAPI | T045, T070 |

Unchanged: the negotiation contract, schema, messages, task-state mapping, expiry, token issuer,
Registry and Personal Agent card.
