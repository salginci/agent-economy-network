# Feature Specification: Multi-Capability Personal Assistant (Phase 1)

**Feature Branch**: `008-multi-capability-assistant` (name only; no branch was created)

**Created**: 2026-12-27

**Status**: Approved 2026-12-27; implemented and tested locally; not merged.

**Input**: Owner brief "AEN Phase 1: Generic Multi-Capability Personal Assistant" (2026-12-27); design input
[FEATURE_GENERIC_MULTI_CAPABILITY_AGENT.md](../../docs/features/FEATURE_GENERIC_MULTI_CAPABILITY_AGENT.md);
[D-070](../../docs/decisions/D-070-hybrid-agent-capability-model.md).

## Clarifications

### Session 2026-12-27

- Q: How does the owner start a purchase while the assistant is running as a seller? → A: A separate `buy` command beside `serve`, using the same Agent ID and key.
- Q: What happens when a price is beyond a configured limit? → A: Commit nothing and report the item, price and limit; the owner changes the limits file and runs again.
- Q: Advertise both `negotiate` and `commerce-negotiation`? → A: One entry: `commerce-negotiation` stands for negotiating.

## User Scenarios & Testing *(mandatory)*

Actors: the **owner**; the owner's **Personal Assistant** (one agent); a **laptop shop** agent and a
**second-hand purchaser** agent, each with its own owner. All goods, payment and delivery are simulated.

### User Story 1 - The assistant buys a laptop (Priority: P1)

The assistant finds a seller of laptops, negotiates within the owner's maximum, places an order and manages it.

**Why this priority**: the buying half of one identity doing both.

**Independent Test**: with the shop running, run the purchase and check the order belongs to the assistant as
buyer.

**Acceptance Scenarios**:

1. **Given** a shop offering the wanted laptop at or below the maximum is registered, **When** the assistant
   buys, **Then** it discovers the shop, agrees a price not above the maximum, and places one order.
2. **Given** an order was placed, **Then** the same purchase run reports its status; **Given** the owner asked to
   cancel, **Then** that run cancels it and reports the result. Later status or cancel commands are out of scope.
3. **Given** the shop never goes down to the maximum, **When** negotiation ends, **Then** nothing is ordered and
   the owner is told why.

### User Story 2 - The same assistant sells an old laptop (Priority: P1)

The assistant makes one configured item available. Another agent finds it, negotiates and orders it.

**Why this priority**: without it the feature shows only a buyer.

**Independent Test**: run the purchaser against the assistant and check the order names the assistant as seller.

**Acceptance Scenarios**:

1. **Given** the item is configured with a floor price, **When** a purchaser finds the assistant and asks for a
   quote, **Then** the assistant offers the list price.
2. **Given** a counteroffer at or above the floor, **When** the strategy accepts it, **Then** the sale is agreed;
   **Given** one below the floor, **Then** it is never accepted and no offer below the floor is made.
3. **Given** an agreement, **When** the purchaser orders, **Then** the assistant confirms once and marks the item
   sold; a later order for it is refused as out of stock.
4. **Given** an order exists, **When** the purchaser asks for status or cancels, **Then** only that purchaser is
   answered, and a cancellation makes the item available again.

### User Story 3 - Limits hold (Priority: P1)

**Why this priority**: an assistant acting for a person must not exceed what it was told.

**Independent Test**: configure limits no counterpart satisfies and check nothing is committed.

**Acceptance Scenarios**:

1. **Given** a purchase maximum, **When** any offer exceeds it, **Then** the assistant neither accepts it,
   counters above the maximum, nor orders.
2. **Given** a missing or invalid limits file or item entry, **When** the assistant starts or is asked to
   trade that item, **Then** it refuses and says which setting is wrong.
3. **Given** a request is refused for a limit, **Then** the owner sees a message naming the item and the limit.

### User Story 4 - Existing examples keep working (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the existing buyer and seller examples, **When** they run as documented, **Then** they behave as
   before and use their existing skill identifier.

### Edge Cases

- Buying and selling at the same time.
- Two purchasers agree a price for the one item: only the first order succeeds.
- The assistant appears in its own seller search.
- A repeated or resent message has one effect.
- An offer expires; an order arrives after the order window.
- Restart: negotiations, orders and "sold" are forgotten (documented demo limitation).
- A counterpart is not active, has no active key, or serves an invalid card: nothing is sent.

## Requirements *(mandatory)*

### Functional Requirements

**Identity and roles**

- **FR-001**: The assistant MUST use one Registry-assigned Agent ID, one registration and one signing key for
  buying and selling. No Agent ID is configured by hand or hardcoded.
- **FR-002**: Buyer or seller MUST follow from the transaction, never from an agent type or a claim by the caller.
- **FR-003**: The assistant MUST be able to buy, by a separate owner command, while it keeps serving as a seller. Both use the same identity, key and data directory; only the serving program receives requests.

**Capabilities and discovery**

- **FR-004**: The assistant MUST advertise exactly `buy`, `sell`, `manage-orders` and `commerce-negotiation`, the
  last standing for the ability to negotiate. It MUST NOT advertise anything it does not support.
- **FR-005**: It MUST be discoverable as a seller under the skill identifier `commerce-negotiation`, and MUST
  NOT advertise the grocery identifier.
- **FR-006**: A buyer MUST be able to find and select a seller by `commerce-negotiation` and a tag.
- **FR-007**: Sellers and buyers using the existing identifier MUST keep working unchanged.
- **FR-008**: The assistant MUST NOT select or negotiate with itself.
- **FR-009**: A capability MUST NOT permit any action.

**Selling and buying**

- **FR-010**: Items for sale and items wanted MUST come from a local configuration file, with agreed product
  identifiers.
- **FR-011**: One item in stock MUST be sold at most once; a cancelled order returns it.
- **FR-012**: The seller side MUST answer only the verified caller of that negotiation or order.

**Limits**

- **FR-013**: As buyer it MUST NOT counter, accept or order above the item's maximum price.
- **FR-014**: As seller it MUST NOT offer, agree or confirm below the item's floor price.
- **FR-015**: Limits MUST be enforced by code immediately before each commitment, and MUST come only from the
  owner's configuration, never from a counterpart.
- **FR-016**: A missing or invalid limit MUST refuse.
- **FR-017**: A refusal for a limit MUST commit nothing and report the item, price and limit to the owner. This is
  the Phase 1 form of escalation: the owner changes the limits file and runs again.

**Honesty**

- **FR-018**: Output and documentation MUST label goods, payment and delivery as simulated, and state that the
  item list and product identifiers are demo fixtures.
- **FR-019**: The assistant MUST report each seller selection, negotiation outcome, limit decision and order
  change as one line naming its role, without secrets.

### Key Entities

- **Agent**: ID, owner, signing key, lifecycle, advertised capabilities.
- **Item for sale**: product identifier, name with condition, unit, list price, floor price, stock.
- **Wanted item**: product identifier, seller tag, target price, maximum price.
- **Transaction**: one negotiation and at most one order, with a buyer and a seller Agent ID.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: One documented command sequence completes both scenarios from a fresh copy of the repository.
- **SC-002**: The Agent ID and key ID shown for the purchase and the sale are identical.
- **SC-003**: Across all tests, zero commitments exceed a maximum or go below a floor.
- **SC-004**: With two purchasers of one item, exactly one order succeeds.
- **SC-005**: All tests that passed before still pass, with no change to what they assert about existing
  examples.

## Out of Scope

Payment, wallets, settlement, AP2, x402; delivery; marketplace, catalog or inventory services; asking a seller
what it sells; seller-initiated offers; capability refresh (Phase 3); a general `ActionPolicy` in the SDK and
total or periodic spending limits (Phase 4); commerce profiles (Phase 5); an interactive owner approval flow; later status or cancel commands for a purchase;
an LLM; new Registry APIs or database changes; changes to `services/agents`; hosted deployment.

## Assumptions

- The local network with simulated sign-in and DNS is the only environment.
- Quantity is one per transaction. Prices are USD.
- One owner per agent; the three demo agents have different owners.
- D-070 principles apply; its open questions on capability updates do not block this phase.
- SEC-2 and T21 remain open and apply to any agent that receives requests.
