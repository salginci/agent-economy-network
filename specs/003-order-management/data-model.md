# Data Model: Order Management (Feature 003)

These are additive migrations on the existing per-agent SQLite stores (Feature 002 D-037). Feature
002 tables, triggers and rows are not changed. The one exception is the `agent_event` rebuild, which
keeps every row (§3).

**Conventions (inherited):**
- Timestamps are ISO 8601 UTC with milliseconds, from `AgentStore.nowIso()`.
- Money is integer USD cents.
- Identifiers are UUIDs from `newId()`.
- Every table is `STRICT`.
- Append-only or immutable behaviour is enforced by triggers.

## 1. Market Agent store — migration v2

### 1.1 `market_order` (authoritative order; OD-6)

| Column | Type / constraint | Source |
|---|---|---|
| `order_id` | TEXT PRIMARY KEY | `newId()` |
| `negotiation_id` | TEXT NOT NULL **UNIQUE** REFERENCES `negotiation` | Request payload, resolved for the caller. UNIQUE = one order ever (OD-3) |
| `buyer_agent_id` | TEXT NOT NULL | The token's `sub` (also equals `negotiation.buyer_agent_id`) |
| `seller_agent_id` | TEXT NOT NULL | `store.agentId` |
| `product_id` | TEXT NOT NULL | `negotiation.product_id` |
| `product_name` | TEXT NOT NULL, 1–200 chars | Agreed `offer.product_name` (`current_offer_id`) |
| `unit` | TEXT NOT NULL, 1–32 chars | Agreed `offer.unit` |
| `quantity` | INTEGER NOT NULL, 1–10000 | `negotiation.quantity` |
| `currency` | TEXT NOT NULL CHECK = 'USD' | — |
| `unit_price_cents` | INTEGER NOT NULL > 0 | `negotiation.agreed_unit_price_cents` |
| `total_cents` | INTEGER NOT NULL, CHECK = `unit_price_cents * quantity` | `negotiation.agreed_total_cents` |
| `agreed_at` | TEXT NOT NULL | `negotiation.updated_at` of the `AGREED` row (research R-4) |
| `status` | TEXT NOT NULL CHECK IN ('PLACED','CANCELED') | OD-4 |
| `placed_at` | TEXT NOT NULL | Placement transaction time |
| `canceled_at` | TEXT NULL | Set once on cancellation |
| `creation_task_id` | TEXT NOT NULL UNIQUE | The order-creation task |
| `cancel_task_id` | TEXT NULL UNIQUE | The task that applied the cancellation |

**Constraints and triggers:**
- `CHECK ((status = 'CANCELED') = (canceled_at IS NOT NULL AND cancel_task_id IS NOT NULL))`.
- **`market_order_transition`:** an UPDATE is allowed only when `OLD.status = 'PLACED'` and
  `NEW.status = 'CANCELED'`, and every other column except `canceled_at` and `cancel_task_id` is
  unchanged. Anything else aborts, which enforces "cancel at most once; terms immutable" (OD-2).
- **`market_order_no_delete`:** orders are never deleted.
- There is no payment, shipping or delivery column (FR-019).

### 1.2 `order_task` (A2A tasks created by order messages)

| Column | Type / constraint | Notes |
|---|---|---|
| `task_id` | TEXT PRIMARY KEY | Server-generated (A2A §3.4.2) |
| `context_id` | TEXT NOT NULL | The negotiation's `context_id` |
| `buyer_agent_id` | TEXT NOT NULL | The caller. `GetTask` is scoped to it |
| `negotiation_id` | TEXT NOT NULL REFERENCES `negotiation` | — |
| `order_id` | TEXT NULL REFERENCES `market_order` | Set when an order is involved |
| `request_type` | TEXT CHECK IN ('PLACE_ORDER','CANCEL_ORDER','GET_ORDER') | — |
| `task_state` | TEXT CHECK IN ('TASK_STATE_COMPLETED','TASK_STATE_REJECTED') | Terminal on creation |
| `task_json` | TEXT NOT NULL, `json_valid` | The exact A2A Task returned. `GetTask` returns it |
| `created_at` | TEXT NOT NULL | — |

Immutable: no-update and no-delete triggers. `GetTask` looks up `negotiation.task_id` first, as in
Feature 002, then `order_task`. A task of another caller gives the uniform `-32001`.

### 1.3 Reused, unchanged

| Table | Use in Feature 003 |
|---|---|
| `catalog_product` | `stock_quantity` is decremented by placement and restored by cancellation. Removal stays a soft delete. A restore never touches `removed_at` (Q-R1). The existing `CHECK (stock_quantity >= 0)` is the backstop |
| `negotiation` | Read-only source of the agreement, its terms and `agreedAt`. Its triggers already forbid changes to final rows |
| `offer` | Read-only source of `product_name` and `unit` for the agreed offer |
| `processed_message` | Idempotency of order messages. Same key (caller, messageId), digest and stored response |

### 1.4 Owner catalog under OD-9 (option B, accepted)

No new column is needed. In one `BEGIN IMMEDIATE` transaction, `upsertProduct` for an existing
product (active or removed):
- reads the persisted `stock_quantity`;
- when a stock value is supplied:
  - requires an expected stock (otherwise a 400 validation error);
  - compares the two. If they differ, it throws `STOCK_CHANGED` before any write, so nothing is
    applied: no name, unit, price, stock or `removed_at` change, and no event;
- when no stock value is supplied, keeps `stock_quantity` as is. This covers a re-add after a Q-R1
  restore.

New products follow the Feature 002 path unchanged: a stock value is required, and no expected stock
is accepted. The event `CATALOG_PRODUCT_UPSERTED` adds `stockChanged` (boolean). Its existing summary
fields are kept, and `stockQuantity` reports the resulting stock.

## 2. Personal Agent store — migration v2

### 2.1 `buyer_order` (the buyer's copy; never authoritative)

There is one row per agreement, created on the first order request.

| Column | Type / constraint | Notes |
|---|---|---|
| `negotiation_id` | TEXT PRIMARY KEY REFERENCES `negotiation` | One order per agreement (OD-3) |
| `request_state` | TEXT CHECK IN ('REQUESTED','CONFIRMED','REFUSED','FAILED','DISPUTED') | Local placement request state (spec §4) |
| `last_refusal_reason` | TEXT NULL | Stable reason from the seller, or a local reason |
| `order_id` | TEXT NULL UNIQUE | Set from the seller's response |
| `observed_status` | TEXT NULL CHECK IN ('PLACED','CANCELED') | The seller's status as last observed |
| `reported_product_id`, `reported_product_name`, `reported_unit`, `reported_quantity`, `reported_unit_price_cents`, `reported_total_cents` | NULL until the first seller order | The seller's reported terms, kept as received |
| `agreed_at`, `order_window_ends_at`, `placed_at`, `canceled_at` | TEXT NULL | As reported by the seller |
| `cancel_state` | TEXT NOT NULL DEFAULT 'NONE' CHECK IN ('NONE','REQUESTED','CONFIRMED','REFUSED','FAILED') | The buyer owner's cancellation request |
| `mismatch_json` | TEXT NULL, `json_valid` | The differing fields when DISPUTED (FR-016) |
| `creation_task_id`, `cancel_task_id` | TEXT NULL | From the seller's tasks |
| `created_at`, `updated_at` | TEXT NOT NULL | — |

**Rules (deterministic code; spec FR-015 and FR-016, OD-6):**
- **Seller terms are written only from the seller.** The `reported_*`, `observed_status` and
  timestamp columns are written only from validated seller responses, never invented.
- **Mismatches are flagged, never resolved.** On every seller response that carries an order, the
  buyer compares the reported terms with its own `negotiation` agreed terms:
  - product, quantity, unit price and total;
  - the product name and unit, against its agreed offer row.

  If any differ, `request_state` becomes `DISPUTED`, `mismatch_json` records the field names with
  both values, and an `ORDER_DISPUTED` event is appended. Neither the agreed terms nor the reported
  values are overwritten to "fix" the difference.
- **Status changes are also compared.** A later observation whose status contradicts what the buyer
  knows also records a dispute observation, for example `PLACED` after the buyer received a confirmed
  `CANCELED`. Such a contradiction can only come from a faulty seller, because only the buyer can
  cancel.
- **No delete trigger.** An UPDATE trigger forbids changing `negotiation_id`, and forbids clearing or
  changing `order_id` once it is set.

### 2.2 Reused, unchanged

| Table | Use |
|---|---|
| `negotiation` | Read-only: `seller_agent_id`, `task_id`, `context_id`, `product_id`, `quantity`, the agreed prices, `current_offer_id` and `state = 'AGREED'` |
| `offer` | Read-only: the agreed offer's `product_name` and `unit` for the comparison |
| `outbound_message` | Every order message is recorded before sending. `response_json` NULL means unconfirmed. Its triggers already forbid changing the body and allow one response |

## 3. Events (both stores; migration v2 rebuild of `agent_event`)

**The rebuild and the preservation boundary:**
- **The one intentional exception.** The `agent_event` table definition changes: the event-type CHECK
  gains the order types, and one column is added, `order_id TEXT NULL`. Everything else in the table
  matches Feature 002 column for column.
- **Rows.** Every existing row keeps its persisted values and order: `seq`, `event_id`,
  `occurred_at`, `agent_role`, `agent_id`, `negotiation_id`, `message_id`, `event_type`,
  `truth_label`, and `summary_json` byte-for-byte. `order_id` is NULL on them.
- **Numbering.** New events continue at `max(seq) + 1`. AUTOINCREMENT state is carried over, so no
  `seq` is ever reused.
- **Recreated objects.** The existing index `agent_event_negotiation` and the triggers
  `agent_event_no_update` and `agent_event_no_delete` are recreated with identical definitions. One
  index is added: `agent_event_order (order_id, seq)`.
- **Unchanged objects.** Every other Feature 002 table, trigger and index is unchanged: its stored
  `sqlite_master` SQL is byte-identical.
- **Atomicity.** The rebuild runs entirely inside the v2 migration transaction. A failure leaves the
  v1 database exactly as it was.
- **Convergence.** A fresh installation and an upgraded installation end with the same schema.

Tests: tasks.md T009.

All new events carry `truth_label = 'LIVE'`.

| Event type | Agent | Summary (non-secret) |
|---|---|---|
| `ORDER_REQUESTED` | Personal | requestType, negotiationId, messageId, endpointChanged (boolean) |
| `ORDER_REQUEST_UNCONFIRMED` | Personal | requestType, messageId, failure (bounded reason) |
| `ORDER_CONFIRMED` | Personal | orderId, status, terms (cents), placedAt |
| `ORDER_REFUSED` | Market and Personal | requestType, reason, stock (Market: available, required); nothing is decremented |
| `ORDER_REQUEST_FAILED` | Personal | requestType, reason, code (HTTP status or JSON-RPC code); a received definitive error, not a seller refusal |
| `ORDER_DISPUTED` | Personal | the fields that differ, with the agreed and reported values |
| `ORDER_STATUS_OBSERVED` | Personal | orderId or null, status or `NO_ORDER` |
| `STOCK_CHECKED` | Market | productId, available, required, productActive |
| `ORDER_PLACED` | Market | orderId, negotiationId, terms, agreedAt, orderWindowEndsAt, notice (not paid) |
| `STOCK_DECREMENTED` | Market | productId, orderId, quantity, before, after |
| `ORDER_CANCELED` | Market and Personal | orderId, canceledAt |
| `STOCK_RESTORED` | Market | productId, orderId, quantity, before, after, productRemoved (boolean; Q-R1) |
| `ORDER_STATUS_REPORTED` | Market | orderId or null, status |

**Existing events, reused:**
- `MESSAGE_SENT` and `MESSAGE_RECEIVED`, with `payloadType` equal to the order type;
- `ACTIVE_CHECK_PASSED` and `ACTIVE_CHECK_FAILED`;
- `TOKEN_OBTAINED` and `TOKEN_REFUSED`;
- `AUTH_ACCEPTED` and `AUTH_REJECTED`;
- `DUPLICATE_MESSAGE_REPLAYED`.

No event type, field or value says or implies paid, shipped or delivered (FR-019, FR-027, SC-007).

## 4. Order lifecycle (Market Agent; spec §4)

```text
(no order) --PLACE_ORDER, all checks pass--> PLACED --CANCEL_ORDER (buyer)--> CANCELED (final)
(no order) --PLACE_ORDER, a check fails----> (no order) + ORDER_REFUSED event
```

**Placement checks** (the order is fixed; the first failure decides the reason):

| # | Check | Reason on failure |
|---|---|---|
| 1 | The negotiation exists for the caller | `-32001` / `NEGOTIATION_NOT_FOUND` |
| 2 | Correlation (`contextId`, `referenceTaskIds`) | `-32602` / `ORDER_CORRELATION_MISMATCH` |
| 3 | `state = 'AGREED'` | `NEGOTIATION_NOT_AGREED` |
| 4 | `now < agreedAt + 24 h` | `AGREEMENT_ORDER_WINDOW_EXPIRED` |
| 5 | No `market_order` exists for the negotiation | `ALREADY_ORDERED` (with the existing order) |
| 6 | `catalog_product.removed_at IS NULL` | `PRODUCT_REMOVED` |
| 7 | `stock_quantity >= quantity` | `INSUFFICIENT_STOCK` |

**Cancellation checks:**
1. The negotiation exists for the caller → otherwise `-32001` / `ORDER_NOT_FOUND`.
2. Correlation matches.
3. The order exists for that negotiation and caller, with the payload's `orderId` → otherwise `-32001`
   / `ORDER_NOT_FOUND`.
4. Status is `PLACED` → `CANCELED`. Otherwise it is already `CANCELED` → `ALREADY_CANCELED`, with no
   change.

**Buyer copy:**
- `request_state`: `REQUESTED` → `CONFIRMED` | `REFUSED` | `FAILED` | `DISPUTED`. `REFUSED` is a
  seller refusal; `FAILED` is a received definitive technical error (HTTP 401/403/503 or another
  JSON-RPC error; buyer-side only, with an `ORDER_REQUEST_FAILED` event). A `REFUSED` or `FAILED` row
  may go back to `REQUESTED` on an explicit new attempt (new messageId).
- `cancel_state`: `NONE` → `REQUESTED` → `CONFIRMED` | `REFUSED` | `FAILED`. `REFUSED` is only the
  seller's `ORDER_NOT_FOUND`; `FAILED` is a received definitive error (HTTP 401/403/503 or another
  JSON-RPC error). Both are buyer-side only and a later explicit cancel (new message ID) goes back to
  `REQUESTED`. A contradiction leaves it at `REQUESTED` and sets the dispute on `request_state`.
- `observed_status` follows the seller.

## 5. Validation rules summary

- Order-extension activation is checked before any state change. An order request needs the order
  URI in the `A2A-Extensions` header and `Message.extensions` exactly `[order URI]`. Otherwise it is
  refused with `-32602` `ORDER_EXTENSION_NOT_ACTIVATED`, and nothing is written to any table above
  (OD-10, FR-022a). `-32008` is reserved for the required negotiation extension.

- Buyer request payloads carry **only** `negotiationId` (and `orderId` for cancellation) besides the
  envelope. The schema has `additionalProperties: false`, so any product, quantity or price field is
  `ORDER_CONTRACT_INVALID` (FR-002).
- Seller responses are validated by the buyer against the A2A schema and `order-v1.schema.json`. The
  buyer also checks that the `negotiationId`, `contextId` and task-state pairing are consistent before
  anything is recorded.
