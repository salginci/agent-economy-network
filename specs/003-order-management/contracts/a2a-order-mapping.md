# Contract — A2A Order Interaction Mapping (Feature 003)

**Status:** accepted, D-047 and D-048 (owner, 2026-12-12).

**Normative basis:** A2A v1.0.1 (D-024):
- `specification/a2a.proto` at commit `3303592588e388e62e0f69f701af531d2f4e3991`, SHA-256
  `e195bf96…4016`, re-verified 2026-12-12;
- `docs/specification.md` from the same commit.

Section numbers refer to that document. This contract adds no A2A methods, fields or task states
(FR-021). The Feature 002 mapping ([../../002-a2a-agent-interaction-negotiation/contracts/a2a-mapping.md](../../002-a2a-agent-interaction-negotiation/contracts/a2a-mapping.md))
is unchanged and still governs negotiation messages.

## 1. Binding, methods and extensions

| Item | Value |
|---|---|
| Binding and endpoint | Unchanged: JSON-RPC 2.0 at the Market Agent's `<origin>/a2a/jsonrpc` |
| Methods used for orders | `SendMessage` (all order operations); `GetTask` (read an order task); `CancelTask` is never used for orders |
| Order extension | `urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296` ([order-extension.md](order-extension.md)) |
| Payload schema | [order-v1.schema.json](order-v1.schema.json) |

## 1a. Before sending (Personal Agent; D-052)

1. Registry public profile of the seller: the ACTIVE check, plus endpoint selection from the verified
   card copy.
2. A live card fetch: one `GET <verified origin>/.well-known/agent-card.json`. It goes through the
   agents' existing egress, which is the Feature 001 `pinnedRequest`, reused under D-038. That egress
   enforces:
   - the address policy (SSRF);
   - DNS pinning;
   - no redirects: any 3xx fails with `REDIRECT_NOT_ALLOWED`;
   - TLS verification;
   - the size and time limits.

   It identifies itself as `AEN-Agent` (D-052).
3. The fetched card must:
   - pass Feature 001 card validation;
   - have a JSON-RPC 1.0 interface URL equal to the selected endpoint;
   - have a `capabilities.extensions` entry for the order URI.

   Otherwise nothing is sent. The reason is one of `COUNTERPART_CARD_UNAVAILABLE`,
   `COUNTERPART_CARD_INVALID`, `COUNTERPART_CARD_ENDPOINT_MISMATCH` or
   `ORDER_EXTENSION_NOT_ADVERTISED`.
4. The check runs for **every** order message: `PLACE_ORDER`, `CANCEL_ORDER`, `GET_ORDER`, and a
   reconciliation resend of a stored body. Its result is never cached between messages.
5. The card is used only for this check. No URL in it is contacted, and the message goes to the
   Registry-selected endpoint (which the card must equal).

**Amendment (D-058, 2026-12-22; approved, not implemented):** steps 1 to 5 become the common
[security bootstrap](../../002-a2a-agent-interaction-negotiation/contracts/agent-cards.md#security-bootstrap-d-058),
also used for negotiation. For order messages it additionally requires the order extension, and it now also
requires the negotiation and signed-request extensions and `AEN-Signature`. Order states, idempotency,
reconciliation and cancellation (D-047 to D-051) are unchanged.

## 2. Extension activation: both mechanisms, on every order request

**Pinned basis (A2A v1.0.1):**
- **§3.2.6:** `A2A-Extensions` is a standard service parameter: "comma-separated list of extension
  URIs that the client wants to use for the request".
- **§9.2 (JSON-RPC binding):** service parameters "**MUST** be transmitted using standard HTTP request
  headers". Multiple values "SHOULD be comma-separated in a single header field".
- **§4.6.1:** clients opt in "through binding-specific mechanisms such as HTTP headers". The example
  sends the extension in the `A2A-Extensions` header **and** lists it in `Message.extensions`.
- **Proto field 7, `Message.extensions`:** "The URIs of extensions that are present or contributed
  to this Message".

So for the JSON-RPC HTTP binding, `Message.extensions` alone does **not** activate an extension. The
HTTP header activates it for the request, and `Message.extensions` states that this message carries
the extension's content. Every order `SendMessage` therefore carries both.

| Mechanism | Value on every order `SendMessage` |
|---|---|
| HTTP header `A2A-Extensions` | One header field: `urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72,urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296`. The negotiation URI is included because the card marks it `required: true` (§3.3.4). The order URI activates the order extension for this request |
| `params.message.extensions` | Exactly `["urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296"]` |

**Other headers:**

| Header | Value |
|---|---|
| `Authorization` | `Bearer <agent token>`, unchanged (Feature 002 token issuer, `aud` = Market Agent ID) |
| `A2A-Version` | `1.0` |
| `Content-Type` | `application/json` |

**Which requests are order requests:** a `SendMessage` is an **order request** if its
`Message.extensions` contains the order URI, **or** its single data Part has `contract: "aen.order"`.
- Every other `SendMessage` takes the unchanged Feature 002 negotiation path.
- The order URI in the header alone doesn't make a request an order request. A client may list it
  while sending a negotiation message, and that message stays on the negotiation path.

**Server acceptance matrix (OD-10, D-048).** Checked in this order, before any state change.

| # | Condition | Result |
|---|---|---|
| 1 | `A2A-Version` isn't `1.0` | `-32009` (unchanged) |
| 2 | Header lacks the **negotiation** URI (`required: true` in the card) | `-32008` `ExtensionSupportRequiredError`, unchanged Feature 002 behaviour, for every request |
| 3 | Order request, and the header lacks the **order** URI | `-32602`, reason `ORDER_EXTENSION_NOT_ACTIVATED` |
| 4 | Order request, and `Message.extensions` isn't exactly `[order URI]` (missing, empty, only the negotiation URI, both URIs, or any other URI) | `-32602`, reason `ORDER_EXTENSION_NOT_ACTIVATED` |
| 5 | Order request with both mechanisms correct | Order path: then schema (`ORDER_CONTRACT_INVALID`), ownership, correlation and duplicates (§3) |
| 6 | Not an order request | Feature 002 negotiation path. Valid negotiation behaviour is unchanged. A negotiation message whose `Message.extensions` omits the negotiation URI is `-32602` `NEGOTIATION_CONTRACT_INVALID` (corrected 2026-12-12; previously `-32008`). Message-level declaration is validated separately from header activation |

- **No state change on rows 1–4.** Nothing is written: no `processed_message` row, no task, order,
  event or stock change.
- **The order extension is never answered with `-32008`.** That code is reserved for the
  `required: true` negotiation extension (A2A v1.0.1 §3.3.2, §3.3.4).

**Response reporting:**
- The pinned v1.0.1 defines no response header or field that echoes the activated extensions. The
  Market Agent therefore adds **no** response `A2A-Extensions` header, and invents no field.
- The response reports the extension through the standard field available for it: the task's
  `status.message.extensions` is exactly `[order URI]`, because that message carries an
  `ORDER_RESPONSE` payload (proto field 7). Feature 002 negotiation responses keep listing only the
  negotiation URI.
- The buyer rejects a response whose `status.message.extensions` isn't exactly `[order URI]`
  (`INVALID_SELLER_RESPONSE`).

**Decision OD-10 (owner, 2026-12-12; clarifies D-048):**
- A2A v1.0.1 defines `-32008` only for an extension "marked as `required: true` in the Agent Card"
  that the client didn't declare (§3.3.2, §3.3.4).
- So `-32008` is used only for the negotiation extension.
- Incomplete or inconsistent activation of the optional order extension is `-32602` `InvalidParams`
  with `ErrorInfo.reason = ORDER_EXTENSION_NOT_ACTIVATED` and `domain = "aen.order"`.
- The `aen.order` v1.0 payload contract is unchanged.

## 3. Message shape and correlation

The `SendMessageRequest.message` has:
- **`role`:** `ROLE_USER`.
- **`messageId`:** a new UUID per logical request. It is reused byte-for-byte on a resend of the same
  request (R-7).
- **`taskId`:** **absent**. Every order operation creates a new task (§3.4.2; OD-7).
- **`contextId`:** the negotiation's `contextId` that the Market Agent returned in Feature 002. This
  starts a new task in an existing context (§3.4.3).
- **`referenceTaskIds`:** exactly `["<the negotiation's taskId>"]` (§3.4.3, proto field 8).
- **`extensions`:** exactly `["urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296"]`.
- **`parts`:** exactly one Part with `mediaType: "application/json"`, whose `data` is a `PLACE_ORDER`,
  `CANCEL_ORDER` or `GET_ORDER` payload.

`configuration.acceptedOutputModes` is `["application/json"]`, as in Feature 002.

**Example: `PLACE_ORDER`**

```json
{
  "jsonrpc": "2.0", "id": "<rpc id>", "method": "SendMessage",
  "params": {
    "message": {
      "role": "ROLE_USER",
      "messageId": "<uuid>",
      "contextId": "<negotiation contextId>",
      "referenceTaskIds": ["<negotiation taskId>"],
      "extensions": ["urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296"],
      "parts": [{ "mediaType": "application/json",
                  "data": { "contract": "aen.order", "version": "1.0", "type": "PLACE_ORDER",
                            "negotiationId": "<uuid>", "truthLabel": "LIVE" } }]
    },
    "configuration": { "acceptedOutputModes": ["application/json"] }
  }
}
```

**The response is always `SendMessageResponse.task`.** The task has:
- a new server-generated `id`;
- `contextId` equal to the negotiation's;
- a terminal `status.state`;
- a `status.message` with:
  - `role: ROLE_AGENT`, a new `messageId`, `taskId` = the new task and the same `contextId`;
  - `referenceTaskIds: ["<negotiation taskId>"]`;
  - `extensions: [order URI]`;
  - one data Part with an `ORDER_RESPONSE` payload.

**What the Market Agent checks, in order (before any state change):**
1. `A2A-Version` (`-32009`), and the negotiation URI in the header (`-32008`), both unchanged. Then
   the A2A Message shape.
2. Classification and order-extension activation (§2 matrix rows 3–6):
   - for an order request, both mechanisms must be complete and consistent. Otherwise the answer is
     `-32602` / `ORDER_EXTENSION_NOT_ACTIVATED`;
   - anything that isn't an order request takes the unchanged Feature 002 negotiation path.
3. The payload must be valid against the schema; otherwise `-32602` / `ORDER_CONTRACT_INVALID`. Any
   product, quantity or price field fails here (FR-002).
4. The negotiation must exist **and** belong to the token's `sub`. Otherwise the answer is `-32001`
   with reason `NEGOTIATION_NOT_FOUND` (or `ORDER_NOT_FOUND` for `CANCEL_ORDER`). The answer is
   uniform for "unknown" and "another buyer's".
5. `taskId` must be absent, `contextId` must equal the negotiation's `context_id`, and
   `referenceTaskIds` must equal `[negotiation.task_id]`. Otherwise `-32602` /
   `ORDER_CORRELATION_MISMATCH`. Per §3.4.1, the agent rejects a `contextId` it can't accept and never
   generates a new one.
6. Idempotency on (caller, `messageId`) with the canonical-params digest. The same digest replays the
   stored response. A different digest gives `-32602` / `MESSAGE_ID_REUSED`.

## 4. Result → task state mapping (D-034 approach, applied to orders)

The task state represents the protocol task. The `ORDER_RESPONSE` `result` and `reason` represent
the AEN commercial result (FR-023). Tests assert both layers for every row.

| Request | AEN result (`result` / `reason`) | `TaskState` | `order` in payload | Stock |
|---|---|---|---|---|
| `PLACE_ORDER` | `PLACED` | `TASK_STATE_COMPLETED` | yes, `PLACED` | − quantity, once |
| `PLACE_ORDER` | `REFUSED` / `NEGOTIATION_NOT_AGREED` | `TASK_STATE_REJECTED` | no | unchanged |
| `PLACE_ORDER` | `REFUSED` / `AGREEMENT_ORDER_WINDOW_EXPIRED` | `TASK_STATE_REJECTED` | no | unchanged |
| `PLACE_ORDER` | `ALREADY_ORDERED` (existing order is `PLACED` or `CANCELED`) | `TASK_STATE_REJECTED` | yes, the existing order | unchanged |
| `PLACE_ORDER` | `REFUSED` / `PRODUCT_REMOVED` | `TASK_STATE_REJECTED` | no | unchanged |
| `PLACE_ORDER` | `REFUSED` / `INSUFFICIENT_STOCK` | `TASK_STATE_REJECTED` | no | unchanged |
| `CANCEL_ORDER` | `CANCELED` | `TASK_STATE_COMPLETED` | yes, `CANCELED` | + quantity, once (Q-R1: even if the product is removed) |
| `CANCEL_ORDER` | `ALREADY_CANCELED` | `TASK_STATE_COMPLETED` | yes, `CANCELED` | unchanged |
| `GET_ORDER` | `FOUND` | `TASK_STATE_COMPLETED` | yes, current status | unchanged |
| `GET_ORDER` | `NO_ORDER` | `TASK_STATE_COMPLETED` | no | unchanged |

**Rows not listed:**
- Order responses also carry `orderWindowEndsAt` (`agreedAt` + 24 h) whenever the negotiation is
  `AGREED`.
- `TASK_STATE_SUBMITTED`, `WORKING`, `INPUT_REQUIRED`, `AUTH_REQUIRED` and `FAILED` are never used
  for order tasks. Processing is synchronous, and an unexpected error rolls back and returns `-32603`
  (§5).

## 5. Errors (JSON-RPC)

| Condition | Response | Stored for replay |
|---|---|---|
| Token missing, invalid, expired, or wrong `iss` / `aud` | HTTP 401 (Feature 002, unchanged) | — |
| Caller not ACTIVE | HTTP 403; HTTP 503 if the Registry is unavailable (fail closed) | — |
| `A2A-Version` wrong | `-32009` | No |
| Negotiation extension (`required: true`) missing from `A2A-Extensions` | `-32008` `ExtensionSupportRequiredError` (unchanged) | No |
| Order request whose order-extension activation is incomplete or inconsistent: order URI missing from the header, `Message.extensions` not exactly `[order URI]` | `-32602`, `ErrorInfo.reason = ORDER_EXTENSION_NOT_ACTIVATED`, `domain = "aen.order"` (OD-10) | No |
| Schema violation, commercial fields | `-32602`, `ErrorInfo.reason = ORDER_CONTRACT_INVALID`, `domain = "aen.order"` | No |
| Negotiation unknown or another buyer's | `-32001` `TaskNotFoundError`, reason `NEGOTIATION_NOT_FOUND` | No |
| Order unknown, another buyer's, or not of this negotiation (`CANCEL_ORDER`) | `-32001`, reason `ORDER_NOT_FOUND` | No |
| Correlation mismatch | `-32602`, reason `ORDER_CORRELATION_MISMATCH` | No |
| `messageId` reused with different content | `-32602`, reason `MESSAGE_ID_REUSED` | No |
| Unexpected processing error | `-32603`; transaction rolled back, nothing recorded except a log line | No |

Error `data` uses `google.rpc.ErrorInfo` with `@type`, `reason` and `domain` (§9.5), as in Feature
002.

## 6. `GetTask` and `CancelTask` on order tasks

- **`GetTask { id }`:** returns the stored order task exactly as first returned. It is a terminal
  snapshot. A task of another caller, or an unknown one, gives `-32001`. To get the current order
  status, use `GET_ORDER`.
- **`CancelTask { id }`:** always `-32002` `TaskNotCancelableError`, because every order task is
  terminal on creation (§3.1.5). It never cancels an order (OD-7). Cancelling a placed order is
  `CANCEL_ORDER`.

## 7. Personal Agent endpoint

Unchanged. The Personal Agent remains client-only and refuses every method with `-32004`.
