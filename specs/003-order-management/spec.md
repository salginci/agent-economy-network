# Feature Specification: Order Management

**Feature ID:** 003
**Feature Directory:** `specs/003-order-management`
**Feature Branch:** `feature/003-order-management`
**Created:** 2026-12-11
**Status:** Clarified and planned (2026-12-12). Owner decisions OD-1 to OD-10 and Q-R1 are recorded
(§12); architecture decisions D-047 to D-052 are accepted.
**Priority:** P0 (third foundation capability for the grocery marketplace demonstration)
**Depends on:**
- Feature 001 — Agent Registration & Discovery (merged).
- Feature 002 — A2A Agent Interaction & Negotiation (merged to `main` at `cde1f9b`).

Their capabilities are reused, not recreated.

**Input:** User description: "Feature 003 — Order Management: a Personal Agent creates an order from
an AGREED Feature 002 negotiation; the Market Agent authenticates the buyer, verifies negotiation
ownership and AGREED status, takes product, quantity and USD price only from its own persisted
negotiation record, checks current availability and inventory, creates a real order linked to the
negotiation ID and updates inventory atomically (no oversell, idempotent, concurrency-safe); both
agents observe order status; the timeline includes the order lifecycle. Real seller-managed data
only. No payment, wallets, AP2, x402, MCP or blockchain; an order is never shown as paid;
fulfillment is not implemented (SIMULATED)."

## 1. Problem statement

Feature 002 lets a Personal Agent and a Market Agent negotiate the USD price of a real product from
the seller's owner-maintained catalog, and records an `AGREED` outcome on both sides. An agreement
is not an order:
- it reserves and decrements nothing (Feature 002 FR-027, FR-027b);
- nothing yet turns it into a commitment the seller can honour from its actual inventory;
- the buyer cannot yet see whether the goods are really available.

The marketplace demonstration needs the next step: turning an agreement into a real order that the
seller accepts only when it can supply the agreed quantity. Its inventory must stay correct under
retries and concurrent buyers.

## 2. Goals

1. A buyer can turn one of its own `AGREED` negotiations into an order with the Market Agent that
   agreed it.
2. The order's commercial terms (product, quantity, USD unit and total price) are always the
   persisted agreed terms. The buyer can only point at an agreement; it cannot supply or change
   terms.
3. The Market Agent places an order only if the product is available and stock is sufficient at that
   moment. Placing the order and committing stock happen together or not at all. Inventory never
   goes negative and is never committed twice for the same request.
4. Both agents hold a consistent, observable view of the order and its status. The combined timeline
   shows the order lifecycle next to the negotiation that produced it.
5. Truth labels stay honest:
   - order handling and inventory changes are `LIVE`;
   - an order is never presented as paid;
   - physical delivery and fulfillment remain `SIMULATED` and are not performed in this feature.

## 3. Actors and responsibilities

| Actor | Responsibility |
|---|---|
| **Personal Agent** (buyer, client only) | On its owner's explicit request, asks the Market Agent to place an order for one of its own `AGREED` negotiations. Checks the counterpart is ACTIVE before every outgoing message. Records the request and the result. Verifies that the returned order terms equal its own persisted agreed terms. Retrieves order status. Still accepts no inbound business requests (Feature 002 FR-009a). |
| **Market Agent** (seller) | Authenticates the buyer and checks it is ACTIVE (Feature 002 FR-010). Verifies that the negotiation exists, belongs to the buyer and is `AGREED`. Takes the terms from its own negotiation record. Checks the 24-hour order window, product availability and stock. Atomically places the order and decrements stock, or refuses with a stable reason. Performs buyer-requested cancellations, restoring stock once. Persists the authoritative order record (OD-6) and records events. |
| **Buyer's owner** | Decides when to order an agreement, and when to cancel a `PLACED` order, through owner-invoked commands. Neither is ever automatic (assumption A-1). |
| **Seller's owner** | The only party who maintains the catalog and stock (Feature 002 FR-015a, I-3), authenticated through the existing Registry owner authentication. Sees the orders placed with their agent. Cannot cancel orders in this feature (OD-2). |
| **Local token issuer** (Feature 002, unchanged) | Issues short-lived agent tokens. Order requests use the same tokens and checks as negotiation messages. |
| **AEN Registry** (Feature 001, unchanged) | Source of truth for ACTIVE status and verified endpoints. It never carries, stores or relays orders. |
| **Observer** | Follows negotiations and their orders in the combined timeline. |

## Clarifications

### Session 2026-12-12

The owner answered OD-1 to OD-8 in full, and accepted the Q-R1 proposal the same day. They are
recorded here and in §12, and applied to the requirements, stories, lifecycle and refusal table
below.

- Q: When is stock reduced for an order (OD-1)? → A: Option A. Stock is decremented in the same
  atomic transaction that creates the authoritative order record. If stock is insufficient, no order
  is created, stock is unchanged, and the `AGREED` negotiation stays available for another attempt
  within its order-creation window.
- Q: Is order cancellation in scope, who may cancel, and when is stock restored (OD-2)? → A: Option
  B. The buyer's authenticated owner may cancel an order in `PLACED` status. The Market Agent performs
  the authoritative cancellation: status becomes `CANCELED` and the original quantity is restored to
  stock exactly once, atomically with the status change. Repeated cancellation is idempotent and never
  restores stock twice. A `CANCELED` order cannot be cancelled again. Seller-owner cancellation is not
  included. A placed and later cancelled order still counts as the agreement's one order and cannot be
  replaced.
- Q: How many orders can one agreement produce (OD-3)? → A: Option A. At most one order can ever be
  created from one `AGREED` negotiation, for exactly the negotiated quantity. Partial and multiple
  orders are out of scope. A refused attempt does not consume the agreement; a placed order consumes
  it, even if later cancelled.
- Q: Which order statuses exist (OD-4)? → A: Option A. Only `PLACED` and `CANCELED`. No `PAID`,
  `SHIPPED`, `DELIVERED`, `HELD` or `CONFIRMED` order status. A refused request creates no order; it is
  recorded as a request/refusal event, not as an order status.
- Q: For how long can an agreement be ordered (OD-5)? → A: Option B, 24 hours from the negotiation's
  authoritative `agreedAt` timestamp, enforced by the Market Agent with its own store's real clock.
  After the deadline, order creation is refused with `AGREEMENT_ORDER_WINDOW_EXPIRED`; the negotiation
  stays `AGREED`; the refusal does not consume the one-order allowance. No renewal or extension.
- Q: Which agent owns the authoritative order record (OD-6)? → A: Option A. The Market Agent, because
  it owns the inventory. The buyer stores a local copy of the result and observed status and never
  alters authoritative order state. The seller's response is the source of truth. A difference between
  the buyer's copy and the seller's record is reported as a mismatch/disputed observation, without
  silently overwriting either record.
- Q: How is an order expressed in A2A (OD-7)? → A: Option A, with a protocol clarification. Each order
  creation uses a new A2A task, never the completed negotiation task. The new task is linked to the
  negotiation with standard correlation fields supported by the pinned v1.0.1 specification (such as
  the context and task-reference mechanisms). Only standard A2A operations; no invented methods,
  fields or task states. The order-creation task completes when placement or refusal is resolved. A
  completed task cannot later be cancelled to reverse an order: cancelling a placed order is a separate
  A2A business request in its own task. `CancelTask` only cancels an A2A task that is still
  cancellable and is never a substitute for the order-cancellation business operation. The exact
  correlation and result mapping are validated against the pinned specification during planning.
- Q: Can an agreement be ordered after its product was removed (OD-8)? → A: Option A. If the product
  is removed from the active catalog before order creation, refuse with `PRODUCT_REMOVED`, even if a
  stock quantity remains: no substitution, no order, no stock change, and the negotiation and its
  agreed terms stay unchanged. For products still in the active catalog, the order uses the exact
  product, quantity and agreed USD price from the authoritative negotiation record, never the current
  catalog price.
- Q: When a `PLACED` order is cancelled after its product was removed from the active catalog, where
  is the quantity restored (Q-R1)? → A: Restore it exactly once to the existing product stock
  record. The product stays removed and is not re-enabled or made orderable; if the owner explicitly
  re-adds it later, the restored stock becomes available again. Atomicity and at-most-once
  restoration still apply.
- Q: How do the seller owner's stock edits interact with order decrements and restorations, and does
  a re-add keep restored stock (OD-9, raised during planning)? → A: Option B. For an existing
  product, `catalog put` without `--stock` keeps the current stock. Supplying `--stock` requires
  `--expected-stock`, which is compared with the persisted stock atomically in the same write
  transaction. If they differ, the answer is `STOCK_CHANGED` and no part of the `put` is applied,
  including metadata. New-product creation is unchanged from Feature 002. Re-adding a removed product
  without `--stock` keeps stock restored by an earlier cancellation (Q-R1). There is no separate
  adjust-stock command. Stock representation and validation are unchanged.
- Q: How does the buyer classify the outcome of a cancellation request (clarified 2026-12-18,
  OD-6/D-051)? → A: `CANCELED` or `ALREADY_CANCELED` → `CONFIRMED`; `-32001 ORDER_NOT_FOUND` →
  `REFUSED`; HTTP 401/403/503 and any other definitive JSON-RPC error → `FAILED`; no valid response
  → stays `REQUESTED` and is reconciled; a contradictory result → stays `REQUESTED` with a durable
  `DISPUTED` indication. `FAILED` is a buyer-side observation only: the seller's order statuses stay
  `PLACED` and `CANCELED`. A `FAILED` request is never resent automatically; the owner may retry with
  a new message ID. `PLACE_ORDER` follows the same rule: a seller refusal is `REFUSED`, a received
  definitive technical error is `request_state FAILED` (with `ORDER_REQUEST_FAILED`), no valid response
  stays `REQUESTED`, and a contradiction is `DISPUTED` without overwriting the copy. The uniform
  `-32001 NEGOTIATION_NOT_FOUND` is a refusal for placement; for cancellation only `-32001
  ORDER_NOT_FOUND` is a refusal and `NEGOTIATION_NOT_FOUND` is `FAILED`.
- Architecture decisions D-047 (order extension), D-048 (task pattern and result mapping), D-049
  (`agreedAt` source), D-050 (SQLite consistency) and D-051 (buyer retries and reconciliation) were
  accepted the same day and are recorded in `docs/decisions/ARCHITECTURE_DECISIONS.md`.
- Q: How does the Personal Agent confirm, from the Agent Card it actually reads, that the Market Agent
  supports the order extension, given that the Registry copy omits extensions and C-003 forbade live
  card fetches? → A: It fetches the live card from the Registry-verified origin before every order
  message. It uses the existing SSRF-safe egress and Feature 001 card validation, and requires the
  interface to match the Registry-selected endpoint and the order extension to be advertised.
  Otherwise nothing is sent. This is a narrow amendment to C-003 for orders only (D-052).
- Q: Which error answers an order request whose optional order extension isn't properly activated
  (OD-10)? → A: The earlier approval of `-32008` is rejected. `-32008` is used only for an Agent Card
  extension marked `required: true` that the client fails to activate (the negotiation extension),
  preserving A2A v1.0.1 semantics. An order request whose order URI is missing from the
  `A2A-Extensions` header or from `Message.extensions`, or whose activation is otherwise incomplete or
  inconsistent, is answered `-32602` with reason `ORDER_EXTENSION_NOT_ACTIVATED`. This happens before
  any state change, and creates no order, event, inventory update or duplicate-message record.
- Q: How does the Personal Agent retrieve the live card (D-052 correction)? → A: Through the agents
  package's existing `pinnedRequest` egress path (D-038, D-045), validated with `validateAgentCard`.
  It keeps `User-Agent: AEN-Agent` and all existing egress protections. The Registry-specific card
  fetcher isn't used, because its User-Agent identifies the Registry verification worker.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Buyer places an order from an agreed negotiation (Priority: P1)

The buyer's owner chooses one of the buyer's `AGREED` negotiations and asks the Personal Agent to
order it. The Personal Agent sends an order request to the Market Agent that agreed the negotiation,
identifying only the negotiation. The Market Agent places the order on the agreed terms and commits
the stock. Both agents record the placed order.

**Why this priority:** this is the capability the feature exists to demonstrate: an agreement
becomes a real order backed by real inventory.

**Independent Test:** with both agents running, a product with enough stock and an `AGREED`
negotiation for it, run the order command. Verify that:
- the order exists on both sides with the agreed terms and the negotiation ID;
- stock went down by exactly the agreed quantity;
- the order is labelled `LIVE` and not paid.

**Acceptance Scenarios:**

1. **Given** an `AGREED` negotiation owned by the buyer, and stock at or above the agreed quantity,
   **When** the buyer orders it, **Then**:
   - the Market Agent places an order linked to that negotiation ID;
   - the order carries the agreed product, quantity, USD unit price and total;
   - the product's stock goes down by exactly the agreed quantity;
   - both agents record the order as placed.
2. **Given** the order is placed, **When** either agent shows it, **Then** it says the order is not
   paid. It also says payment and fulfillment are outside this feature and fulfillment would be
   `SIMULATED`.
3. **Given** the order request, **When** the Market Agent determines the terms, **Then** it uses only
   its own persisted negotiation record. The request carries no price, quantity or product, and any
   such field is refused as a contract violation.
4. **Given** the seller's owner changed the product's list or floor price after the agreement,
   **When** the buyer orders, **Then** the order uses the agreed price, not the current catalog
   price.
5. **Given** the Market Agent's response, **When** the Personal Agent receives it, **Then** it
   compares the order terms with its own agreed terms. If they differ, it records the order as
   disputed, with reason `ORDER_TERMS_MISMATCH`, and never shows it as matching the agreement.

### User Story 2 — Only genuine, owned agreements can become orders (Priority: P1)

The Market Agent refuses order requests that do not refer to a genuine `AGREED` negotiation owned by
the requesting buyer, and places no order and commits no stock.

**Why this priority:** an order commits real inventory. Ordering someone else's agreement, a
non-agreed negotiation or invented terms would break the seller's authority over its data
(Constitution III, VII).

**Independent Test:** send order requests for each invalid case and verify a stable refusal, no
order and unchanged stock.

**Acceptance Scenarios:**

1. **Given** a negotiation whose outcome is `REJECTED`, `NO_AGREEMENT`, `EXPIRED`, `CANCELED` or
   `FAILED`, or which has no final outcome yet, **When** an order is requested, **Then** it is
   refused with `NEGOTIATION_NOT_AGREED`, and no order is placed.
2. **Given** a negotiation that belongs to another buyer, or that does not exist, **When** an order
   is requested, **Then** it is refused with one uniform `NEGOTIATION_NOT_FOUND`, which does not
   reveal whether the negotiation exists.
3. **Given** a request with a missing, invalid, expired or wrong-audience token, or from a caller that
   is not ACTIVE, **When** it arrives, **Then** it is refused exactly as Feature 002 refuses such
   requests, and no order state is created.
4. **Given** an `AGREED` negotiation whose `agreedAt` is more than 24 hours ago by the Market Agent's
   clock (OD-5), **When** an order is requested, **Then** it is refused with
   `AGREEMENT_ORDER_WINDOW_EXPIRED`. No order is placed, stock is unchanged, the negotiation stays
   `AGREED`, and the agreement's one-order allowance is not consumed.
5. **Given** an `AGREED` negotiation whose `agreedAt` is less than 24 hours ago, **When** an order is
   requested and every other check passes, **Then** the order is placed.

### User Story 3 — Inventory stays correct under duplicates and concurrency (Priority: P1)

Retries, duplicated messages and simultaneous order requests never create duplicate orders, never
commit stock twice and never oversell.

**Why this priority:** inventory integrity is the core safety property of this feature. A lost
response or two buyers ordering the last units at once is normal, not exceptional.

**Independent Test:** fire repeated and concurrent order requests against known stock and verify the
counts of orders and the final stock exactly.

**Acceptance Scenarios:**

1. **Given** an order request is resent with the same message identifier (for example after a lost
   response), **When** the Market Agent receives it, **Then** it returns the original result. No
   second order is placed and stock is not committed again.
2. **Given** a negotiation that already has an order, in status `PLACED` or `CANCELED`, **When** a
   new order request for it arrives, **Then** it returns the existing order with reason
   `ALREADY_ORDERED`, places no second order and does not change stock (OD-3). A cancelled order is
   never replaced.
3. **Given** stock S of a product and several concurrent order requests from different agreements
   whose quantities sum to more than S, **When** they are processed, **Then**:
   - orders are placed only while stock covers each one entirely;
   - the others are refused with `INSUFFICIENT_STOCK`;
   - stock never goes below zero;
   - final stock equals S minus the sum of the placed orders' quantities.
4. **Given** the seller's owner changes the product's stock while order requests are being
   processed, **When** both complete, **Then** each order request and each owner change is applied
   on its own, one after another. No order is placed against stock that was not available when it
   was decided.

### User Story 4 — Product removal and insufficient stock are refused transparently (Priority: P1)

When the product has been removed from the catalog or there is not enough stock, the buyer gets a
clear, stable refusal. The agreement is left intact, and the refusal is recorded on both sides.

**Why this priority:** the specification of Feature 002 deferred exactly these cases to the order
step (Feature 002 I-2). They must behave predictably.

**Independent Test:** order an agreement whose product was removed, and another whose product has
too little stock. Verify the refusals, unchanged stock and recorded events.

**Acceptance Scenarios:**

1. **Given** the agreed product has been removed from the catalog, **When** an order is requested,
   **Then** it is refused with `PRODUCT_REMOVED`, no order is placed and no stock changes (OD-8).
2. **Given** stock below the agreed quantity, **When** an order is requested, **Then** it is refused
   with `INSUFFICIENT_STOCK`. No partial order is placed (OD-3) and stock is unchanged.
3. **Given** a refused order request, **When** the buyer's owner looks at the negotiation, **Then** it
   is still `AGREED` and the refusal did not consume its one-order allowance. A later order request
   may succeed if the cause has gone away, within 24 hours of `agreedAt` (OD-5).
5. **Given** the agreed product was removed and still has a stock quantity, **When** an order is
   requested, **Then** it is refused with `PRODUCT_REMOVED`. No substitute product is offered.
4. **Given** any refusal, **When** the records are inspected, **Then** both agents have recorded the
   request and the refusal reason, and neither shows an order as placed.

### User Story 5 — Buyer and seller observe orders and their status (Priority: P2)

Each side can see its orders and their current status. The buyer can ask the Market Agent for an
order's current status. The seller's owner can list the orders placed with their agent.

**Why this priority:** observability is constitutional (IX), but placing orders works without these
views, so this is P2.

**Independent Test:** after placing and refusing orders, query the status from the buyer side and
list orders on the seller side. Verify they match the records.

**Acceptance Scenarios:**

1. **Given** a placed order, **When** the buyer asks the Market Agent for its status, **Then** the
   current status is returned from the Market Agent's authoritative record. The Personal Agent
   updates its own copy.
2. **Given** the buyer's request was sent but its result is unknown (for example the connection
   dropped), **When** the buyer reconciles, **Then** it learns whether the order was placed. It never
   assumes either way. Until then it shows the order request as unconfirmed.
3. **Given** the seller's owner, authenticated through the existing owner mechanism, **When** they
   list orders, **Then** they see every order placed with their agent, with negotiation ID, terms
   and status. Nobody else can.
4. **Given** another buyer, **When** it asks about an order it does not own, **Then** it gets the
   same response as for an order that does not exist.

### User Story 6 — The timeline shows the order lifecycle (Priority: P2)

The existing combined timeline shows order events after the negotiation that produced them, for
both agents, in chronological order.

**Why this priority:** observers must be able to follow the whole story from negotiation to order.
The timeline extends Feature 002's; it is not a new tool.

**Independent Test:** after a negotiation and an order, run the timeline and check that the order
events appear in order, correlated with the negotiation and labelled.

**Acceptance Scenarios:**

1. **Given** a negotiation that led to an order, **When** the timeline runs, **Then** it shows the
   negotiation events followed by these order events from both agents, correlated by negotiation ID
   and order ID:
   - order requested;
   - stock check result;
   - order placed or refused, with the reason;
   - stock committed;
   - cancellation requested, order `CANCELED` and stock restored, when applicable.
2. **Given** any order event, **When** it is inspected, **Then** it carries a truth label. Order and
   inventory events are `LIVE`. No event says or implies paid, shipped or delivered.
3. **Given** the records and the timeline, **When** they are searched, **Then** they contain no
   tokens, keys or owner credentials.

### User Story 7 — Buyer's owner cancels a placed order (Priority: P2)

The buyer's owner asks the Personal Agent to cancel one of the buyer's `PLACED` orders. The Personal
Agent sends a cancellation request, in a new A2A task, to the Market Agent that holds the order. The
Market Agent sets the order to `CANCELED` and restores the ordered quantity to stock exactly once, in
one step.

**Why this priority:** it completes the order lifecycle and proves stock can be returned safely, but
placing orders works without it (OD-2).

**Independent Test:** place an order, cancel it, repeat the cancellation several times and
concurrently. Verify that the status is `CANCELED`, stock went up by exactly the ordered quantity once,
and the agreement cannot be ordered again.

**Acceptance Scenarios:**

1. **Given** a `PLACED` order owned by the buyer, **When** the buyer's owner cancels it, **Then** the
   Market Agent sets the status to `CANCELED` and restores the order's quantity to the product's stock
   in the same atomic step, and both agents record the cancellation.
2. **Given** a cancellation request resent with the same message identifier, or a new cancellation
   request for an order that is already `CANCELED`, **When** it is processed, **Then** the existing
   `CANCELED` result is returned and stock is not restored again.
3. **Given** several concurrent cancellation requests for the same `PLACED` order, **When** they are
   processed, **Then** exactly one restores stock and all report the order as `CANCELED`.
4. **Given** an order that belongs to another buyer, or does not exist, **When** cancellation is
   requested, **Then** it gets the same uniform not-found answer and nothing changes.
5. **Given** a `CANCELED` order, **When** the buyer requests a new order for the same negotiation,
   **Then** it is refused with `ALREADY_ORDERED`; the cancelled order is not replaced (OD-2, OD-3).
6. **Given** the order-creation A2A task has completed, **When** the buyer wants to cancel the order,
   **Then** it does so through a new cancellation request, never by applying A2A `CancelTask` to the
   completed order-creation task (OD-7).
7. **Given** the seller's owner, **When** they try to cancel an order, **Then** no such capability
   exists in this feature.

### Edge Cases

- **Negotiation not `AGREED`** (any other outcome, or no final outcome yet): refused with
  `NEGOTIATION_NOT_AGREED`, and no order is placed.
- **Negotiation of another buyer, or unknown:** uniform `NEGOTIATION_NOT_FOUND`, with no existence
  disclosure.
- **Duplicate message (same identifier):** the original result is returned. A message identifier
  reused with different content is refused (Feature 002 `MESSAGE_ID_REUSED`).
- **Second order for the same agreement:** the existing order is returned with `ALREADY_ORDERED`,
  with no second order, even if the existing order is `CANCELED` (OD-2, OD-3).
- **Concurrent orders for the last units:** decided one at a time; the first that fits wins, and the
  rest get `INSUFFICIENT_STOCK`. Stock never goes negative.
- **Product removed after agreement:** `PRODUCT_REMOVED`, even if a stock quantity remains; no
  substitution (OD-8).
- **Product removed and re-added by the owner:** treated as available again, using its current
  stock. The order still uses the agreed terms.
- **Catalog price changed after agreement:** the order uses the agreed terms. The current price is
  irrelevant.
- **Insufficient stock:** `INSUFFICIENT_STOCK`. No partial order (OD-3), and the agreement stays
  orderable.
- **Stock set to zero by the owner:** treated as insufficient stock.
- **Agreement older than 24 hours (by the Market Agent's clock, from `agreedAt`):**
  `AGREEMENT_ORDER_WINDOW_EXPIRED`; the negotiation stays `AGREED`; no renewal or extension (OD-5).
- **Order request arriving exactly as the window closes:** decided once, against the Market Agent's
  clock at decision time; a request decided after the deadline is refused.
- **Market Agent unreachable, or response lost:** the buyer shows the request as unconfirmed and
  reconciles with the same message identifier or a status query. It never reports an order it has
  not confirmed, and never reports a refusal it has not received.
- **Counterpart no longer ACTIVE before an outgoing order message:** the Personal Agent does not send
  it and records `COUNTERPART_NOT_ACTIVE`. Placed orders are not affected.
- **Buyer deactivated after placing an order:** the order stays as recorded. Later requests from that
  buyer are refused by the ACTIVE check.
- **Registry unavailable during the Market Agent's ACTIVE check:** fails closed, exactly as in
  Feature 002 (HTTP 503), and no order state is created.
- **Seller's terms differ from the buyer's record:** the buyer records `ORDER_TERMS_MISMATCH` and
  shows the discrepancy. It does not silently accept.
- **Cancellation of a `CANCELED` order, or a repeated cancellation:** the existing `CANCELED` result
  is returned; stock is never restored twice (OD-2).
- **Concurrent cancellations of one order:** exactly one restores stock.
- **Cancellation by the seller's owner:** not available in this feature (OD-2).
- **Cancellation via A2A `CancelTask` on a completed order task:** not a business cancellation and
  changes no order (OD-7).
- **Cancellation after the product was removed:** the quantity is restored once to the existing
  product stock record; the product stays removed and is not made orderable. If the owner later
  re-adds it, the restored stock is available again (Q-R1).
- **Owner stock edit racing an order:** the edits are serialized. An owner `put` whose expected stock
  no longer matches, because an order or cancellation ran in between, is refused with
  `STOCK_CHANGED`, with nothing applied (OD-9).
- **Owner metadata-only edit:** `put` without a stock value changes name, unit or prices and keeps
  stock (OD-9).
- **Buyer copy differs from the seller's record:** reported as a mismatch/disputed observation;
  neither record is silently overwritten (OD-6).
- **Payment or delivery requests:** not supported. No order status means paid, shipped or delivered.

## Requirements *(mandatory)*

### Functional Requirements

**Order initiation (buyer)**

- **FR-001:** The Personal Agent MUST request an order only when its owner explicitly asks for one,
  for a negotiation that the Personal Agent's own records show as `AGREED` (assumption A-1).
- **FR-002:** The order request MUST identify the agreement only by its negotiation identifier, plus
  the request's own message identifier. It MUST NOT carry product, quantity, price or any other
  commercial terms. The Market Agent MUST refuse a request containing such fields as a contract
  violation.
- **FR-003:** The Personal Agent MUST send the order request only to the Market Agent that agreed the
  negotiation, at the endpoint selected under Feature 002 FR-004. It MUST confirm the counterpart is
  ACTIVE before every outgoing order message (Feature 002 FR-002).
- **FR-003a:** Before every outgoing order message, the Personal Agent MUST fetch the Market Agent's
  live Agent Card from its Registry-verified origin through the existing SSRF-safe egress. It MUST
  validate the card, and MUST confirm that the card's JSON-RPC interface equals the Registry-selected
  endpoint and that the card advertises the order extension. On any failure it MUST NOT send the
  message, and MUST record a bounded reason (D-052). Discovery, identity and endpoint selection stay
  Registry-only. URLs in the live card are never contacted.
  - **Amendment (D-058, 2026-12-22; approved, not implemented):** this check becomes the common
    [security bootstrap](../002-a2a-agent-interaction-negotiation/contracts/agent-cards.md#security-bootstrap-d-058),
    which adds the negotiation and signed-request extensions and `AEN-Signature`. Order semantics are unchanged.
- **FR-022a:** Every order request MUST activate the order extension through both A2A v1.0.1
  mechanisms: the `A2A-Extensions` HTTP header, and `Message.extensions`. The Market Agent MUST refuse
  an order request whose activation is incomplete or inconsistent with JSON-RPC `-32602` and reason
  `ORDER_EXTENSION_NOT_ACTIVATED`, before any state change. `-32008` MUST be used only when the
  required negotiation extension isn't activated (OD-10).

**Validation and placement (seller)**

- **FR-004:** The Market Agent MUST authenticate and authorize every order request exactly as it does
  negotiation requests: token signature, issuer, audience and expiry, then the caller's ACTIVE status
  (Feature 002 FR-010, FR-012). Authentication failures create no order state.
- **FR-005:** The Market Agent MUST place an order only if, in its own records, the negotiation:
  - exists;
  - belongs to the authenticated caller (the token's subject, never a payload field);
  - has the final outcome `AGREED`;
  - is still within the order-creation window: no more than 24 hours have passed since its
    authoritative `agreedAt`, measured by the Market Agent's own store clock (OD-5);
  - has never had an order placed, whatever that order's current status (OD-3).
- **FR-006:** The order's product, quantity, USD unit price and USD total MUST be copied from the
  Market Agent's persisted agreed terms for that negotiation. They MUST NOT be read from the request
  or the current catalog.
- **FR-007:** The Market Agent MUST check, at decision time, that the product is in the active
  catalog and not removed, and that its stock is at or above the agreed quantity. A removed product
  MUST be refused with `PRODUCT_REMOVED` even if a stock quantity remains, and no substitute product
  MAY be used (OD-8).
- **FR-008:** Creating the authoritative order record and decrementing stock by the agreed quantity
  MUST happen in the same atomic transaction (OD-1). Either both happen, or neither does. Stock MUST
  never become negative.
- **FR-009:** If any check in FR-005 or FR-007 fails, the Market Agent MUST place no order, MUST leave
  stock unchanged, MUST leave the negotiation `AGREED` with its terms unchanged, and MUST answer with
  a structured refusal carrying one stable reason code (§9). A refusal MUST NOT consume the
  agreement's one-order allowance (OD-3).
- **FR-009a:** The 24-hour window MUST NOT be renewed or extended by any operation (OD-5).
- **FR-010:** Order decisions MUST be deterministic code. The same records and request produce the
  same result. No model output decides authorization, terms or stock (Constitution III, VII).

**Idempotency and concurrency**

- **FR-011:** An order request received again with the same message identifier from the same caller
  MUST return the original result, without placing another order or committing stock again. A
  message identifier reused with different content MUST be refused.
  - **Business refusals:** a deterministic business refusal is stored and replayed under its message
    identifier. A new attempt after conditions change uses a new identifier.
  - **Validation failures:** they are not stored, so a corrected request may reuse the identifier.
  - **No side effects:** a business refusal never creates an order, changes stock or consumes the
    one-order allowance (D-051 clarification, 2026-12-12).
- **FR-012:** A negotiation MUST ever produce at most one order, for exactly the negotiated quantity
  (OD-3). Partial orders and multiple orders per agreement are not allowed. A new request for a
  negotiation that already has an order, whether `PLACED` or `CANCELED`, MUST return the existing order
  with `ALREADY_ORDERED` and MUST NOT change stock.
- **FR-013:** Concurrent order requests, and owner catalog changes made during them, MUST be decided
  one at a time against the current stock. The total quantity committed by placed orders MUST never
  exceed the stock available when each order was decided.

**Order record and status**

- **FR-014:** Each placed order MUST have a unique order identifier and MUST record:
  - the negotiation identifier;
  - the buyer's and seller's AEN Agent IDs;
  - the product identifier, name and unit;
  - the quantity, USD unit price and USD total;
  - the time it was placed;
  - its current order status, `PLACED` or `CANCELED` (§4), and the cancellation time when
    cancelled.
- **FR-015:** The Market Agent's order record MUST be authoritative (OD-6). The Personal Agent MUST
  keep its own copy, built only from the Market Agent's responses, and MUST NOT invent, advance or
  otherwise alter authoritative order state itself.
- **FR-016:** The Personal Agent MUST compare the terms in the Market Agent's order response with its
  own persisted agreed terms, and any later observed status with its copy. On any difference it MUST
  record a disputed observation (for terms, `ORDER_TERMS_MISMATCH`) and show the discrepancy. It MUST
  NOT silently overwrite either its agreed terms or its record of the seller's response (OD-6).
- **FR-017:** The buyer MUST be able to retrieve the current status of its own orders from the Market
  Agent. A request about an order it does not own MUST get the same answer as one about an order
  that does not exist.
- **FR-018:** The seller's owner MUST be able to list the orders placed with their Market Agent,
  authenticated with the existing owner mechanism (Feature 002 FR-015a). No one else may list them.
- **FR-019:** Order records MUST state that the order is not paid, and that payment and fulfillment
  are outside this feature. The only order statuses are `PLACED` and `CANCELED` (OD-4). No order
  status or field MAY represent payment, shipping, delivery, holding or confirmation (`PAID`,
  `SHIPPED`, `DELIVERED`, `HELD`, `CONFIRMED`). A refused request MUST be recorded as a request/refusal
  event, not as an order status.

**Cancellation (OD-2)**

- **FR-020:** The buyer's owner MUST be able to request, through the Personal Agent, cancellation of
  one of the buyer's orders in `PLACED` status. The Market Agent MUST perform the authoritative
  cancellation: it MUST set the status to `CANCELED` and restore the order's quantity to stock in the
  same atomic transaction.
- **FR-020a:** Cancellation MUST be idempotent. A repeated request (same message identifier), a new
  request for an already `CANCELED` order, or concurrent requests MUST return the `CANCELED` result
  and MUST restore stock at most once in total.
- **FR-020b:** Cancellation requests MUST be authenticated and ownership-checked like order requests
  (FR-004). A request for another buyer's order or an unknown order MUST get one uniform not-found
  answer and change nothing.
- **FR-020c:** A `CANCELED` order is final. It MUST NOT be reactivated, and it still counts as the
  agreement's one order (FR-012).
- **FR-020d:** No seller-owner cancellation capability is provided in this feature.
- **FR-020e:** If the order's product has been removed from the active catalog, cancellation MUST
  still restore the quantity, exactly once, to that product's existing stock record, and MUST NOT
  re-enable the product or make it orderable (Q-R1).

**A2A interaction**

- **FR-021:** Order requests and status queries MUST use standard A2A v1.0.1 operations and data
  structures, as pinned in D-024. No A2A methods, fields or task states MAY be invented.
- **FR-021a:** Each order creation MUST use a new A2A task, never the completed negotiation task. The
  new task MUST be linked to the negotiation through standard correlation fields supported by the
  pinned v1.0.1 specification (such as the context and task-reference mechanisms). The order-creation
  task completes when placement or refusal is resolved (OD-7).
- **FR-021b:** Cancelling a placed order MUST be a separate A2A business request in its own task.
  A2A `CancelTask` MUST be used only to cancel an A2A task that is still cancellable and MUST NOT be
  used or interpreted as cancelling a placed order (OD-7).
- **FR-022:** Order content MUST follow a structured, versioned JSON order contract carried in
  standard A2A message parts. It MUST be validated strictly before use. The contract version and how
  it is declared and activated are decided during planning, consistently with the strict versioning
  of the Feature 002 extension (D-035).
- **FR-023:** The A2A task state MUST reflect the protocol lifecycle. The AEN order status MUST be
  carried in the order contract, not expressed by inventing task states (as Feature 002 FR-008 does
  for negotiations).

**Persistence, observability and truth labels**

- **FR-024:** Each agent MUST persist its orders and append-only order events in its own existing
  store. No new shared store, service or broker is introduced.
- **FR-025:** Order events MUST be correlated by negotiation identifier and order identifier, and MUST
  cover:
  - the request sent and received;
  - each validation and stock-check result;
  - placement or refusal with its reason;
  - the stock commitment, with the quantity before and after;
  - cancellation requested, cancellation applied or replayed, and stock restored, with the quantity
    before and after;
  - discrepancies.
- **FR-026:** The existing combined timeline MUST show order events with the negotiation that
  produced them, for both agents, in chronological order.
- **FR-027:** Every order event and timeline entry MUST carry a truth label. Order handling, stock
  checks and stock changes are `LIVE`. Physical delivery and fulfillment are `SIMULATED` and not
  performed in this feature. Nothing MAY be labelled or worded as paid.
- **FR-028:** Records, logs and the timeline MUST NOT contain tokens, keys or owner credentials
  (Feature 002 FR-026).

**Commercial data**

- **FR-029:** Orders MUST use only real, seller-managed catalog and stock data and real agreements.
  The repository MUST NOT ship sample products, orders, stock or prices. Test data stays in automated
  tests and is never presented as real (Feature 002 FR-015).
- **FR-030:** Only the authenticated owner of the Market Agent may change catalog and stock
  (Feature 002 FR-015a). Order placement and order cancellation are the only other operations that
  change stock: placement decrements it (FR-008) and cancellation restores it once (FR-020).
- **FR-030a:** For an existing product (active or removed), an owner `put` that supplies no stock
  value MUST leave the current stock unchanged. A re-add without a stock value therefore keeps stock
  restored by an earlier cancellation (OD-9, Q-R1).
- **FR-030b:** For an existing product, an owner `put` that supplies a stock value MUST also supply the
  expected stock. A `put` without it MUST be refused as invalid, with nothing changed (OD-9).
- **FR-030c:** The expected stock MUST be compared with the persisted stock atomically, in the same
  write transaction as the change. On a mismatch, the Market Agent MUST answer `STOCK_CHANGED`, report
  the current stock, and apply no part of the `put`: no metadata, price, stock or removal-state change
  (OD-9).
- **FR-030d:** Creating a new product MUST behave as in Feature 002: a stock value is required and no
  expected stock is accepted. Stock representation and validation rules are unchanged. No separate
  adjust-stock operation is provided. Owner edits and order stock changes MUST be serialized by the
  same database concurrency mechanism (D-050).

**Failure and retry**

- **FR-031:** When the Market Agent is unreachable or its response is lost, the Personal Agent MUST
  keep the order request unconfirmed. It MUST reconcile with a bounded number of retries of the same
  message, or a status query. It MUST NOT report an order as placed or refused until the Market Agent
  confirms it.
- **FR-032:** When the Market Agent answers invalidly, the Personal Agent MUST record a bounded
  failure reason. It MUST leave the agreement and any confirmed order unchanged.

**Boundaries**

- **FR-033:** This feature MUST reuse the Feature 001 Registry and the Feature 002 agents, token
  issuer, egress protections, stores and timeline. The Registry MUST NOT carry, store or inspect
  orders.

### Key Entities

- **Agreement** (existing, Feature 002): an `AGREED` negotiation with its agreed product, quantity
  and USD terms. Each agent has its own copy. It is the only source of order terms.
- **Order request:** the buyer's request to order one agreement. It names the negotiation identifier
  and carries a message identifier, and nothing else commercial. The requester's identity comes from
  the validated token.
- **Order** (authoritative at the Market Agent; OD-6):
  - order identifier and negotiation identifier;
  - buyer and seller AEN Agent IDs;
  - product identifier, name and unit;
  - quantity, USD unit price and total;
  - time placed, current order status (`PLACED` or `CANCELED`) and cancellation time;
  - a "not paid; payment and fulfillment outside this feature" statement.

  `LIVE`.
- **Buyer's order copy** (Personal Agent): the order as last reported by the Market Agent, plus the
  local request state (`REQUESTED`, `CONFIRMED`, `REFUSED`, `DISPUTED`). Never authoritative. `LIVE`.
- **Order cancellation request:** the buyer's request to cancel one of its orders. It names the order
  identifier and carries a message identifier. `LIVE`.
- **Order refusal:** negotiation identifier, stable reason code and time. No order exists. `LIVE`.
- **Inventory change:** the stock decrement caused by placing an order, or the single restoration
  caused by cancelling it, with the quantity before and after and the order identifier. `LIVE`.
- **Order event:** an append-only record with timestamp, negotiation identifier, order identifier
  where applicable, message identifier where applicable, event type, truth label and a non-secret
  summary.
- **Seller catalog entry** (existing, Feature 002): product, USD prices and stock quantity. Stock is
  read and changed by order placement as FR-008 and FR-030 describe.

## 4. Order lifecycle and state transitions

Decided by OD-1, OD-2 and OD-4. The Market Agent's order has exactly two statuses.

```text
                order request: AGREED, owned, ≤ 24 h since agreedAt,
                never ordered, product active, stock ≥ quantity
  (no order) ───────────────────────────────────────────────────────▶ PLACED
      │            (order created + stock decremented, one transaction)    │
      │                                                                     │ buyer-owner cancellation
      │ any check fails                                                     │ (new A2A business request)
      ▼                                                                     ▼
  refusal event recorded                                               CANCELED (final)
  (no order; negotiation stays AGREED;                                 (status change + stock restored
   one-order allowance not consumed)                                    once, one transaction)
```

- **`PLACED`:** the Market Agent created the order and decremented the agreed stock in one atomic
  transaction. It does not mean paid, shipped or delivered.
- **`CANCELED`:** the buyer's owner cancelled a `PLACED` order; the quantity was restored once. It is
  final, and it still counts as the agreement's one order.
- **Refusals do not create orders.** A refused request is a recorded request/refusal event with a
  reason, not an order status. The agreement remains `AGREED` and orderable within its window.
- **Not represented:** `PAID`, `SHIPPED`, `DELIVERED`, `HELD` and `CONFIRMED` are not order statuses.
  Physical fulfillment remains `SIMULATED` in the overall marketplace.
- **Buyer-side request states** (local to the Personal Agent, never authoritative order statuses):
  - `REQUESTED`: sent, result not yet known;
  - `CONFIRMED`: the Market Agent confirmed a placed order (a local observation, not an order status);
  - `REFUSED`: the Market Agent refused, with a reason;
  - `DISPUTED`: the reported terms or status differ from the buyer's records (FR-016).

  The buyer's copy follows the Market Agent's reported status (`PLACED` or `CANCELED`) once known.

## 5. Order-to-negotiation relationship

- **Origin:** every order originates from exactly one `AGREED` negotiation, and records its
  negotiation identifier.
- **Cardinality:** at most one order can ever be created per negotiation, for exactly the agreed
  quantity (OD-3). A refused request does not consume the agreement; a placed order consumes it, even
  if later cancelled.
- **Window:** an order can be created only within 24 hours of the negotiation's `agreedAt`, by the
  Market Agent's clock (OD-5).
- **Terms:** the order's terms equal the agreed terms: product, quantity, USD unit price and total.
  Catalog changes after the agreement never change them, and the current catalog price never replaces
  the agreed price (OD-8).
- **Separation:** the negotiation's final outcome stays `AGREED` whatever happens to the order. An
  order is a separate record with its own lifecycle, linked to the negotiation, not a further
  negotiation state.
- **No reservation from Feature 002:** an agreement still reserves nothing. Stock is checked and
  committed only when an order is placed.

## 6. Inventory consistency and concurrency rules

1. **Sole authority:** the Market Agent's store is the only authority for stock. The buyer never
   decides stock.
2. **Checked at decision time:** stock is read when the order is decided, not when the agreement was
   made.
3. **Atomic commitment:** creating the order record and decrementing stock by the agreed quantity are
   one transaction (OD-1, FR-008). A failure leaves both unchanged.
3a. **Atomic restoration:** setting an order to `CANCELED` and restoring its quantity are one
   transaction, applied at most once per order (OD-2, FR-020, FR-020a).
4. **No overselling:** stock never goes below zero. A request that does not fit entirely is refused
   (no partial orders; OD-3).
5. **One decision at a time:** order requests, and owner stock changes, for a product are decided one
   at a time (FR-013). No two orders can both be placed against the same remaining units.
6. **Exactly once:** retries and duplicates never decrement stock twice, and repeated or concurrent
   cancellations never restore it twice (FR-011, FR-012, FR-020a).
7. **Owner changes:** an owner stock update sets the stock the owner specifies, and later orders use
   it. How an owner update interacts with stock already committed by orders is recorded as
   technical question TQ-3.
8. **Auditability:** every stock change is recorded with its cause (order placement, order
   cancellation or an owner change) and the quantity before and after.

## 7. A2A interaction boundaries

These facts come from the merged Feature 002 contract (contracts/a2a-mapping.md, D-034):
- an `AGREED` negotiation's A2A task ends in `TASK_STATE_COMPLETED`;
- A2A refuses further messages to a terminal task (`-32004`).

An order therefore cannot be another message in the negotiation task. Decided by OD-7:

- **Order creation:** each order request starts a new A2A task with a standard `SendMessage` and a
  structured order payload. The task is linked to the negotiation through standard correlation fields
  of the pinned v1.0.1 specification (such as the shared context and the task-reference mechanism).
  The task completes when placement or refusal is resolved.
- **Order cancellation:** cancelling a placed order is a separate business request in its own new A2A
  task, using the standard message and task lifecycle. A completed order-creation task cannot be
  cancelled to reverse an order.
- **`CancelTask`:** used only to cancel an A2A task that is still cancellable. It is never the
  business operation that cancels a placed order.
- **Status:** order status is read through standard A2A operations; the exact operation is part of
  the planning validation (TQ-2).
- **Validation:** the exact correlation fields, task completion states and result mapping are
  validated against the pinned A2A v1.0.1 specification (D-024) during planning. Nothing is invented.
- **Contract:** the order payload needs its own versioned contract. The Feature 002 negotiation
  extension is strict v1 and accepts no new message types (D-035). How the order contract is declared
  in the Market Agent's card and activated by the client is a planning decision.
- **Unchanged:** Feature 002 negotiation messages, the existing extension, and Registry behaviour do
  not change.
- **Card:** the Market Agent's card stays technical only (D-011). It advertises no stock or orders.
- **No invention:** no A2A methods, fields or task states are invented (FR-021).

## 8. Authentication and authorization

- **Agent requests:** order requests and status queries use the Feature 002 agent tokens, checks and
  uniform refusals (FR-004). Origin ownership is not request authentication (Feature 002 FR-011).
- **Ownership:** a buyer can order and see only negotiations and orders where it is the buyer. The
  identity is always the validated token's subject, never a payload field.
- **Seller owner authority:** listing orders and changing catalog or stock require the Market Agent
  owner's authentication through the existing Registry owner mechanism (Feature 002 FR-015a, I-3). A
  caller-supplied owner ID is never proof.
- **Counterpart messages:** they can never change catalog, stock or terms, except that an accepted
  order decrements stock and an accepted cancellation of the buyer's own `PLACED` order restores it
  once (FR-030).
- **Cancellation authority:** only the buyer's owner, through the buyer's authenticated Personal
  Agent, can cancel, and only the buyer's own orders. The seller's owner has no cancellation
  capability in this feature (OD-2).
- **Egress:** only verified endpoints are contacted, with the Feature 001 egress protections
  (Feature 002 FR-005, FR-013).
- **Financial boundary:** no payment authorization, payment execution or settlement takes place, and
  no wallet is created or funded (Constitution VIII).

## 9. Failure, refusal and retry behaviour

The reason codes below follow the owner decisions; `AGREEMENT_ORDER_WINDOW_EXPIRED`, `PRODUCT_REMOVED`
and `ALREADY_ORDERED` behaviour is decided. The final code spellings for the other rows and their
mapping to A2A errors or task states are fixed in planning (TQ-2).

| Situation | Market Agent result | Stock | Buyer record |
|---|---|---|---|
| Token or ACTIVE check fails | Feature 002 refusal (401, 403 or 503) | Unchanged | Request not placed; reason recorded |
| Unknown negotiation, or another buyer's | `NEGOTIATION_NOT_FOUND` | Unchanged | `REFUSED` |
| Negotiation not `AGREED` | `NEGOTIATION_NOT_AGREED` | Unchanged | `REFUSED` |
| More than 24 h since `agreedAt` (OD-5) | `AGREEMENT_ORDER_WINDOW_EXPIRED` | Unchanged | `REFUSED`; negotiation stays `AGREED` |
| Already ordered, `PLACED` or `CANCELED` (OD-3) | The existing order, `ALREADY_ORDERED` | Unchanged | Copy shows the existing order and its status |
| Product removed, even with stock left (OD-8) | `PRODUCT_REMOVED` | Unchanged | `REFUSED` |
| Not enough stock | `INSUFFICIENT_STOCK` | Unchanged | `REFUSED`; agreement still orderable |
| Request carries commercial fields or is malformed | Contract violation | Unchanged | Bounded failure reason |
| Duplicate message | Original result replayed | Unchanged | Unchanged |
| Market Agent unreachable or response lost | — | Unknown to the buyer until reconciled | `REQUESTED` until reconciled (FR-031) |
| Terms in response differ from the agreement | — | — | `DISPUTED` / `ORDER_TERMS_MISMATCH`; neither record overwritten |
| Cancel a `PLACED` order (OD-2) | Order `CANCELED` | Restored once | Copy shows `CANCELED` |
| Cancel an already `CANCELED` order, or repeat | Existing `CANCELED` result | Unchanged | Unchanged |
| Cancel another buyer's or an unknown order | Uniform not-found | Unchanged | `REFUSED` |

## 10. Truth labels and observability

| What | Truth label |
|---|---|
| Order requests, validation, placement, refusals, cancellation and status | `LIVE` |
| Stock checks, decrements and restorations | `LIVE` (real owner-maintained data) |
| Order events and the combined timeline | `LIVE` |
| Payment and settlement | Not part of this feature. Orders are never shown as paid |
| Physical delivery and fulfillment | `SIMULATED` in the overall marketplace, and not performed in this feature |

The Feature 002 prerequisite for the final LIVE demonstration still applies: real DNS ownership and
real HTTPS endpoints; `http://localhost` and Simulated DNS are development-only and labelled.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001:** On a developer machine, with both agents and the token issuer running and an `AGREED`
  negotiation, an order is placed and confirmed on both sides within 10 seconds of the buyer's owner
  asking for it.
- **SC-002:** In tests, for 100% of placed orders, the order's product, quantity, unit price and total
  equal the agreed terms recorded by both agents, even after the catalog price changed.
- **SC-003:** In tests, 100% of order requests for negotiations that are not `AGREED`, not owned by
  the caller, unknown, more than 24 hours past `agreedAt`, or whose product was removed are refused,
  with no order, no stock change and the negotiation still `AGREED`. A request just inside the 24-hour
  window with all other checks passing is placed.
- **SC-004:** In a concurrency test with stock S and at least 10 simultaneous order requests whose
  total quantity exceeds S:
  - stock never goes below zero;
  - the placed orders' total quantity never exceeds S;
  - final stock equals S minus that total.

  This holds in every one of 20 repeated runs.
- **SC-005:** In tests, sending the same order request 10 times (identical message identifier), or 10
  new requests for an already-ordered negotiation (whether `PLACED` or `CANCELED`), results in exactly
  one order and exactly one stock decrement.
- **SC-005a:** In tests, cancelling a `PLACED` order 10 times, sequentially and concurrently, results
  in status `CANCELED` and exactly one stock restoration of the ordered quantity, in every one of 20
  repeated runs.
- **SC-006:** For 100% of placed and refused order requests, both agents record the same result,
  correlated by negotiation ID (and order ID when placed). The timeline shows them in order after the
  negotiation.
- **SC-007:** 100% of order events carry a truth label. No order, event or timeline entry says or
  implies that an order is paid, shipped or delivered.
- **SC-008:** An observer who did not run the scenario can determine, from the timeline alone within
  2 minutes:
  - which agreement was ordered;
  - the terms;
  - whether the order was placed or refused, and why;
  - how stock changed.

## 11. Out of scope

- Payment authorization or execution, settlement, invoices, wallets, AP2, x402, MCP, Base, USDC or
  any blockchain transaction.
- Physical fulfillment, shipping and delivery. These remain `SIMULATED` in the overall marketplace,
  and are not performed or represented as statuses here.
- Returns, refunds, disputes beyond recording a terms mismatch, and escrow.
- Multi-product baskets, multiple orders or partial orders per agreement (OD-3).
- Seller-owner cancellation, re-placing a cancelled order, and renewal or extension of the 24-hour
  order window (OD-2, OD-5).
- Supplier Agent procurement and the 20% revenue allocation (D-007).
- Automatic ordering on agreement; human escalation flows.
- Inbound business capability for the Personal Agent (it stays client-only).
- Dashboards, central event services, brokers, new microservices or new storage technology.
- Changes to the Feature 001 Registry, the Feature 002 negotiation contract or extension, or the
  pinned A2A version (D-024).
- Taxes, fees, currency conversion and non-USD currencies.

## Assumptions

- **A-1:** ordering is always an explicit action by the buyer's owner, never automatic on agreement
  (consistent with Constitution III and the Feature 002 decision that cancellation is explicit).
- **A-2:** Feature 002 is merged and unchanged. The agreed terms persisted by both agents are the
  source of order terms.
- **A-3:** each agent keeps using its own local store. Orders are added to the existing per-agent
  stores, and no shared store is introduced.
- **A-4:** USD with cents precision, as in Feature 002. Totals equal unit price × quantity, as agreed.
- **A-5:** both agents are ACTIVE when an order is requested. Development uses the guarded local/test
  profile with `http://localhost` endpoints, labelled development-only.
- **A-6:** automated tests use test-only data and local infrastructure (Constitution VIII), never
  presented as real catalog data.
- **A-7:** a product removed and later re-added by the owner counts as available again.

## 12. Owner decisions (recorded 2026-12-12)

| ID | Question | Decision |
|---|---|---|
| OD-1 | When is stock committed? | **A.** Decremented in the same atomic transaction that creates the authoritative order record. Insufficient stock: no order, stock unchanged, agreement still orderable within its window. |
| OD-2 | Is cancellation in scope? | **B.** The buyer's authenticated owner may cancel a `PLACED` order. The Market Agent sets `CANCELED` and restores the quantity once, atomically. Idempotent; never restores twice; `CANCELED` cannot be cancelled again. No seller-owner cancellation. A cancelled order still counts as the agreement's one order. |
| OD-3 | How many orders per agreement? | **A.** At most one order ever, for exactly the negotiated quantity. No partial or multiple orders. A refusal does not consume the agreement; a placed order does, even if cancelled. |
| OD-4 | Which order statuses exist? | **A.** Only `PLACED` and `CANCELED`. No `PAID`, `SHIPPED`, `DELIVERED`, `HELD` or `CONFIRMED`. Refusals are events, not statuses. |
| OD-5 | How long can an agreement be ordered? | **B.** 24 hours from the negotiation's authoritative `agreedAt`, enforced with the Market Agent's own store clock. After that: `AGREEMENT_ORDER_WINDOW_EXPIRED`; negotiation stays `AGREED`; allowance not consumed; no renewal or extension. |
| OD-6 | Which record is authoritative? | **A.** The Market Agent's. The buyer keeps a copy, never alters authoritative state, and reports mismatches without silently overwriting either record. |
| OD-7 | How is an order expressed in A2A? | **A.** A new A2A task per order creation, linked to the negotiation by standard v1.0.1 correlation fields. Cancellation of a placed order is a separate business request/task. `CancelTask` only for still-cancellable A2A tasks, never as order cancellation. Exact mapping validated in planning. |
| OD-8 | Product removed after agreement? | **A.** Refused with `PRODUCT_REMOVED` even if stock remains; no substitution, no order, no stock change; negotiation and terms unchanged. Active products use the exact agreed product, quantity and USD price, never the current catalog price. |
| Q-R1 | Where is stock restored when a `PLACED` order is cancelled after its product was removed? | **Accepted (2026-12-12).** Restore the cancelled quantity exactly once to the existing product stock record. The product stays removed/inactive and is not automatically re-enabled or made orderable. If the owner explicitly re-adds it later, the restored stock becomes available again. Cancellation and restoration stay atomic; repeated or concurrent cancellation never restores more than once. |

**Raised during planning and decided (2026-12-12):**

| ID | Question | Decision |
|---|---|---|
| OD-9 | How do the seller owner's stock edits interact with order decrements and restorations, and does a re-add keep restored stock? | **B (accepted).** Existing product: `put` without `--stock` keeps stock; `--stock` requires `--expected-stock`, compared atomically in the same write transaction; a mismatch returns `STOCK_CHANGED` and applies nothing, including metadata. New-product creation unchanged. A re-add without `--stock` keeps Q-R1 restored stock. No adjust-stock command. Stock representation and validation unchanged (FR-030a–FR-030d). |
| OD-10 | Which JSON-RPC error answers an order request whose optional order extension isn't properly activated? | **Decided.** `-32602` with reason `ORDER_EXTENSION_NOT_ACTIVATED`, before any state change. `-32008` is used only for the `required: true` negotiation extension (A2A v1.0.1 §3.3.2, §3.3.4). Clarifies D-048 (FR-022a). |

**Technical questions (planning-time validation or implementation details; not owner decisions).**
All are resolved (see [research.md](research.md)):
- TQ-1 by D-047;
- TQ-2, TQ-5 and TQ-7 by D-048;
- TQ-6 by D-049;
- TQ-4 by D-051;
- TQ-3 by owner decision OD-9 and D-050.

- **TQ-1:** the order contract's format, version and how it is declared and activated next to the
  strict v1 negotiation extension (FR-022, D-035).
- **TQ-2:** the exact mapping of order results and refusals to A2A task states and JSON-RPC errors,
  validated against the pinned specification (FR-023).
- **TQ-3:** how an owner's absolute stock update interacts with stock committed by concurrent orders.
  An owner sets "stock = N" based on what they saw; meanwhile an order commits some units. Options:
  the update applies as written, the update is refused if stock changed since it was read, or a
  relative adjustment is added. This affects only the owner catalog interface.
- **TQ-4:** the retry bound and reconciliation steps for unconfirmed order requests (FR-031).
- **TQ-5:** how the buyer finds a negotiation's Market Agent and A2A task when ordering, from its
  existing Feature 002 records.
- **TQ-6:** which persisted Feature 002 value is the authoritative `agreedAt` on the Market Agent. The
  seller negotiation record has no dedicated `agreed_at` column today; candidates are the time of the
  `AGREED` transition (the record's update time at that transition) or the agreement event's
  timestamp. Planning must pick one without changing Feature 002 behaviour, or justify an additive
  field (FR-033).
- **TQ-7:** the exact A2A correlation fields for linking the order and cancellation tasks to the
  negotiation, and the task states that represent "resolved" placement, refusal and cancellation,
  validated against the pinned v1.0.1 specification (OD-7, FR-021a, FR-021b).
