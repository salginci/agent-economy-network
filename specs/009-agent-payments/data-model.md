# Data model: payments (proposal)

Names and fields are proposals within approved D-072 to D-076. Money in records is integer: USD cents as
today, and token atomic units (USDC has 6 decimals), so `atomic = cents × 10,000`.

## Payment policy (buyer owner's file, read-only to the agent)

| Field | Meaning |
|---|---|
| `network`, `asset` | Must equal the built-in testnet values; present so that the owner sees them |
| `maxPerPaymentCents` | Ceiling for one payment; at most 500 |
| `maxPer24hCents` | Ceiling for counted payments in any 24 hours; at most 1000 |
| `payees[]` | `{ agentId, address, label }`: who may be paid, and where |

A seller owner's configuration has its own receiving address and the facilitator to use.

## Binding between Agent ID and payment address

| Step | Who | What |
|---|---|---|
| 1 | Seller owner | Configures the receiving address for their agent |
| 2 | Seller owner → buyer owner | Gives the Agent ID and address outside AEN messages |
| 3 | Buyer owner | Adds `{ agentId, address }` to `payees` in the policy file. This entry **is** the authorization |
| 4 | Buyer Agent | Pays only if the discovered seller's ID and the terms' `payTo` both match that one entry |

The binding is owner-asserted, not proven on chain or recorded in the Registry. A new address needs both owners
to edit their files; a payment already recorded keeps the address it was signed for.

## Payment record (each side keeps its own, durable)

| Field | Meaning |
|---|---|
| `paymentId` | UUID |
| `orderId` | Unique: one record per order |
| `contextId`, `negotiationTaskId`, `productId`, `orderPlacedAt`, `fromBlock` | Lets either side resume and search after a restart |
| `negotiationId`, `buyerAgentId`, `sellerAgentId` | Join to the existing order and negotiation |
| `network`, `asset`, `payTo`, `payer` | On-chain terms |
| `amountCents`, `amountAtomic` | From the order total |
| `nonce` | SHA-256 of `aen.payment.v1`, chain ID, token, **payer address**, buyer Agent ID, seller Agent ID and `orderId`, newline-separated, addresses in lower case |
| `orderExpiresAt` | `placedAt + 15 minutes` |
| `validAfter`, `validBefore` | Authorization lifetime; `validBefore` equals `orderExpiresAt` |
| `authorization` | The signed payload. Sensitive: owner-only file, never logged, removed once final |
| `facilitatorReason` | Seller only: the facilitator's short reason code for a refusal or an uncertain outcome. Never its free text, a signature or a payload. Not evidence; not sent to the buyer |
| `verificationPendingSince` | Set while chain checks fail or are incomplete; shown as `VERIFICATION_PENDING`. Held; not a state and not "unpaid" |
| `state`, `reason` | Below |
| `evidence` | `transaction`, `blockNumber`, `blockHash`, `confirmations`, `verifiedAt`, `truthLabel` |
| `createdAt`, `updatedAt` | — |

## States

| State | Meaning | Counts against limit |
|---|---|---|
| `REQUIRED` | The seller has issued terms | No |
| `REFUSED` | The buyer's policy said no; nothing signed. May be asked again within the window after the owner changes the policy | No |
| `AUTHORIZED` | Recorded, then signed | Yes |
| `SUBMITTED` | Handed to the seller (buyer) or to the facilitator (seller) | Yes |
| `UNKNOWN` | A transfer may or may not exist | Yes |
| `FAILED` | Proven not to have moved anything: refused before broadcast (`FACILITATOR_REFUSED`), not given to the facilitator (`TOKEN_UNVERIFIED`, `WINDOW_CLOSED`) or reverted (`REVERTED`). The same authorization may be sent again while valid. The buyer is told `FACILITATOR_REFUSED` for all but a revert: the message contract is unchanged | Yes |
| `SETTLED` | Verified on chain. Final | Yes, for 24 hours from verification |
| `EXPIRED` | A confirmed block is at or past `validBefore` and the nonce is unused. Final for the order | No |

One record and one authorization per order. There is no transition from any state to a new authorization.

**One unresolved purchase per seller and product (buyer).** While a record with the same `sellerAgentId` and
`productId` is `AUTHORIZED`, `SUBMITTED`, `UNKNOWN` or `FAILED`, the buyer places no other order for that pair,
and the reservation transaction refuses a second signature (`REFUSED`, reason `PAYMENT_UNRESOLVED`). `SETTLED`
and `EXPIRED` lift it; both need chain proof. It applies within one payment database.

### Allowed transitions

"Chain proof" means read by this party at 25 blocks' depth. Anything not listed is rejected.

| From | To | When | Side |
|---|---|---|---|
| (none) | `REQUIRED` | Terms issued or received | Both |
| `REQUIRED` | `REFUSED` | Policy refusal | Buyer |
| `REFUSED` | `REQUIRED` | Asked again within the window | Buyer |
| `REQUIRED` | `AUTHORIZED` | Reservation made. The signature is then stored before anything is sent | Buyer |
| `AUTHORIZED` | `SUBMITTED` | Stored payload about to be sent | Buyer |
| `REQUIRED` | `SUBMITTED` | Valid submission accepted with the gate | Seller |
| `SUBMITTED` | `UNKNOWN` | Timeout, lost or unreadable answer, unproven failure claim | Both |
| `SUBMITTED`, `UNKNOWN` | `FAILED` | Refused before broadcast, or reverted receipt seen on chain, nonce unused | Both (buyer: on the seller's report, nonce checked) |
| `FAILED` | `SUBMITTED` | The same payload sent again while valid | Both |
| `SUBMITTED`, `UNKNOWN`, `FAILED` | `SETTLED` | Chain proof of nonce and transfer | Both |
| `AUTHORIZED`, `SUBMITTED`, `UNKNOWN`, `FAILED` | `EXPIRED` | Chain proof: block at or past `validBefore`, nonce unused or canceled | Both |

`REQUIRED` records with no submission need no transition: they die with the order.

The seller also keeps, per order, one atomic **gate**: `OPEN` → `PAYMENT_HELD` (a submission was accepted) or
`CANCELED` (by the buyer or by expiry). `PAYMENT_HELD` → `CANCELED` only by the release rule. The gate is stored
with the payment data, keyed by `orderId`, and exists from order placement, before any terms are asked.

An order is **paid** when its record is `SETTLED`. This is derived; the order record and `order-v1` carry no
payment field.

## Audit event

`at`, `type` (`PAYMENT_TERMS_ISSUED`, `PAYMENT_REFUSED`, `PAYMENT_AUTHORIZED`, `PAYMENT_SUBMITTED`,
`PAYMENT_UNKNOWN`, `PAYMENT_SETTLED`, `PAYMENT_FAILED`, `PAYMENT_EXPIRED`, `ORDER_CANCEL_REFUSED`,
`ORDER_RELEASED_UNPAID`), `paymentId`, `orderId`,
`negotiationId`, state, reason, transaction if any, truth label. Append-only.

**Never in events or logs:** private keys, seed phrases, API or wallet secrets, signatures, the authorization
payload, RPC or facilitator URLs that carry a key.

## Messages (summary; the [contract](contracts/payment-extension.md) governs)

A new A2A extension `aen.payment` v1, signed like every AEN request, advertised as **optional** in the card.

| Request (buyer → seller) | Carries | Answer |
|---|---|---|
| `GET_PAYMENT_TERMS` | `orderId` | x402 v2 `PaymentRequired`, one entry in `accepts`, or a refusal |
| `SUBMIT_PAYMENT` | `orderId`, x402 v2 `PaymentPayload` | State, and evidence if settled |
| `GET_PAYMENT` | `orderId` | State and evidence |

The seller answers only the buyer of that order; for anyone else the order does not exist.
