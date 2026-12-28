# Contract: `aen.payment` v1 (A2A extension)

Extension URI: `urn:uuid:7187467d-8057-4895-a3e7-681d334c464a`. Advertised in the seller's card with `required: false`. Signed like every AEN request
and activated like the order extension: the URI in `A2A-Extensions` after the negotiation URI, and
`Message.extensions` exactly this URI. One JSON data part; `contextId` and one `referenceTaskIds` entry (the
negotiation task). Strict schema: no unknown fields. `order-v1` is not changed.

## Requests (buyer → seller)

| `type` | Fields besides `contract`, `version`, `negotiationId`, `truthLabel` |
|---|---|
| `GET_PAYMENT_TERMS` | `orderId` |
| `SUBMIT_PAYMENT` | `orderId`, `paymentPayload` (x402 v2) |
| `GET_PAYMENT` | `orderId` |

## Response `PAYMENT_RESPONSE`

`inResponseTo`, `orderId`, `result`, and as applicable `paymentRequired` (x402 v2), `transaction`, `reason`,
`respondedAt`.

| `result` | Meaning |
|---|---|
| `TERMS` | `paymentRequired` given |
| `PENDING` | Accepted; not yet verified (includes unknown outcomes). The normal first answer to `SUBMIT_PAYMENT` |
| `SETTLED` | The seller verified it; `transaction` given. The buyer verifies again itself |
| `FAILED` | Refused before broadcast (`reason: FACILITATOR_REFUSED`) or reverted on chain (`reason: REVERTED`); the same authorization may be submitted again while valid |
| `EXPIRED` | Proven unusable. A new order is needed |
| `NONE` | No payment accepted for this order |
| `REFUSED` | `reason`: `ORDER_NOT_PAYABLE`, `WINDOW_CLOSED`, `TERMS_MISMATCH`, `SIGNATURE_INVALID`, `OTHER_AUTHORIZATION_HELD`. Nothing was accepted |

`truthLabel` is `LIVE` on testnet and `SIMULATED` with the local fake chain.

## x402 values

`accepts` has exactly one entry: `scheme: "exact"`, `network: "eip155:84532"`, `amount` in atomic units,
`asset` the USDC address, `payTo`, `maxTimeoutSeconds: 900`, `extra: {name: "USDC", version: "2"}`.
`resource.url` is `urn:aen:order:<orderId>`. The authorization has `validAfter: "0"`, `validBefore` = order
`placedAt` + 900 s (whole seconds), and the order-derived nonce.

## Rules

- Only the order's buyer is answered; for others the order does not exist. A seller without payment answers
  A2A "unsupported operation".
- **A retry is a new A2A message carrying the same authorization.** Resending the same `messageId` returns the
  SDK's stored earlier answer, so it cannot be used to learn progress.
- A different authorization for an order that already holds one is `REFUSED`.
- `SUBMIT_PAYMENT` is answered without waiting for the facilitator or the chain (the receiver and caller time out
  within seconds). The buyer then polls `GET_PAYMENT`.
- Before taking the gate the seller checks, against its own record: scheme, network, asset, `from`, `to`, value,
  `validAfter`, `validBefore`, the recomputed nonce and the signature. A submission failing any check changes
  nothing.
- The buyer builds the signed data only from built-in constants and its own order, never from the seller's
  `extra`. Seller reports never release the buyer's limit; only its own chain proof does.
- A2A errors use the existing codes; no new error reason is added.
