# Feature Specification: Agent-to-Agent Payments (Base testnet)

**Feature ID**: 009 · **Feature Branch**: `feature/009-agent-payments` · **Created**: 2026-12-27

**Status**: Direction approved by the owner on 2026-12-27 (D-072 to D-076, with clarifications); this revision
is reviewed. Analyze run 2026-12-27 ([findings](checklists/analysis.md)); corrections applied.
**Implemented against a SIMULATED chain** (T001 to T020, T022 and T023, [evidence](checklists/acceptance.md))
and merged into `main` (`25e8149`). No testnet payment has been made: T021 is not started and needs its own
approval.

**Input**: Owner brief "Feature 009: Agent-to-Agent Payments, specification phase" and the owner's review
(2026-12-27).

Companion documents: [research](research.md) · [data model](data-model.md) ·
[payment lifecycle](payment-lifecycle.md) · [threat analysis](threat-analysis.md) · [plan](plan.md) ·
[tasks](tasks.md) · [contract](contracts/payment-extension.md)

## Clarifications

### Session 2026-12-27

- Q: May x402 payment data settle a purchase? → A: Yes; the constitution is clarified (1.2.0).
- Q: Which wallet first? → A: A local test key; CDP integration is deferred.
- Q: Demo prices? → A: Separate products priced between 1 and 5 USDC.
- Q: Must the seller's address be listed by the buyer's owner? → A: Yes. An address in a seller's message is never trusted by itself.
- Q: May a seller expire an unpaid order? → A: Yes, after 15 minutes, only when nothing can still settle.
- Q: Change the order contract? → A: No. Its schema and `Not paid` notice stay as they are in this phase.

## Decision status

| Class | Content |
|---|---|
| **Approved** | [D-072 to D-076](../../docs/decisions/ARCHITECTURE_DECISIONS.md); testnet only and provider independence (brief); Base and USDC (D-006); owner-set limits enforced in code (constitution III, VII); limits of 5 USDC per payment and 10 USDC per rolling 24 hours, wallet balance at most 20 USDC (owner, planning brief); 25 Base Sepolia L2 block confirmations; no resubmission while an outcome is unknown; checks before ordering (owner, 2026-12-27) |
| **Recommended, not approved** | Time margins of FR-010, nonce encoding, library and message names |
| **Deferred** | CDP integration; everything under "Out of scope and future" |

## User Scenarios & Testing *(mandatory)*

Actors: the **buyer owner** and **seller owner** (humans); their **Buyer** and **Seller Agents**; a
**facilitator** that broadcasts a signed transfer; the **chain**.

### User Story 1 - Pay for an agreed order (Priority: P1)

The buyer's agent pays the seller for an order it placed, and both sides see it as paid only after each has
checked the chain.

**Independent Test**: agree, order and pay; compare both payment records with the transaction on the chain.

**Acceptance Scenarios**:

1. **Given** a placed order within the owner's limits and a permitted seller, **When** the buyer pays,
   **Then** exactly the order total moves to the seller's permitted address, and both records are `SETTLED`
   with the same transaction.
2. **Given** a settled payment, **Then** the order view shows "paid on testnet", and never "delivered".

### User Story 2 - Limits hold (Priority: P1)

**Independent Test**: each refusal below produces no signature and no transfer.

1. **Given** a total above the per-payment limit, **Then** the buyer signs nothing and tells the owner the
   amount and the limit.
2. **Given** earlier payments that leave less than the total in the 24-hour limit, **Then** the same.
3. **Given** a seller or payment address the owner has not permitted, **Then** the same.
4. **Given** terms naming another network, token or amount than expected, **Then** the same.

### User Story 3 - No duplicate and no lost payment (Priority: P1)

1. **Given** the answer to a payment is lost, **When** the buyer asks again or restarts, **Then** at most one
   transfer exists for the order and both sides reach the same final state.
2. **Given** the facilitator fails or does not say whether it broadcast, **Then** the payment is `UNKNOWN`, the
   chain is checked, and no second authorization is ever signed for that order.
3. **Given** a buyer claims payment with a transaction that does not match the order, **Then** the seller does
   not mark it paid.

### Edge Cases

Insufficient balance; authorization expires before submission; transaction reverts; transaction stays
pending; two concurrent purchases that together exceed the daily limit; the same signed payment sent twice;
cancellation requested while a payment is outstanding; buying the same product again while a payment is
unresolved; the token replaced between two payments; seller restart after settlement; wrong chain
configured; unreadable or missing policy (refuse); settlement after the buyer gave up waiting.

## Requirements *(mandatory)*

### Functional Requirements

**Wallet and identity**

- **FR-001**: Each paying or paid agent MUST use one wallet controlled by its owner, one address per network.
  The address is a mapping of the Agent ID, never the identity.
- **FR-002**: The buyer MUST pay only a seller Agent ID **and** address that its owner allowlisted together.
  The owner obtains the address from the seller's owner outside AEN messages. An address in a message, Agent
  Card or Registry answer is never trusted by itself; terms naming any other address are refused.

**Authorization**

- **FR-003**: A payment MUST be signed only if the owner's policy allows it: network, token, seller, address,
  per-payment maximum and rolling 24-hour total. Missing or unreadable policy refuses.
- **FR-004**: Only the owner funds the wallet and edits the policy and allowlist. No message, model output,
  capability or agent code path may do either.
- **FR-005**: The amount MUST equal the total in the buyer's own record of the order.
- **FR-006**: A refusal MUST sign nothing, record the reason and tell the owner. There is no in-band approval.

- **FR-024**: No policy may allow more than 5 USDC per payment or 10 USDC per rolling 24 hours, and the buyer
  MUST sign nothing while its wallet holds more than 20 USDC or the balance cannot be read.

**Lifecycle and retries**

- **FR-026**: Before placing an order it intends to pay, the buyer MUST check that the seller is allowlisted and
  that the price it would order at, and its own spending room and wallet cap, allow it; otherwise it places no
  order. Every mandatory check is repeated against the final terms before signing.
- **FR-027**: Cancelling an order MUST NOT be described as revoking a signed authorization. When a buyer
  cancels after signing, it MUST keep the amount counted and say until when the authorization is usable.
- **FR-007**: Payment is a resource of its own, linked to an order by `orderId`, and follows order placement.
  Negotiation and ordering alone move no money.
- **FR-008**: There MUST be at most one authorization per order, ever. Its nonce is derived from the payer
  wallet and the order, so the chain allows one transfer for that pair; each side's durable record, unique per
  order, stops a second wallet or a second submission.
- **FR-009**: The buyer MUST store the record, and count the amount against the limit, **before** signing. The
  amount stays counted until the transfer settles or is proven impossible.
- **FR-010**: The authorization MUST expire when the order does: `validBefore = placedAt + 15 minutes`. The
  buyer MUST NOT sign if that time is more than 16 minutes or less than 60 seconds away by its own clock. The
  seller MUST NOT submit within 30 seconds of it. (Margins are recommendations.)
- **FR-011**: A retry MUST send the original authorization and nonce, after asking the chain about that nonce.
  A second authorization is never created, automatically or otherwise; if the first expires unused, the order
  expires with it and a new purchase starts with a new order. After a crash between reserving and storing the
  signature, the buyer does not sign again. A seller submits a held authorization again only when it knows no
  transfer resulted (refused before broadcast, or a reverted transaction seen on chain); while the outcome is
  unknown it only reads the chain, until a conclusive result or expiry; after expiry a new order is needed.

- **FR-028**: While a previous authorization for the same seller Agent ID and product is still usable, or its
  outcome is unresolved, the buyer MUST NOT place another order for that pair, and MUST NOT sign for one. Other
  products and other sellers stay available. Only chain evidence at the depth of FR-025 lifts it: the payment is
  settled, or the authorization can no longer transfer (a confirmed block at or past `validBefore` with the
  nonce unused, or the nonce canceled or spent elsewhere). A failed or incomplete read lifts nothing. The rule
  MUST survive restarts. It applies within the buyer's own payment records.
- **FR-029**: Immediately before signing, before the buyer sends an authorization, and before the seller gives one
  to the facilitator, the agent MUST read the chain ID, the token proxy, its implementation address and the
  deployed code hashes and compare them with the reviewed values ([USDC verification](usdc-verification.md)). If
  any read fails or any value differs, it MUST NOT sign or send, and MUST NOT create another authorization to
  recover. This shows what was deployed when it was read; the token can still be upgraded afterwards.

**Verification**

- **FR-012**: The seller MUST mark a payment `SETTLED` only after reading the chain itself and finding one
  successful transaction with the expected token, payer, payee, amount and nonce, at the confirmation level of
  D-076. A facilitator's or buyer's claim is never proof.
- **FR-025**: "Confirmed" means the transaction's block has at least **25 Base Sepolia L2 blocks** on top of it
  (about 5 seconds). This is L2 confirmation depth, **not** Ethereum L1 finality: the block is normally not yet
  in an L1 batch and could in principle be reorganized. L1 finality is not required for this demo and MUST NOT
  be claimed. Both settlement and "proven unusable" are judged at that depth.
- **FR-013**: The buyer MUST verify the same independently before recording `SETTLED`.
- **FR-014**: An order is shown as paid only when derived from such a `SETTLED` record.

**Orders**

- **FR-015**: The order contract of Feature 003 (`order-v1`) MUST NOT change: same schema, results, refusal
  reasons and `Not paid` notice. Payment-aware output MUST show payment status from the payment record, and
  MUST NOT present the order notice as the payment's status.
- **FR-016**: Once a seller has accepted a payment submission, it MUST refuse cancellation of that order with
  the existing error `-32004` until the authorization is proven unusable. After a cancellation it MUST never
  submit a payment for that order. The two are decided atomically.
- **FR-017**: A seller taking payment MUST expire an unpaid order 15 minutes after placement, releasing stock,
  only when nothing can still settle
  ([release rule](payment-lifecycle.md#when-the-seller-may-release-stock)).

**Safety**

- **FR-018**: Only Base Sepolia (`eip155:84532`) and its designated USDC token MUST be accepted, checked before
  signing, submitting and verifying, including when the RPC reports another chain.
- **FR-019**: Private keys, seed phrases, provider secrets and signed authorizations MUST NOT appear in logs,
  events, prompts or source control. Files holding them are owner-only.
- **FR-020**: Every payment record and output MUST name the network as testnet, and MUST NOT say delivered.
  Test USDC has no intended real economic value. Fake runs say `SIMULATED`.

**Audit, demo and compatibility**

- **FR-021**: Each transition in [data-model.md](data-model.md) MUST append one audit event with its time and
  payment, order and negotiation identifiers.
- **FR-022**: The payment demo MUST use its own products, every price (list, floor, target, maximum) between
  1.00 and 5.00 USDC. Prices are never scaled.
- **FR-023**: Agents without payment configured MUST behave as today. The payment extension is advertised as
  optional, never required.

### Existing buyers

| Buyer | Seller without payment | Seller taking payment |
|---|---|---|
| Existing (no payment support) | Unchanged | Discovers, negotiates and orders as today; every order response parses. It never pays, so the order expires after 15 minutes and `GET_ORDER` shows `CANCELED`, which the contract already allows |
| With payment support | Orders as today; does not pay a seller that does not advertise payment | Orders, then pays. Order responses still carry `Not paid`; the paid state comes from the payment record |

### Key Entities

Payment policy, payment terms, payment record, settlement evidence, payment event. Fields and states are in
[data-model.md](data-model.md).

## Success Criteria *(mandatory)*

### Acceptance criteria for the first testnet demonstration

- [ ] **AC-01** A funded Buyer Agent discovers the Seller through the Registry, negotiates a 1 to 5 USDC
      product, orders and pays with test USDC; the run shows the transaction hash and an explorer link.
- [ ] **AC-02** Buyer and seller records are each `SETTLED` from their own chain read, for the agreed total.
- [ ] **AC-03** A total over either limit, an unlisted seller, and a listed seller naming another address are
      refused with nothing signed.
- [ ] **AC-04** With the response dropped and the buyer restarted, the same authorization is reused and the
      order has exactly one transfer.
- [ ] **AC-05** A mainnet network, token or RPC stops the agent before any signature.
- [ ] **AC-06** A secret scan and a log scan of the run find no key, secret or signature.
- [ ] **AC-07** Every transition is in both audit trails and joins to the order and negotiation.
- [ ] **AC-08** Offline tests show: cancel before submission means no broadcast; cancel after submission is
      refused; an unpaid order releases stock once; an unknown or pending payment holds it.
- [ ] **AC-09** The existing buyer and seller examples and their tests pass unchanged, and `order-v1` is
      byte-identical.
- [ ] **AC-10** All automated tests run offline with fakes; the testnet run is manual, opt-in and separately
      approved.

## Out of scope and future

Out: mainnet, fiat, production custody, escrow, refunds and disputes, multiple chains or assets, partial or
split payments, cloud deployment, changes to `services/agents`.

Future: AP2 mandates for verifiable authorization; wallet-ownership proof bound to the Agent ID in the
Registry; on-chain spend limits; a separate signer process; refunds as a new payment in the reverse direction.

**Cancellation, refunds and disputes in this feature:** an unpaid order can be canceled as today. An order with
a settled or possibly settling payment cannot. There is no refund or dispute record: an owner who must return
money does so outside AEN, and the demo says so.

## Accepted inconsistencies and limits

| Item | Effect |
|---|---|
| Order responses keep `Not paid. …` even after a settled payment | The text is wrong for that order. Owner decision for this phase; payment-aware output says where the status comes from (FR-015). Older buyers will not learn that an order was paid |
| Constitution and charter speak of Base mainnet activity; D-006 of real USDC transfers | The first demo is testnet only and is **not** mainnet support. USDC on Base stays the long-term direction |
| Limits are enforced by the Agent process | Not a strong boundary against a compromised process. Keep the balance small |
| Orders and stock are in memory, payments are durable | After a seller restart the payment record remains but the order does not |

## Open questions

None that block planning. Phase 0 is done ([research](research.md)). Whether the hosted facilitator accepts an order-derived nonce and a 15-minute lifetime is confirmed only in its
published code; the testnet run checks it, and a failure returns the design to you.

## Assumptions

- One USD of an agreed price is paid as one test USDC (a demo convention; test tokens have no value).
- The buyer needs test USDC only; the facilitator pays gas. The owner funds the wallet by hand from a faucet.
- Payment builds on the SDK and the Personal Assistant example (Feature 008), not on `services/agents`.
- Sign-in and DNS stay simulated on the local network. Goods and delivery stay simulated.
- SEC-2 and T21 remain open; this feature does not make the demo safe to expose.
