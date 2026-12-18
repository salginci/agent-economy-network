# Contract — A2A Interaction Mapping (Feature 002)

**Normative basis:** A2A v1.0.1. `specification/a2a.proto` at commit
`3303592588e388e62e0f69f701af531d2f4e3991` (SHA-256 verified against D-024) and
`docs/specification.md` from the same commit. Section numbers below refer to that document. No A2A
methods, fields or task states are added (FR-006). The binding and task-state mapping are approved as
D-034; the extension identifier as D-035.

## 1. Binding and endpoint

| Item | Value | Source |
|---|---|---|
| Binding | JSON-RPC 2.0 over HTTP(S), `Content-Type: application/json` | §9.1 |
| Market Agent interface | `{"url": "<origin>/a2a/jsonrpc", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"}` | D-015, D-024 |
| Personal Agent interface | Same shape, at its own origin. Refuses every method (§6) | C-005 |
| Methods used | `SendMessage`, `GetTask`, `CancelTask` | §5.3, §9.4 |
| Capabilities | `streaming: false`, `pushNotifications: false` | §3.3.4 |

## 2. Required request headers (client → Market Agent)

| Header | Value | Source |
|---|---|---|
| `Authorization` | `Bearer <agent token>` (contracts/token-issuer.openapi.yaml) | §7.3, card `securitySchemes` |
| `A2A-Version` | `1.0` | §3.6.1 (MUST on every request) |
| `A2A-Extensions` | `urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72` | §3.2.6, §4.6.1 |
| `Content-Type` | `application/json` | §9.1 |

## 3. Message flow

Every negotiation message is a `SendMessageRequest` whose `message` has:
- **`role`:** `ROLE_USER` (the client side, in A2A terms).
- **`messageId`:** a new UUID per logical message, reused unchanged on a retry (§3.3.1, FR-021).
- **`taskId` and `contextId`:** omitted on the quote request. Afterwards they are set to the values
  the Market Agent returned (§3.4.2, §3.4.3).
- **`extensions`:** `["urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72"]`.
- **`parts`:** exactly one Part with `data` holding a payload valid against
  `negotiation-v1.schema.json`, and `mediaType: "application/json"`.

The Market Agent always answers with `SendMessageResponse.task` (§3.1.1). Its `status.message`
(`ROLE_AGENT`) carries exactly one data Part with the seller's `OFFER` or `OUTCOME` payload.

### 3.1 Quote request

```json
{
  "jsonrpc": "2.0", "id": "<rpc id>", "method": "SendMessage",
  "params": {
    "message": {
      "role": "ROLE_USER",
      "messageId": "<uuid>",
      "extensions": ["urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72"],
      "parts": [{ "mediaType": "application/json",
                  "data": { "contract": "aen.negotiation", "version": "1.0", "type": "QUOTE_REQUEST",
                            "negotiationId": "<uuid>", "truthLabel": "LIVE",
                            "productId": "<owner product id>", "quantity": 2 } }]
    },
    "configuration": { "acceptedOutputModes": ["application/json"] }
  }
}
```

The response is a task in `TASK_STATE_INPUT_REQUIRED` whose `status.message` carries the round-0
`OFFER`. If the product is unknown or removed, the task is in `TASK_STATE_REJECTED` with an `OUTCOME`
of `REJECTED` / `PRODUCT_NOT_AVAILABLE`.

### 3.2 Counteroffer, acceptance and decline

The same envelope, with `message.taskId` and `message.contextId` set and the payload type
`COUNTER_OFFER`, `ACCEPT` or `DECLINE`. The response is the task in its new state (§4).

### 3.3 Cancellation

`CancelTask` with `{ "id": "<taskId>" }` (§3.1.5). The task goes to `TASK_STATE_CANCELED` with an
`OUTCOME` of `CANCELED` / `BUYER_CANCELED` in `status.message`. A repeat is idempotent (§3.3.1).
The Personal Agent sends it only when the buyer's owner runs `negotiate cancel <negotiationId>`
(contracts/cli.md), after the ACTIVE check and with an agent token like every other message. The
Market Agent persists expiry detected on that access before deciding: an expired, agreed or otherwise
terminal task gets `TaskNotCancelableError` (`-32002`).

### 3.4 Reconciliation

When a response is lost, the Personal Agent resends the same message with the same `messageId`; the
Market Agent replays the stored response (FR-021). It may also call `GetTask` with `{ "id": "<taskId>" }`
(read-only).

## 4. Task-state mapping (D-034)

**Two layers:** the A2A task state represents the protocol task lifecycle; the negotiation `outcome`
in the payload represents the AEN commercial result. They are different things and are both
reported.
- **Commercial rejection:** the negotiation completed and its commercial result is `REJECTED` (for
  example, the buyer declines an offer). The task state is `TASK_STATE_COMPLETED`.
- **Seller refuses to perform the task:** for example, the product is not in the catalog, or was
  removed before a new seller response can be produced. The task state is `TASK_STATE_REJECTED`, with
  outcome `REJECTED`.

Tests assert both layers for every row below.

| Negotiation result | `TaskState` | `status.message` payload |
|---|---|---|
| Seller offer outstanding, including the final offer after round 3 | `TASK_STATE_INPUT_REQUIRED` | `OFFER` (`isFinal` set on the final one) |
| `AGREED` | `TASK_STATE_COMPLETED` | `OUTCOME` with `agreedTerms` |
| `NO_AGREEMENT` (buyer `DECLINE` / `ROUNDS_EXHAUSTED` after the final offer) | `TASK_STATE_COMPLETED` | `OUTCOME` |
| `EXPIRED` (acceptance of an expired offer, or the expiry sweep) | `TASK_STATE_COMPLETED` | `OUTCOME` / `OFFER_EXPIRED` |
| Commercial `REJECTED`: buyer `DECLINE` / `BUYER_DECLINED` | `TASK_STATE_COMPLETED` | `OUTCOME` `REJECTED` / `BUYER_DECLINED` |
| Seller refuses to perform the task: product not in catalog (`PRODUCT_NOT_AVAILABLE`), or removed before a new seller response (`PRODUCT_REMOVED`) | `TASK_STATE_REJECTED` | `OUTCOME` `REJECTED` with that reason |
| `CANCELED` | `TASK_STATE_CANCELED` | `OUTCOME` / `BUYER_CANCELED` |
| Seller processing error | `TASK_STATE_FAILED` | `OUTCOME` / `SELLER_ERROR` |

`TASK_STATE_SUBMITTED`, `TASK_STATE_WORKING` and `TASK_STATE_AUTH_REQUIRED` are never used:
processing is synchronous, and authentication completes before a task exists. The AEN outcome is
always explicit in the payload (FR-008).

## 5. Errors

| Condition | Response | Source |
|---|---|---|
| Missing, malformed or invalid token, wrong `iss` or `aud`, expired | HTTP 401, `WWW-Authenticate: Bearer`, fixed body; no JSON-RPC processing | §3.3.2, §7.4 |
| Valid token, but caller `sub` not ACTIVE in the Registry | HTTP 403, fixed body | §3.3.2 (authorization) |
| `A2A-Version` missing or not `1.0` | `-32009` `VersionNotSupportedError` | §3.6.2, §5.4 |
| Negotiation extension not activated in the `A2A-Extensions` HTTP header | `-32008` `ExtensionSupportRequiredError` | §3.3.4, §4.6, §5.4 |
| Header present, but `Message.extensions` omits the negotiation URI (amended by Feature 003, owner 2026-12-12; previously `-32008`) | `-32602`, `ErrorInfo.reason = NEGOTIATION_CONTRACT_INVALID` | §9.2; proto `Message.extensions` |
| Unknown `taskId`, or a task owned by another caller | `-32001` `TaskNotFoundError` (existence not revealed) | §3.4.2, §3.3.2 |
| Message to a terminal task | `-32004` `UnsupportedOperationError` | §3.1.1 |
| `CancelTask` on a terminal task | `-32002` `TaskNotCancelableError` | §5.4 |
| `contextId` does not match the task | `-32602` `InvalidParamsError` | §3.4.3 (MUST reject) |
| Payload invalid against the schema, unknown version, wrong part count | `-32602`, `ErrorInfo.reason = NEGOTIATION_CONTRACT_INVALID` | §9.5 |
| Refers to a non-current offer | `-32602`, reason `OFFER_SUPERSEDED`; no state change | FR-022 |
| Fourth counteroffer, or a counteroffer after the final offer | `-32602`, reason `ROUND_LIMIT_EXCEEDED`; no state change | I-1 |
| `messageId` reused with different content | `-32602`, reason `MESSAGE_ID_REUSED` | FR-021 |
| Invalid JSON, or not a JSON-RPC request | `-32700` / `-32600` | §9.5 |

Error `data` entries use `google.rpc.ErrorInfo` with `@type`, `reason` and `domain: "aen.negotiation"`
(§9.5).

## 6. Personal Agent endpoint (client-only)

Every JSON-RPC method answers `-32004` `UnsupportedOperationError`, without examining the payload.
The endpoint exists only because Feature 001 requires a declared A2A interface for registration
(C-005).
