# Contract — Commands (Feature 003)

These follow the Feature 002 conventions unchanged
([../../002-a2a-agent-interaction-negotiation/contracts/cli.md](../../002-a2a-agent-interaction-negotiation/contracts/cli.md)):
- package `services/agents`;
- `--config <file>` (D-043), never the shell environment;
- secrets never printed;
- exit codes: `0` success, `1` refused, failed or unconfirmed, `2` usage error. The one exception is
  `order place`: a confirmed seller refusal is a complete, confirmed answer, so it exits `0` (see
  "Exit codes for `order`"); `order cancel` of an order the seller does not know exits `1`.

No new long-running process is added. The Market Agent and Personal Agent processes are unchanged
apart from the new code paths.

## `order` — buyer owner's order commands (Personal Agent, client-only)

Every subcommand identifies the agreement by its **negotiation ID**: one agreement has at most one
order (OD-3).

```text
npm run order -- --config <personal file> place  <negotiationId>
npm run order -- --config <personal file> cancel <negotiationId>
npm run order -- --config <personal file> status <negotiationId>
npm run order -- --config <personal file> list
```

### `place`

The buyer owner's explicit request (FR-001, A-1).
1. **Refused locally, with no request sent, when:**
   - the negotiation is unknown or not `AGREED` in the buyer's records;
   - the buyer's copy already shows an order (`ALREADY_ORDERED`, printed with the order);
   - a previous order message for this negotiation is still unconfirmed. The command prints "run
     `order status` first".
2. **Sending:**
   - The buyer checks the seller is ACTIVE and gets a fresh verified endpoint, through the Registry
     public profile of the negotiation's `seller_agent_id` (R-2).
   - It obtains a token.
   - It records the message in `outbound_message` and sets the copy to `REQUESTED`.
   - It sends `PLACE_ORDER` with at most 2 transport attempts of the identical body.
3. **Printed results:**
   - **`PLACED`:** the order ID, terms, placed time, order-window end, and "not paid; payment and
     fulfillment are outside Feature 003".
   - **`REFUSED <reason>`:** the agreement stays `AGREED`. A new `place` is possible while the window is
     open.
   - **`DISPUTED`:** the reported terms differ from the agreement, and the mismatch is printed.
   - **`FAILED <reason>`** (clarified 2026-12-18): a received definitive technical error (HTTP 401,
     403 or 503, or a JSON-RPC error other than the uniform `NEGOTIATION_NOT_FOUND` refusal).
     `request_state = FAILED`, an `ORDER_REQUEST_FAILED` event, exit 1. No order exists; the request is
     closed and never resent automatically; the owner may run `place` again (a new message ID).
   - **Unconfirmed** (no valid response, a timeout or a lost response): exit 1; `request_state` stays
     `REQUESTED` and `order status` resends the stored message (same message ID and body).

### `cancel`

The buyer owner's explicit cancellation of a `PLACED` order (OD-2).
1. **Refused locally when:**
   - the copy has no confirmed order ID (run `order status` first);
   - a cancellation message is still unconfirmed.

   A **confirmed order ID** is an order ID the buyer received in a validated seller answer for this
   negotiation and kept in its copy. It does not mean the copy's `request_state` is `CONFIRMED`: a
   `DISPUTED` copy that holds such an ID may still request cancellation (clarified 2026-12-18). The
   buyer's local state never authorizes anything. The Market Agent independently checks:
   - the authenticated buyer;
   - that the negotiation belongs to that buyer;
   - that the order ID belongs to that negotiation;
   - its own order state.

   It cancels only an order that is `PLACED` in its authoritative record. Order statuses remain
   exactly `PLACED` and `CANCELED`.

   If the copy already shows `CANCELED` and the cancellation is confirmed, the command reports it
   again with exit 0, without contacting the seller.
2. **Sending:** ACTIVE check and endpoint, token, record, then `CANCEL_ORDER` in a **new task**. Never
   A2A `CancelTask` (OD-7).
3. **Printed results:**
   - **`CANCELED`** or **`ALREADY_CANCELED`:** the stock-restored note comes from the seller's response.
   - **Order not found:** `REFUSED ORDER_NOT_FOUND`, exit 1 (`cancel_state = REFUSED`).
   - **Failed** (clarified 2026-12-18): HTTP 401, 403 or 503, or any other definitive JSON-RPC error.
     `cancel_state = FAILED` (a buyer-side observation only; the order stays `PLACED`), an
     `ORDER_REQUEST_FAILED` event, exit 1. The request is closed: `order status` does not resend it.
     The owner may run `order cancel` again, which sends a new message ID.
   - **`DISPUTED`** (clarified 2026-12-18): the answer contradicts the copy, for example with
     another order ID, other terms, or an order not reported `CANCELED`.
     - **What is recorded.** The dispute is kept on the copy (`request_state = DISPUTED` with
       `mismatch_json` and an `ORDER_DISPUTED` event). The cancellation is never reported as
       `CONFIRMED` or `REFUSED`: `cancel_state` stays `REQUESTED`.
     - **The request record.** The stored cancellation message keeps its body, and the seller's answer
       closes it (D-051), so `order status` never resends it automatically.
     - **What the owner sees.** The command and later `order status` calls exit 1 and say that manual
       review is required.
     - **What does not change.** The copy follows the seller again only for a valid answer, for
       example `FOUND` `CANCELED` after a real transition. No new order status is introduced.
   - **Unconfirmed** (no valid response, a timeout or a lost response): exit 1; `cancel_state` stays
     `REQUESTED`, and `order status` resends the stored message with the same message ID and body.

### `status` — reconciliation and status (FR-017, FR-031)

1. If an order message for this negotiation is unconfirmed, the command resends its stored body once,
   with the same `messageId` and a fresh token, and records the answer.
2. It then sends `GET_ORDER` with a new `messageId` and prints the authoritative status: `PLACED`,
   `CANCELED` or `NO_ORDER`.
3. It updates the buyer's copy only from validated responses. A contradiction is recorded as a
   dispute observation (OD-6).

### `list`

Reads the buyer's own store only, with no network. It prints each order copy: negotiation ID, order
ID, request state, observed status, terms, and cancellation state.

**Exit codes for `order`:** `0` confirmed result (including a confirmed refusal for `place`, and
`NO_ORDER` for `status`). `1` local refusal, `DISPUTED` (a seller answer that contradicts the
agreement needs the owner's attention; clarified 2026-12-12), unconfirmed, or a seller, Registry or
token failure. `2` usage error.

## `orders` — Market Agent owner's order listing

```text
npm run orders -- --config <catalog file> list [--status PLACED|CANCELED]
```

A thin client for [market-agent-owner-orders.openapi.yaml](market-agent-owner-orders.openapi.yaml),
using the same `--config` file and owner credential as `catalog`. It prints the orders with
negotiation ID, buyer agent ID, terms, status and times, followed by the not-paid notice. There is no
seller cancel command (OD-2).

## `catalog put` — changed by owner decision OD-9 (option B, accepted)

```text
npm run catalog -- --config <catalog file> put <productId> --name <text> --unit <text> \
     --list-price <USD> --floor-price <USD> [--stock <integer> [--expected-stock <integer>]]
```

- **New product:** unchanged from Feature 002. `--stock` is required, and `--expected-stock` is
  refused as a usage error.
- **Existing product, active or removed (a `put` on a removed product re-adds it):**
  - **Without `--stock`:** the name, unit and prices are updated, and stock is kept. A re-add after a
    Q-R1 cancellation keeps the restored units.
  - **With `--stock`:** `--expected-stock` is required; without it, the command is refused (exit 2,
    and the server answers 400). The Market Agent compares the expected value with the persisted
    stock in the same write transaction.
    - **Match:** the whole `put` is applied.
    - **Mismatch:** 409 `STOCK_CHANGED` with the current stock. **Nothing** is applied, including
      metadata and re-add, and the command exits 1.
- **Validation:** stock values keep the Feature 002 representation and validation (integer ≥ 0).
  There is no `adjust-stock` command.
- **API:** the Feature 002 owner `PUT /owner/v1/catalog/products/{productId}` body changes:
  - `stockQuantity` becomes optional for existing products;
  - a new optional integer `expectedStockQuantity` is added, required when `stockQuantity` is given
    for an existing product;
  - a new 409 response is added, with `reason: STOCK_CHANGED` and `currentStockQuantity`.

  The task plan updates `contracts/market-agent-owner.openapi.yaml` in Feature 002's directory as a
  documented amendment, referencing OD-9.

## `events export` and `timeline` — extended

- **`events export`:** output records gain `orderId`, which is `null` for Feature 002 events. The
  command is otherwise unchanged.
- **`timeline`:**
  - adds an **order** column;
  - adds the filter `--order <orderId>`;
  - `--negotiation <id>` now also shows that negotiation's order events, because they carry the
    negotiation ID;
  - merge order, truth-label handling and error behaviour are unchanged.
