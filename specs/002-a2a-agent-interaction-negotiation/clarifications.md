# Clarification Record — Feature 002: A2A Agent Interaction & Negotiation

**Status:** All owner decisions accepted (C-001 to C-016 and I-1 to I-3, 2026-12-10). Q7 and Q9 remain planning-time technical validation items.
**Purpose:** Record owner decisions for [spec.md](spec.md) and the questions that remain before
`/speckit-plan`. Classification follows Constitution XII: *Decision required*, *Implementation
detail*, *External validation*.

## Accepted owner decisions (2026-12-10)

### C-001 — Agent-to-agent authentication (Q1, FR-010)
- **Tokens:** a local, running demo issuer issues signed, short-lived bearer tokens. Each token
  identifies the caller by its canonical AEN Agent ID.
- **Validation:** the Market Agent validates the signature, issuer, audience and expiration, then
  checks the caller's current ACTIVE status in the Registry.
- **Real cryptography:** authentication is real cryptographic verification in the local
  environment, not a mocked check.
- **Trust boundary:** the issuer's trust boundary is documented in spec §6.

### C-002 — Negotiation limits and decision rules (Q2, FR-019)
- **Limits:** three counteroffer rounds, not counting the initial quote. Each quote, offer and
  counteroffer is valid for five minutes.
- **Buyer:** counters first at its target price. In later rounds it moves halfway between its
  previous counteroffer and the seller's latest offer, never above its maximum. It accepts a seller
  offer at or below its maximum.
- **Seller:** accepts any counteroffer at or above its floor price. Otherwise it counters at the
  midpoint between its previous offer and the counteroffer, never below its floor.
- **Outcomes:** explicit rejection → `REJECTED`; rounds exhausted → `NO_AGREEMENT`; expired offer →
  `EXPIRED`.
- **Status:** these are real decisions executed by the running agents, not simulated.

### C-003 — Agent Card source (Q3, FR-003)

> **Amended for order operations only by Feature 003 D-052.** Before every order message
> (`PLACE_ORDER`, `CANCEL_ORDER`, `GET_ORDER`), the Personal Agent also fetches and validates the
> Market Agent's live card. It checks that the card's endpoint matches the one selected from the
> Registry copy and that the card advertises the order extension. Negotiation is unchanged and still
> never fetches the live card.

- The Personal Agent uses the Registry's verified Agent Card copy and does not fetch the live card.

**Amendment (D-058, 2026-12-22; approved, not implemented):** C-003 is amended for negotiation. The live card is fetched before
every outgoing A2A message for validation and security requirements; identity, discovery and endpoint selection
stay with the Registry. The text above records the original decision and the implemented behaviour.
- The Registry provides discovery and identity information and never relays messages.
- The counterpart must be ACTIVE when an interaction starts.

### C-004 — Currency and commercial data (Q4, FR-015, FR-016)
- **Currency:** USD.
- **Real data:** products, inventory, prices, seller offers and buyer counteroffers are real
  commercial data from the Market Agent's actual seller-managed catalog.
- **No fabricated data:** no synthetic fixture prices, invented inventory or sample products may be
  presented as real.
- **Source and ownership:** see C-011.

### C-005 — Personal Agent role (Q5, FR-009a)
- **Client only:** the Personal Agent initiates outbound negotiations and accepts no inbound business
  negotiation requests.
- **Registration footprint:** it keeps only the minimal Agent Card and reachable endpoint that
  Feature 001 registration and verification require.

### C-006 — Observer (Q6, FR-024, FR-024a)
- Each agent keeps its own real negotiation event records.
- A local CLI command combines them into one chronological timeline.
- There is no dashboard and no central event service.

### C-007 — A2A protocol details (Q7, FR-006, FR-008)
- The binding, the standard operations and the task-state mapping are validated against the pinned
  official A2A v1.0.1 specification during planning and recorded in the plan.
- No protocol methods, fields or task states are invented.

### C-008 — Deactivation during a negotiation (Q8, FR-002)
- The Personal Agent checks the Registry before every outgoing A2A message.
- If the counterpart is no longer ACTIVE, it stops, and the negotiation ends `FAILED` with reason
  `COUNTERPART_NOT_ACTIVE`.

### C-009 — Negotiation payload (Q9, FR-007)
- A structured, versioned JSON negotiation contract is defined during planning.
- It is carried inside standard A2A messages without inventing A2A protocol fields.

### C-010 — Truth-label model (spec §7, FR-025)
- **LIVE:**
  - discovery and ACTIVE checks;
  - authentication and authorization;
  - A2A communication between independently running agents;
  - product and inventory data, USD prices and offers;
  - deterministic negotiation execution, offer expiry and state transitions;
  - persistence, event records and the combined timeline;
  - any later payment or settlement integration, once implemented and separately authorized.
- **SIMULATED:** physical delivery and fulfillment only.
- A component is not labelled simulated because it runs locally or follows deterministic rules.

## Accepted owner decisions on the remaining questions (2026-12-10)

### C-011 — Owner-maintained seller catalog (Q10: A; FR-015, FR-015a)
- **Maintenance:** the Market Agent's owner maintains the real catalog, inventory, USD list prices
  and floor prices through an owner-only management command or interface.
- **Storage:** the Market Agent owns and persists this data in its own store.
- **Authority:** every catalog change requires authenticated owner authority.
- **No shipped data:** the repository ships no sample products, synthetic inventory or fabricated
  prices.
- **No provider:** no external retailer integration or provider dependency is introduced.

### C-012 — Token issuance restricted to the authenticated agent owner (Q11: A; FR-010b)
- **Owner authentication:** the issuer authenticates the requesting owner with the existing
  Registry owner-authentication mechanism.
- **Checks before issuing:** the owner must own the requested AEN Agent ID (verified through the
  Registry), and the agent must be ACTIVE.
- **Token:** signed and short-lived, naming that AEN Agent ID and bound to the intended audience.
- **Never cross-owner:** a caller can never obtain a token for another owner's agent.
- **Real cryptography:** real signing and verification, with no mock authorization bypass.

### C-013 — Buyer's initial decision (Q12: A; FR-019)
- **Initial quote:** the buyer accepts it immediately if it is at or below its target price.
  Otherwise the buyer counters at its target price.
- **Later rounds:** follow the approved halfway rule (C-002).
- **Acceptance:** the buyer accepts later seller offers at or below its maximum.
- **Limit:** the buyer never exceeds its maximum.

### C-014 — Agreement records terms; no inventory reservation (Q13: A; FR-027, FR-027a)
- **Persistence:** an accepted negotiation persists the actual agreed commercial terms.
- **Inventory:** an agreement does not reserve or decrement inventory. Stock is checked again when
  the later order is created.
- **Outstanding offers:** offers already issued stay valid until their original expiry, even if the
  catalog changes, and are never silently rewritten.
- **Scope:** order and fulfillment are specified in a separate feature.

### C-015 — Initial quote at the current list price (Q14: A; FR-019)
- **Opening price:** the Market Agent's initial quote is the product's current list price.
- **Floor price:** the seller's minimum acceptable price, used by the approved counteroffer rules.
- **No new field:** there is no separate opening-price field.

### C-016 — Prerequisite for the final LIVE demonstration (spec §7)
- **Only simulated part:** physical delivery and fulfillment, across the whole end-to-end marketplace
  demonstration.
- **Real:** catalog data, inventory, USD prices, authentication, A2A communication, negotiation,
  accepted commercial terms and later transaction processing.
- **Real ownership and endpoints:** the actual LIVE end-to-end demonstration uses real DNS TXT
  ownership verification and real, reachable HTTPS endpoints.
- **Development only:** `http://localhost` and Simulated DNS are development-only capabilities and
  are visibly labelled.
- **History preserved:** Feature 001's historical `SIMULATED` ownership evidence is not altered or
  relabelled. This prerequisite does not expand Feature 002 or change Feature 001 retroactively.

## Final interpretations accepted by the owner (2026-12-10)

### I-1 — Final seller response after the third buyer counteroffer (FR-019, spec §4)
- **Round counting:** the initial quote is round 0. The buyer's counteroffers are rounds 1, 2 and 3.
- **Final response:** after round 3 the seller gives exactly one final response:
  - acceptance → `AGREED`;
  - a final counteroffer, which the buyer evaluates immediately: at or below its maximum →
    `AGREED`, otherwise → `NO_AGREEMENT`;
  - explicit rejection → `REJECTED`.
- **No fourth round:** no fourth buyer counteroffer is permitted, and the Market Agent refuses one if
  it arrives.

### I-2 — Catalog changes during negotiation, and inventory (FR-015, FR-019, FR-027a, FR-027b)
Approved with a correction that preserves C-014.
- **Catalog and pricing:**
  - New seller quotes and counteroffers use the current owner-maintained catalog and current floor
    price.
  - Previously issued offers keep their original terms and expiry, and catalog updates never rewrite
    an existing offer.
  - Removing a product prevents new quote requests and new seller offers for it.
  - Removing a product does not change or revoke an already-issued, unexpired offer. Such an offer
    may still be accepted and recorded as an agreement.
  - If a negotiation needs a new seller response after the product was removed, the seller rejects
    it (`REJECTED`).
- **Inventory:**
  - Stock is not checked during negotiation, and an agreement does not reserve or decrement it.
  - Stock is checked only when a later order is created. If stock is insufficient or the product is
    unavailable then, the order cannot be created, which is outside Feature 002.
- **Mandatory distinction:** catalog and pricing updates can influence future seller decisions;
  inventory is checked only at order creation.

### I-3 — Catalog management authority (FR-015a)
- **Who:** only the authenticated owner associated with the Market Agent's canonical AEN Agent ID may
  create, update or remove catalog entries.
- **How:** the existing Registry owner authentication and ownership verification are reused.
- **Never:** a caller-supplied owner identifier is never proof of authority, and no separate identity
  or authorization system is created.

## Implementation details and external validation (for the plan)

- Q7 (external validation): A2A binding, operation names and the task-state mapping, against
  `a2a.proto` at the pinned commit (D-024).
- Q9 (implementation detail): negotiation contract format and version identifier.
- Rounding direction for USD midpoints (FR-019): fixed in the plan, never crossing floor or maximum.
- Token lifetime and signing algorithm: proposed in the plan within C-001.
