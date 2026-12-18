# A2A Extension Specification — AEN Order v1

| Item | Value |
|---|---|
| **Extension URI** | `urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296` |
| **Version** | 1.0 (payload fields `contract: "aen.order"`, `version: "1.0"`) |
| **Status** | Accepted, D-047 (owner, 2026-12-12) |
| **A2A base** | A2A v1.0.1, extension mechanism §4.6 (`a2a.proto` pinned by D-024) |
| **Payload schema** | [order-v1.schema.json](order-v1.schema.json) (JSON Schema 2020-12, Ajv strict) |
| **Hosting** | None. The URI is an identifier only |

Once approved, this one identifier is used byte for byte in:
- the Market Agent card;
- every order request's `A2A-Extensions` header and `Message.extensions`;
- the schema `$id`;
- the tests.

## 1. Purpose

The extension carries AEN order semantics over standard A2A messages (OD-7):
- placing an order from an `AGREED` negotiation;
- cancelling a placed order (the buyer owner only);
- querying an order's status.

It defines no A2A methods, fields or task states. Orders are never paid. Payment, settlement and
fulfillment are outside this extension.

## 2. Declaration (Market Agent card)

The card adds one entry to `capabilities.extensions`, after the unchanged negotiation entry:

```json
{ "uri": "urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296",
  "description": "AEN order contract v1 (place, cancel and query orders from agreed negotiations).",
  "required": false }
```

- **Why `required: false`:** with `true`, A2A §3.3.4 would require every request to declare it,
  including unchanged Feature 002 negotiation requests.
- **No new skill:** the Personal Agent card is unchanged, and so is the Registry's verified card copy,
  which omits `capabilities.extensions` (D-039).
- **Consumed by the buyer:** before every order message, the Personal Agent reads this entry from the
  Market Agent's live card, fetched from the Registry-verified origin (D-052). Without the entry, no
  order message is sent.

## 3. Activation (client)

On each order request, the client uses **both** mechanisms. Under the JSON-RPC HTTP binding, A2A
v1.0.1 §9.2 requires service parameters to travel as HTTP headers, so `Message.extensions` alone is
not enough:
- **The HTTP header** `A2A-Extensions` is one comma-separated field with both URIs. The negotiation
  extension is required by the card (§3.3.4), and the order extension is activated for this request
  (§3.2.6, §4.6.1).
- **`Message.extensions`** contains exactly the order URI. The message carries order content (proto
  field 7).

If an order request's activation is incomplete or inconsistent, the server answers `-32602` with
reason `ORDER_EXTENSION_NOT_ACTIVATED`, and nothing changes. `-32008` is reserved for the
`required: true` negotiation extension (OD-10, D-048).

The server's response lists the order URI in `status.message.extensions`. v1.0.1 defines no response
header echo, and none is added. The full acceptance matrix is in
[a2a-order-mapping.md](a2a-order-mapping.md) §2.

## 4. Message rules

- **Parts:** exactly one Part, `mediaType: "application/json"`, whose `data` is valid against the
  schema.
- **Direction:**
  - buyer → seller: `PLACE_ORDER`, `CANCEL_ORDER` and `GET_ORDER`;
  - seller → buyer: `ORDER_RESPONSE`, in the terminal task's `status.message`.
- **Identity:** the validated token's `sub`, never a payload field. No payload carries an owner ID.
- **Terms:** buyer payloads carry no product, quantity or price. The order's terms come only from the
  Market Agent's persisted agreement (FR-002, FR-006).
- **Correlation:** a new task per request, the negotiation's `contextId`, and
  `referenceTaskIds = [negotiation taskId]` ([a2a-order-mapping.md](a2a-order-mapping.md) §3).
- **Truth label:** `truthLabel: "LIVE"` on every payload.
- **Notice:** every `ORDER_RESPONSE` carries the fixed notice that the order is not paid, and that
  payment, settlement and fulfillment are outside Feature 003.

## 5. Security

- **Same tokens and checks as negotiation.** The order extension uses the bearer scheme
  `aenAgentToken` and the checks already required by the negotiation extension (D-039).
- **Card consistency.** Tests check that the served card declares both extensions with the stated
  `required` values.

## 6. Versioning

Strict v1, as D-035 defines it: no unknown fields. Any change produces a new version under a new
identifier, declared side by side during a transition (A2A §4.6.3).
