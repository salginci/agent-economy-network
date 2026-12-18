# Research: Order Management (Feature 003)

**Date:** 2026-12-12. **Spec:** [spec.md](spec.md), clarified (OD-1 to OD-8 and Q-R1, owner decisions
of 2026-12-12).

**Sources:**
- **A2A v1.0.1:** the pinned `specification/a2a.proto` (D-024). Its SHA-256
  `e195bf96ab630c69797851970203e1b2b6b19528f2e9803b7d904b91a5104016` was re-verified on 2026-12-12
  against a local copy. `docs/specification.md` comes from the same commit. Section numbers below
  refer to that document.
- **A2A JSON Schema:** the pinned schema already vendored by Feature 001
  (`services/registry/src/a2a/schema/agent-card-v1.0.1.json`). Its `Message` definition lists
  `contextId`, `extensions`, `messageId`, `metadata`, `parts`, `referenceTaskIds`, `role` and
  `taskId`, with `additionalProperties: false`.
- **Merged code:** Feature 001 and Feature 002 on `main` at `801d709`. File references are relative
  to `services/agents/src`.

Each item uses Decision / Rationale / Alternatives. Items that need owner approval are marked
**Accepted D-0xx**: the owner approved D-047 to D-052 and option B of OD-9 on 2026-12-12, and they are recorded in `docs/decisions/ARCHITECTURE_DECISIONS.md`. Before that, as D-034 to D-042 did for
Feature 002.

---

## R-1 — Order contract and how it is activated (TQ-1) — Accepted D-047

**Decision:**
- **New extension.** The order contract is a new A2A extension with its own identifier,
  `urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296`. The payload carries `contract: "aen.order"` and
  `version: "1.0"`. It is strict v1, like D-035: no unknown fields, and any change means a new
  identifier.
- **Schema:** [contracts/order-v1.schema.json](contracts/order-v1.schema.json).
- **Market Agent card.** The card lists the order extension in `capabilities.extensions` with
  `required: false`, next to the unchanged negotiation extension, which stays `required: true`. No new
  skill is added.
- **Activation on an order request: both mechanisms, always (reviewed against pinned v1.0.1,
  2026-12-12).**
  - **The header.** Under the JSON-RPC binding, service parameters MUST travel as HTTP headers
    (§9.2). `A2A-Extensions` is the standard activation parameter (§3.2.6, §4.6.1). The header lists
    **both** identifiers in one comma-separated field. The negotiation extension is `required: true`,
    so §3.3.4 makes the client declare it.
  - **The message field.** `Message.extensions` lists **only** the order identifier, because the
    message carries order content (proto field 7).
  - **Neither alone is enough.** `Message.extensions` alone doesn't activate the extension, and the
    header alone doesn't route the message.
  - **The response.** It reports the extension in the status message's `extensions`. v1.0.1 defines
    no response header echo.
  - **Matrix.** The full acceptance matrix is in contracts/a2a-order-mapping.md §2.
- **Routing (OD-10).**
  - A request is an order request if `Message.extensions` contains the order identifier or its data
    Part has `contract: "aen.order"`.
  - An order request needs both mechanisms complete and consistent. Otherwise it is refused with
    `-32602` / `ORDER_EXTENSION_NOT_ACTIVATED`, before any state change.
  - Every other request takes the unchanged Feature 002 path.
  - `-32008` stays reserved for the `required: true` negotiation extension (A2A v1.0.1 §3.3.2,
    §3.3.4).
  - Matrix: contracts/a2a-order-mapping.md §2.

**Rationale:**
- D-035 makes the negotiation extension strict v1, so it can't carry new message types. A separate
  extension leaves Feature 002 byte-for-byte unchanged (FR-033).
- `required: false` is necessary. With `required: true`, A2A §3.3.4 would force every negotiation
  request to declare the order extension, which would change the Feature 002 client.
- The existing header check (`shared/a2a/envelope.ts`, `checkA2AHeaders`) already demands the
  negotiation identifier on every request, so order requests satisfy it unchanged.
- Adding no skill keeps the Registry untouched:
  - Feature 001's verified card copy omits `capabilities.extensions` (D-039), so the card change
    doesn't alter the Registry copy.
  - Discovery of Market Agents is unchanged.
  - A buyer orders only from the Market Agent recorded in its own agreement, so it needs no
    discovery.

**Alternatives considered:**
- *A version 2 of the negotiation extension:* replaces a working approved contract and forces a
  coordinated Feature 002 change.
- *Order extension with `required: true`:* breaks Feature 002 requests, as explained above.
- *A new `grocery-order` skill:* changes the Registry card copy and discovery for no benefit.
- *Plain `metadata` without an extension:* gives no declared, versioned contract, which conflicts
  with FR-022.

---

## R-2 — Task pattern and correlation with the negotiation (OD-7, TQ-5, TQ-7) — Accepted D-048

**Decision:** every order operation is one `SendMessage` that creates a **new task**. There are three
buyer payload types:
- `PLACE_ORDER` (order creation);
- `CANCEL_ORDER` (the order-cancellation business request);
- `GET_ORDER` (status query, read-only).

On each of them the client message:
- **omits `taskId`.** A2A §3.4.2: tasks are server-generated, and client-provided IDs for new tasks
  are not supported.
- **sets `contextId` to the negotiation's context.** This is the server-generated `contextId` the
  buyer stored in Feature 002. A2A §3.4.3: clients "MAY use `contextId` without `taskId` to start a
  new task within an existing conversation context".
- **sets `referenceTaskIds` to exactly `[<the negotiation's taskId>]`.** A2A §3.4.3: "Clients SHOULD
  use the `referenceTaskIds` field … to explicitly reference related tasks". The proto declares
  `repeated string reference_task_ids = 8`.

The Market Agent then:
- **resolves the negotiation** from the payload's `negotiationId`, scoped to the token's `sub`;
- **checks the correlation.** The `contextId` and the single referenced task must both belong to that
  negotiation.
  - If the negotiation isn't the caller's, or doesn't exist, the answer is the uniform `-32001`
    `TaskNotFoundError` with reason `NEGOTIATION_NOT_FOUND`. This matches the Feature 002 treatment of
    another caller's task (contracts/a2a-mapping.md §5).
  - If it is the caller's but the `contextId` or reference doesn't match, the answer is `-32602` with
    reason `ORDER_CORRELATION_MISMATCH`. A2A §3.4.1: an agent that can't accept a client `contextId`
    MUST reject it and MUST NOT generate a new one.
- **creates a new task** with a server-generated `id` and the negotiation's `contextId`, and answers
  with `SendMessageResponse.task` (§3.1.1). Each task reaches a terminal state in the same
  synchronous call.

**Status and reconciliation:**
- **`GET_ORDER` is the status query** (FR-017). It is read-only on the order and works even when the
  buyer has lost every order ID, because it is keyed by `negotiationId`.
- **`GetTask`** on any order task returns that task as stored: a terminal snapshot (§3.1.3).
- **`CancelTask`** on an order task returns `-32002` `TaskNotCancelableError`, because order tasks are
  terminal on creation (§3.1.5). It never cancels an order (OD-7).

**Buyer locating the Market Agent and negotiation (TQ-5):**
- **Source.** The buyer reads its own Feature 002 `negotiation` row, which holds:
  - `seller_agent_id`, `task_id` and `context_id`;
  - `product_id` and `quantity`;
  - the agreed unit price and total;
  - `current_offer_id`.

  It never rediscovers by skill.
- **Endpoint.** Before every outgoing order message, the buyer calls the Registry's public profile
  for `seller_agent_id` (`RegistryClient.getActiveProfile`). That call is also the ACTIVE check
  (FR-003; Feature 002 C-008). It then selects the endpoint from that verified card copy with the
  existing `selectEndpoint` function (`personal/discovery.ts`).
  - The fresh endpoint is used.
  - If it differs from the stored `endpoint_url`, the change is recorded in an event.
  - If no qualifying interface exists, the request isn't sent.

  A cached endpoint could be up to 24 hours old (OD-5), so it is re-checked rather than trusted.
- **Live card check (D-052, accepted 2026-12-12):** the buyer then fetches the live card from the
  verified origin with one GET through the agents' existing egress. That egress is the Feature 001
  `pinnedRequest` (D-038): address policy, DNS pinning, no redirects, TLS, size and time limits, and
  User-Agent `AEN-Agent`. The buyer validates the card with Feature 001 `validateAgentCard`, requires
  the card's JSON-RPC interface to equal the selected endpoint, and requires the order extension in
  `capabilities.extensions`. Otherwise it sends nothing. This narrowly amends C-003 for orders only.
  - **Retrieval path (D-052 as corrected, 2026-12-12):** the agents package's existing
    `pinnedRequest` egress (D-038, D-045). The Registry-specific card fetcher isn't used, because its
    User-Agent identifies the Registry verification worker.

**Rationale:**
- Only standard fields and operations are used.
- The correlation follows the specification's own multi-turn guidance.
- The completed negotiation task is never messaged, so the `-32004` problem from §7 of the spec
  can't arise.
- `GET_ORDER` keeps the status query on the same contract and the same audit path as the other
  order messages.

**Alternatives considered:**
- *Messages to the completed negotiation task:* `-32004` (A2A §3.1.1).
- *`ListTasks` by `contextId` for reconciliation:* not offered by the Market Agent (it returns
  `-32004` today), and unnecessary given `GET_ORDER`.
- *`CancelTask` for order cancellation:* forbidden by OD-7.
- *A mutable `status.message` on the completed creation task, so that `GetTask` shows the current
  status:* this would rewrite a terminal task's history.
- *Trusting the stored `endpoint_url`:* it may be stale.

---

## R-3 — Mapping results to A2A task states and errors (TQ-2) — part of Accepted D-048

The D-034 approach is reused. The task state reflects the protocol task; the `ORDER_RESPONSE`
payload's `result` and `reason` carry the AEN commercial result (FR-023). The full table is in
[contracts/a2a-order-mapping.md](contracts/a2a-order-mapping.md) §4. In summary:

| Situation | Answer |
|---|---|
| Order placed | `TASK_STATE_COMPLETED`, `result: PLACED` |
| Refusals: `NEGOTIATION_NOT_AGREED`, `AGREEMENT_ORDER_WINDOW_EXPIRED`, `PRODUCT_REMOVED`, `INSUFFICIENT_STOCK` | `TASK_STATE_REJECTED`, `result: REFUSED` with the reason. The seller declines to perform the task (as in D-034) |
| Already ordered (`PLACED` or `CANCELED`) | `TASK_STATE_REJECTED`, `result: ALREADY_ORDERED`, with the existing order |
| Cancellation applied | `TASK_STATE_COMPLETED`, `result: CANCELED` |
| Cancellation of an already-`CANCELED` order | `TASK_STATE_COMPLETED`, `result: ALREADY_CANCELED`. The same effect again (A2A §3.3.1 idempotency; OD-2) |
| `GET_ORDER` | `TASK_STATE_COMPLETED`, `result: FOUND` (with the order) or `NO_ORDER` |
| Unknown or another buyer's negotiation or order | `-32001`, reason `NEGOTIATION_NOT_FOUND` or `ORDER_NOT_FOUND`. Uniform; no task is created |
| Order extension not properly activated (header or `Message.extensions` incomplete or inconsistent) | `-32602`, reason `ORDER_EXTENSION_NOT_ACTIVATED` (OD-10). `-32008` stays reserved for the required negotiation extension |
| Commercial fields in a request, schema violation | `-32602`, reason `ORDER_CONTRACT_INVALID` |
| Correlation mismatch | `-32602`, reason `ORDER_CORRELATION_MISMATCH` |
| `messageId` reused with different content | `-32602`, reason `MESSAGE_ID_REUSED` (unchanged) |
| Unexpected processing error | Rolled back; `-32603`. Nothing is stored, so the same `messageId` can be retried |

- **Not used:** `TASK_STATE_SUBMITTED`, `WORKING`, `INPUT_REQUIRED` and `AUTH_REQUIRED`. Processing is
  synchronous and authentication happens before any task exists.
- **`TASK_STATE_FAILED`:** never persisted for order tasks, because an unexpected error rolls the
  whole transaction back.

---

## R-4 — The authoritative `agreedAt` (TQ-6) — Accepted D-049

**Decision:** `agreedAt` is the Market Agent's `negotiation.updated_at` on the row whose
`state = 'AGREED'`. No Feature 002 code, schema or behaviour changes.

**Evidence from the merged code:**
1. **Set once, in the agreeing transaction.** `market/negotiation/engine.ts` `finalize()` sets
   `state = 'AGREED'`, the agreed prices and `updated_at = store.nowIso()` in one `updateNegotiation`
   call. That call runs inside the message's `BEGIN IMMEDIATE` transaction.
2. **Frozen afterwards.** `market/store/schema.ts` trigger `negotiation_final_is_final` aborts **any**
   UPDATE once `state <> 'OFFERED'`. `negotiation_no_delete` forbids deletion. So `updated_at` of an
   `AGREED` row can never change after the agreement.
3. **Already published to the buyer.** `statusPayload()` sends it as the `OUTCOME` payload's
   `decidedAt` (`decidedAt: n.updated_at`). The buyer received exactly this timestamp in Feature 002.
4. **Corroborated by events.** The same `finalize()` call appends `NEGOTIATION_STATE_CHANGED` with
   `to: "AGREED"`, and the response appends `NEGOTIATION_FINISHED` with `outcome: "AGREED"`. Both are
   in the same transaction, in the append-only `agent_event` table. Their `occurred_at` comes from a
   separate `nowIso()` call in the same transaction, so it can differ from `updated_at` by a few
   milliseconds.
5. **Clock.** `AgentStore.now()` is the real system clock in production. Tests may inject a clock
   (D-046, unchanged). The 24-hour rule is therefore enforced on the Market Agent's own store clock,
   as OD-5 requires.

**Why the column rather than the event:**
- The owner asked to prefer existing Feature 002 event data if it gives reliable evidence. Both
  sources are reliable and existing. The column is chosen as the authority, and the events serve as
  corroborating evidence.
- The column is part of the authoritative negotiation record, typed, indexed by key and protected by
  the trigger, and it equals what the buyer was told (`decidedAt`).
- The event is a JSON summary that would have to be scanned and parsed, and its timestamp is a
  separate clock read.
- Tests assert that the two agree within the same transaction. Mismatch tolerance is the
  transaction's duration; the tests check that the event is at or after the column value and less
  than 1 second later.

**Window rule:** an order may be created while `now < agreedAt + 24 h` (86,400,000 ms) on the Market
Agent's store clock. At or after that instant the request is refused with
`AGREEMENT_ORDER_WINDOW_EXPIRED`. `orderWindowEndsAt` is reported in order responses for
transparency.

**Alternatives considered:**
- *A new `agreed_at` column:* changes Feature 002's schema and needs a backfill, for no added
  reliability.
- *The `NEGOTIATION_STATE_CHANGED` event's `occurred_at`:* reliable, but it is a secondary record and
  requires JSON parsing. Kept as corroboration.
- *The agreed offer's `issued_at`:* that is when the offer was made, not when it was accepted.
- *The buyer's clock or record:* not authoritative (OD-5, OD-6).

---

## R-5 — Atomic placement, cancellation and inventory (OD-1, OD-2, Q-R1) — Accepted D-050

**Decision:** each order operation runs in **one** `AgentStore.transaction` (`BEGIN IMMEDIATE`)
on the Market Agent's store, together with:
- the idempotency lookup and insert into the existing `processed_message` table;
- the event appends.

**Placement:**
1. Duplicate check on `processed_message (caller, messageId)`: replay or `MESSAGE_ID_REUSED`
   (unchanged logic).
2. Resolve the negotiation and check correlation (R-2).
3. Check, in this order:
   - is it `AGREED`? (`NEGOTIATION_NOT_AGREED`);
   - is it inside the window? (`AGREEMENT_ORDER_WINDOW_EXPIRED`);
   - does an order already exist? (`ALREADY_ORDERED`);
   - is the product active? (`PRODUCT_REMOVED`);
   - is there enough stock? (`INSUFFICIENT_STOCK`).

   The order of checks is fixed and deterministic.
4. Conditional decrement:
   `UPDATE catalog_product SET stock_quantity = stock_quantity - :q, updated_at = :now WHERE product_id = :p AND removed_at IS NULL AND stock_quantity >= :q`.
   This must affect exactly one row. Otherwise the transaction answers with the refusal, and nothing
   is decremented.
5. Insert into `market_order`. `negotiation_id` is UNIQUE, which enforces "one order ever"
   (OD-3) at the database level as a second line of defence.
6. Append the events (R-8), store the response in `processed_message`, then commit.

**Cancellation:**
1. Duplicate check, as above.
2. Resolve the order, scoped to the caller and the payload's negotiation.
3. Status change:
   `UPDATE market_order SET status = 'CANCELED', canceled_at = :now, cancel_task_id = :t WHERE order_id = :o AND buyer_agent_id = :caller AND status = 'PLACED'`.
   - **One row changed:** restore stock with
     `UPDATE catalog_product SET stock_quantity = stock_quantity + :q, updated_at = :now WHERE product_id = :p`.
     This has **no** `removed_at` filter and doesn't touch `removed_at`. That is Q-R1: the units go
     back to the existing record, and the product stays removed and not orderable. Then append
     `ORDER_CANCELED` and `STOCK_RESTORED`.
   - **No row changed** and the status is `CANCELED`: answer `ALREADY_CANCELED`, with no stock change.
4. Store the response and commit.

**Rationale:**
- **Serialization.**
  - `BEGIN IMMEDIATE` takes the write lock up front, so every writer queues on the same database:
    A2A messages, owner catalog changes, the expiry sweep, and the CLI processes.
  - Within the Market Agent process, transactions are synchronous (`AgentStore.transaction` refuses
    async callbacks), so no two order decisions interleave.
  - This is exactly the Feature 002 mechanism (D-037), reused.
- **No oversell.** The conditional `UPDATE` makes the stock check and the decrement one statement.
  The existing `CHECK (stock_quantity >= 0)` is a backstop that would abort the transaction.
- **Restore once.** The status guard `WHERE status = 'PLACED'` makes the transition single-use. A new
  trigger on `market_order` forbids any other status change, and any change to terms or identity.
  Restoration happens only when exactly one row changed, inside the same transaction.

**Alternatives considered:**
- *Read-then-write without the conditional `UPDATE`:* correct under `BEGIN IMMEDIATE` too, but
  weaker if the code is ever refactored.
- *A separate reservation table:* belongs to OD-1 B, which was not chosen.
- *Application-level locks or a queue:* unnecessary, because SQLite already serializes writers
  (Constitution XI).

---

## R-6 — Owner stock edits that run alongside orders (TQ-3) — owner decision OD-9: **option B accepted** (2026-12-12; D-050)

**Facts from the merged code:**
- `market/catalog/repository.ts` `upsertProduct` sets `stock_quantity` to the owner's value in a
  `BEGIN IMMEDIATE` transaction. So owner edits and order decisions are already serialized: never
  interleaved, never torn (FR-013 holds as is).
- `upsertProduct` also re-adds a removed product (`removed_at = NULL`). It **always** sets stock to
  the value supplied, because the owner API and CLI require `stockQuantity` / `--stock`.

**Two consequences that serialization alone doesn't solve:**
1. **Lost update.** The owner lists stock 10. An order then decrements it to 8. The owner, intending
   "+2", puts 12. The store now says 12, so the order's decrement has been silently overwritten.
   - Nothing is oversold relative to the store, so the system invariant holds.
   - But the owner's physical stock and the store disagree.
2. **Q-R1 re-add.** "If the owner explicitly re-adds the product later, the restored stock becomes
   available again." With today's absolute `put`, the re-add overwrites the restored units with
   whatever stock the owner types. They survive only if the owner retypes them.

**Options for the owner:**

| Option | Behaviour | Feature 002 impact |
|---|---|---|
| **A** | Keep the absolute `put` unchanged. Document that `put` sets the available stock as of now, and that owners should `catalog list` first. On a re-add, the owner must include restored units in `--stock`. | None |
| **B (recommended)** | Make stock changes on an existing product conditional. If `put` changes stock, it must carry `expectedStockQuantity` (CLI `--expected-stock`), the value the owner last saw. If current stock differs, because an order or cancellation ran in between, it is refused with 409 `STOCK_CHANGED`, nothing changes, and the current value is shown. Also, `stockQuantity` / `--stock` becomes optional for an existing product: omitted means "keep current stock". That makes a Q-R1 re-add keep the restored units exactly. New products are unaffected. | Additive owner-API change. Existing-product `put` with `--stock` now also needs `--expected-stock`. Feature 002 tests and quickstart for re-put need updating |
| **C** | Keep the absolute `put`, and add a relative `catalog adjust-stock <productId> --by <±n>`, refused if the result would be negative. Re-add without `--stock` keeps current stock, as in B. | Additive only. The lost update remains possible through `put` |

**Recommendation:** B. It turns a silent lost update into a visible refusal, and it implements Q-R1
literally. The cost is one extra flag on an owner command. It is a behaviour change to the Feature 002
owner interface (Constitution III and XIII), so it needs the owner's decision before task generation.
**Accepted semantics (owner, 2026-12-12):**
- For an existing product, `put` without `--stock` keeps the current stock.
- For an existing product, `--stock` requires `--expected-stock`.
- `--expected-stock` is compared with the persisted stock atomically, in the same SQLite write
  transaction.
- On a mismatch, the answer is `STOCK_CHANGED` and no part of the `put` is applied, including
  metadata.
- New-product creation is unchanged.
- A re-add without `--stock` keeps Q-R1 restored stock.
- There is no adjust-stock command.
- Stock representation and validation are unchanged.

---

## R-7 — Idempotency, retries and reconciliation (FR-011, FR-031, TQ-4) — Accepted D-051

**Decision (seller):** reuse `processed_message` (caller, messageId, SHA-256 digest of canonical
params, stored response) unchanged.
- Successful responses are stored and replayed, and that includes REJECTED refusal tasks: a duplicate
  of a refused request replays the refusal.
- `-32001` and `-32602` errors aren't stored. They don't depend on mutable state in a way that
  matters, and they can be retried.
- A new logical attempt after a confirmed refusal uses a **new** `messageId` (see "Buyer" below), so a
  replayed old refusal can never hide a now-possible order.

**Decision (buyer):**
- **Record before sending.** Every outgoing order message is first recorded in the existing
  `outbound_message` table (`payload_json` = the exact JSON-RPC body), keyed by its `messageId` and
  linked to the negotiation. In the same transaction, the buyer's `buyer_order` row gets
  `request_state = 'REQUESTED'` for a placement, or `cancel_state = 'REQUESTED'` for a cancellation
  (data-model.md §2.1).
- **Transport retry within one command:** one immediate resend of the identical body, as in the
  Feature 002 `exchange()`. That makes at most 2 attempts.
- **Unconfirmed until answered.** If there's still no valid response, the request stays unconfirmed.
  `outbound_message.response_json` stays NULL and the order copy stays `REQUESTED`. The command
  reports "unconfirmed" and exits 1. Nothing is reported as placed or refused.
- **Reconciliation** with `order status <negotiationId>`:
  1. If an order message for that negotiation is unconfirmed, resend its stored body (same
     `messageId`) once. A fresh token goes in the header; the body is byte-identical. The seller
     replays or processes it.
  2. Then send `GET_ORDER` with a new `messageId`, and record the authoritative answer.
- **New attempts.**
  - `order place` refuses to start a new attempt while one is unconfirmed. It tells the owner to run
    `order status` first.
  - After a confirmed refusal, `order place` uses a new `messageId`.
  - After a confirmed placement, it is refused locally as `ALREADY_ORDERED`, without contacting the
    seller.
- **Bounds.** At most 2 transport attempts per command, and at most 1 stored-message resend per
  `order status`. There are no background retries, timers or daemons (the Personal Agent stays
  client-only).

**Refusal idempotency clarification (owner, 2026-12-12; after US2; D-051).**
  - **Business refusals are persisted.** A valid order request that receives a deterministic
    business refusal is stored with its original response under the caller and message ID. Business
    refusals are `NEGOTIATION_NOT_AGREED`, `AGREEMENT_ORDER_WINDOW_EXPIRED`, `ALREADY_ORDERED`,
    `PRODUCT_REMOVED` and `INSUFFICIENT_STOCK`, each a `TASK_STATE_REJECTED` task.
  - **Replay.** Replaying the same message ID with the same request returns the original refusal. A
    new attempt after business conditions change must use a new message ID.
  - **Validation failures are not persisted.** These include extension activation, contract and
    correlation errors, `NEGOTIATION_NOT_FOUND`, and HTTP 401/403/503. A corrected request may reuse
    the same message ID.
  - **No side effects.** A business refusal never creates an order, decrements stock or consumes the
    negotiation's one-order allowance.

**Rationale:** this reuses the exact Feature 002 mechanisms (`outbound_message`, `processed_message`,
replay), and makes reconciliation an explicit owner action. A lost response can always be resolved:
- if the original message was processed, the replay returns its result;
- if it wasn't, it is processed now;
- `GET_ORDER` confirms either way.

**Alternatives considered:**
- *Automatic background retry loops:* the Personal Agent would need a long-running worker, which goes
  beyond its client-only role.
- *Unbounded retries:* rejected by FR-031.

---

## R-8 — Records, events and timeline (FR-024 to FR-028)

**Decision:**
- **Per-store migration.** Each agent store gets migration **v2**, which is additive.
- **Event list.**
  - `EVENT_TYPES` gains order events (data-model.md §3).
  - The v1 migration keeps a frozen copy of the Feature 002 list, so migration history stays
    reproducible.
- **Rebuilding `agent_event`.**
  - **Why.** SQLite can't alter a CHECK constraint, so the event type CHECK can only be extended by
    rebuilding the table.
  - **Steps (v2).** Create `agent_event_v2` with the extended CHECK and a new nullable `order_id`
    column, copy every row preserving `seq` and `event_id`, drop the old table, rename, and recreate
    the index and the append-only triggers. All of this happens in the migration's single
    transaction.
  - **Safety.** The append-only triggers block UPDATE and DELETE, not DROP TABLE. The rebuild runs
    only inside the versioned migration.
  - **Preservation boundary.**
    - The `agent_event` table definition is the one intentional exception: an extended CHECK and
      `order_id`.
    - Its rows, their order and the `seq` numbering are preserved.
    - Its index and triggers are recreated with identical definitions.
    - Every other Feature 002 schema object is byte-identical.
    - A failure rolls back completely.
    - Fresh and upgraded stores converge.

    See data-model.md §3 and tasks.md T009.
- **Export.** It adds `orderId` (null for Feature 002 events).
- **Timeline.** It already tolerates extra fields. It gains an `order` column and an `--order <id>`
  filter, and `--negotiation` keeps working because order events carry the negotiation ID.
- **Truth labels.** All order events are `LIVE` (the `TRUTH_LABELS` list is unchanged).
- **Secrets.** Summaries go through the existing `assertNonSecretSummary`.

**Alternatives considered:**
- *A separate `order_event` table:* splits the timeline and needs a second export path.
- *Dropping the CHECK:* weakens a Feature 002 integrity guarantee.

---

## R-9 — Owner order listing (FR-018)

**Decision:** `GET /owner/v1/orders` on the Market Agent, with an optional `status` filter. It reuses
the catalog routes' owner authentication unchanged: the owner credential is verified with the
Registry against this Market Agent, failures are uniform, and no caller-supplied owner ID is
accepted. A thin `orders` CLI reads the same `--config` file as `catalog`. See
[contracts/market-agent-owner-orders.openapi.yaml](contracts/market-agent-owner-orders.openapi.yaml).
No cancellation route is offered to the seller (OD-2).

---

## R-10 — Concurrency evidence (SC-004, SC-005, SC-005a)

**Decision:** the integration tests drive the Market Agent's A2A endpoint over loopback.
- **How.**
  - They reuse the harness, the `test/support/a2a.ts` helpers (`buyerToken`, `sendMessage`) and the
    Registry rate-policy test seam (D-041), as the Feature 002 concurrency test does.
  - Agreements are created through the real negotiation flow, so every order comes from a real
    `AGREED` negotiation.
- **Placement.** Stock S, with at least 10 parallel `PLACE_ORDER` requests from distinct agreements
  whose quantities sum to more than S, repeated 20 times. Each run asserts:
  - stock is never below 0;
  - the total placed is at most S;
  - final stock = S − the total placed;
  - every request got `PLACED` or `INSUFFICIENT_STOCK`.
- **Duplicates.** 10 parallel duplicates (same `messageId`) and 10 new-`messageId` requests for one
  agreement each produce exactly 1 order and exactly 1 `STOCK_DECREMENTED` event.
- **Cancellation.** 10 sequential and 10 parallel `CANCEL_ORDER` requests produce exactly 1
  `STOCK_RESTORED` event, repeated 20 times.
- **Cross-process.** A second process opens the store (`test/support/storeChild.ts`) and applies
  owner stock edits during order bursts. This checks serialization across processes.

---

## R-11 — Order identifiers and money

- **Identifiers.** `orderId` is a UUID from the existing `newId()`. Every task ID is server-generated
  in the same way.
- **Money and terms.**
  - Money uses the Feature 002 `money` shape: integer USD cents.
  - `unitPrice` and `totalPrice` are copied from `negotiation.agreed_unit_price_cents` and
    `agreed_total_cents`.
  - `productName` and `unit` come from the agreed offer row (`offer` keyed by `current_offer_id`).
  - The current catalog is never read for terms (FR-006, OD-8).

---

## R-12 — Out-of-scope confirmations

This feature adds no new dependency, service, broker, dashboard, LLM, wallet, payment, AP2, x402,
MCP, blockchain or fulfillment. No Registry change is made, and Feature 002 contracts are unchanged
except the owner catalog `put` under OD-9. The Market Agent card gains one extension entry.

## Summary of technical questions

| TQ | Resolved by | Status |
|---|---|---|
| TQ-1 contract and activation | R-1 | Accepted D-047 |
| TQ-2 state and error mapping | R-3 | Accepted D-048 |
| TQ-3 owner stock edits vs orders | R-6 | Owner decision OD-9 = B (accepted); D-050 |
| TQ-4 retry bound and reconciliation | R-7 | Accepted D-051 |
| TQ-5 locating the Market Agent and negotiation | R-2 | Accepted D-048 |
| TQ-6 `agreedAt` source | R-4 | Accepted D-049 |
| TQ-7 correlation fields and resolved states | R-2, R-3 | Validated against pinned v1.0.1; Accepted D-048 |
