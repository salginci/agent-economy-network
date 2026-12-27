# Payment lifecycle

Direction approved (D-072 to D-076); message and state names are proposals. Testnet only.

```mermaid
sequenceDiagram
    autonumber
    actor BO as Buyer owner
    participant B as Buyer Agent
    participant R as AEN Registry
    participant S as Seller Agent
    participant F as Facilitator (x402)
    participant C as Base Sepolia (USDC)
    BO->>B: policy (limits, permitted seller and address), wallet funded with test USDC
    B->>R: discover sellers
    B->>S: negotiate (existing)
    B->>S: PLACE_ORDER (existing)
    S-->>B: order PLACED
    B->>S: GET_PAYMENT_TERMS(orderId)
    S-->>B: PaymentRequired (network, asset, amount, payTo)
    B->>B: check terms against own order and owner policy
    alt not allowed
        B-->>BO: refused, with amount and limit (nothing signed)
    else allowed
        B->>B: record and reserve, then sign once (order nonce, expires with the order)
        B->>S: SUBMIT_PAYMENT(orderId, PaymentPayload)
        S->>S: check buyer, every field and signature
        S->>S: then, in one transaction, take the order gate and record
        S-->>B: PENDING (answered at once)
        S->>F: verify, then settle (in the background)
        F->>C: transferWithAuthorization (facilitator pays gas)
        S->>C: read receipt and logs with its own RPC
        B->>S: GET_PAYMENT (bounded polling)
        S-->>B: SETTLED + transaction
        B->>C: verify independently
        B-->>BO: paid on testnet (not delivered)
    end
```

## Where it sits

Agreement → order `PLACED` (stock held) → payment → `SETTLED` → order **derived** as paid. The order record and
contract do not change. Fulfillment stays simulated and separate.

## One authorization per order

The buyer signs once. Every retry sends the stored payload, after asking the chain whether its nonce has been
used. If the outcome is uncertain, nothing new is signed. The authorization expires with the order, so an
unused one ends that purchase; buying again means a new order.

## Cancellation and submission race

The seller decides both through the order's gate, in one atomic store transaction: whichever commits first
wins.

```mermaid
sequenceDiagram
    participant B as Buyer Agent
    participant S as Seller Agent
    participant C as Base Sepolia
    alt cancellation commits first
        B->>S: CANCEL_ORDER
        S-->>B: CANCELED
        B->>S: SUBMIT_PAYMENT (late or concurrent)
        S-->>B: refused, never broadcast
        Note over S: the seller may now hold a valid authorization
        Note over B: not revoked, amount stays counted until validBefore passes unused
    else submission commits first
        B->>S: SUBMIT_PAYMENT
        S->>C: submit through the facilitator
        B->>S: CANCEL_ORDER
        S-->>B: error -32004, order stays PLACED
        S->>C: verify, or wait past validBefore
    end
```

| Case | Result |
|---|---|
| Buyer signed but the seller never received it, then cancels | Order canceled. The authorization is not revoked, but the seller does not have it; the buyer's record expires at `validBefore` |
| Submission arrives after the cancellation | Refused and never submitted by an honest seller, which nevertheless now holds it (threat P15) |
| Submission arrives within 30 seconds of expiry, or after | Refused, not broadcast |
| Seller reports canceled but broadcasts anyway | The buyer's own chain check finds it and records `SETTLED`, shown with the canceled order. Not preventable (threat P15) |

## Cancelling an order does not revoke an authorization

A signed authorization is valid on chain until its nonce is used or canceled, or `validBefore` passes.
Cancelling the order changes neither. A seller that received it (for example, a submission that lost the race
with a cancellation) can still execute it, even while showing the order as canceled.

| Guarantee | Holds when the buyer is offline |
|---|---|
| Only the agreed amount, to the allowlisted address, once | Yes |
| No transfer at or after `validBefore` | Yes |
| No transfer after the order is canceled | **No** (an honest seller does not; nothing enforces it) |

The buyer therefore keeps the amount counted until chain proof, and on cancel tells the owner until when the
authorization stays usable. Revocation on chain is possible but not sent by AEN
([research](research.md#revoking-a-signed-authorization)).

## When the seller may release stock

An unpaid order expires 15 minutes after placement. Stock is released only if one of these holds:

1. No submission was ever accepted, and both the seller's clock and the chain's latest confirmed block are past
   `validBefore`.
2. A submission was accepted, a **confirmed** block is past `validBefore`, and the nonce is unused (or was
   canceled on chain) as of that block. The nonce is read **at that block**, not at the latest one.

A transaction still pending then can no longer transfer anything, because the token rejects it after
`validBefore`; that is what "resolved" means here. If the nonce was used by a transfer, the payment is
`SETTLED` and the order is paid. If the chain cannot be read, nothing is released.

## Why a direct transfer, not escrow

The goods are simulated, so escrow would protect nothing the demo can observe, and it needs a contract, a
release rule and a disputes party. A direct transfer after ordering leaves the buyer trusting the seller to
deliver; the demo states this.

## Failure handling

| Situation | What happens |
|---|---|
| Answer lost, or buyer restarts | Buyer asks the chain, then `GET_PAYMENT`, or sends the **same** stored payload in a new message |
| Facilitator times out or cannot confirm | `UNKNOWN`. Seller reads `authorizationState` and finds the transaction by its `AuthorizationUsed` event. Stock and limit stay held |
| Pending | Stays `SUBMITTED`; the seller reads the chain until settled, reverted or past `validBefore` |
| Refused by the facilitator before broadcast, or a reverted receipt seen on chain | `FAILED`. The same authorization may be sent again while valid. A failure the facilitator only claims is `UNKNOWN` |
| Nonce canceled on chain | `EXPIRED` (reason `CANCELED_ON_CHAIN`) once past `validBefore` |
| Nonce used but the transfer not yet found | `UNKNOWN`; keep searching, hold stock and limit |
| Seller restarts before accepting a submission | The order is gone from memory: the submission is refused (`ORDER_NOT_PAYABLE`), never submitted |
| Dropped, or seller never submits | Nonce unused past `validBefore` → `EXPIRED`; limit and stock released |
| Buyer gave up, transfer lands | Reconciliation records `SETTLED` |
| Seller restarts after settlement | The durable record answers `GET_PAYMENT` |

"Confirmed" is 25 L2 blocks deep (FR-025): not L1 finality.

A record in `SUBMITTED`, `UNKNOWN` or `FAILED` is reconciled when the agent starts and when it is asked about.
