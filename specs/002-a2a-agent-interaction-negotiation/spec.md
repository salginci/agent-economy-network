# Feature Specification: A2A Agent Interaction & Negotiation

**Feature ID:** 002
**Feature Directory:** `specs/002-a2a-agent-interaction-negotiation`
**Created:** 2026-12-10
**Status:** Clarified. Owner decisions Q1–Q14 and three final interpretations (I-1 to I-3) recorded 2026-12-10; Q7 and Q9 are planning-time technical validation items.
**Priority:** P0 (second foundation capability for the grocery marketplace demonstration)
**Depends on:** Feature 001 — Agent Registration & Discovery (merged to `main` at `997472b`; its Registry APIs are reused, not recreated)

## 1. Problem statement

Feature 001 lets owners register agents, prove ownership of an origin, and make verified agents
discoverable, with a validated, technical-only A2A Agent Card. AEN's marketplace demonstration
goes further: independently operated agents must find each other, talk to each other directly over
A2A, and negotiate real commercial terms. Nothing yet defines how a discovered agent is contacted
and authenticated, how a quote and counteroffer are represented, how a negotiation ends, or how an
observer can follow what happened.

## 2. Goals

1. Two independently running agents, a **Personal Agent** (buyer) and a **Market Agent** (seller),
   negotiate the USD price of a real grocery product from the seller's actual catalog over A2A.
2. The Personal Agent finds the Market Agent through the existing Registry discovery API and talks
   to it **directly** at its verified A2A endpoint. The Registry is not a message proxy.
3. Every A2A request between the agents is authenticated cryptographically. The caller's identity
   is its canonical AEN Agent ID, and its current ACTIVE status is checked.
4. Quotes, offers, counteroffers and outcomes are structured, versioned AEN negotiation data
   carried inside standard A2A messages. No A2A methods, fields or task states are invented.
5. Every negotiation reaches an observable final outcome through real, deterministic decision rules
   executed by the running agents. Each step is recorded and can be shown as one combined timeline.
6. Truth labels stay honest. Discovery, authentication, A2A communication, catalog and inventory
   data, prices, negotiation and records are **LIVE**. Only physical delivery and fulfillment would
   be **SIMULATED**, and they are not part of this feature.

## Clarifications

### Session 2026-12-10

- Q: How are A2A requests between the agents authenticated, and must the Market Agent check the
  caller's Registry status? (FR-010) → A: Option A. A local, running demo issuer issues signed,
  short-lived bearer tokens identifying the caller by its canonical AEN Agent ID. The Market Agent
  validates signature, issuer, audience and expiration, then checks the caller's current ACTIVE
  status in the Registry. This is real cryptographic authentication in the local environment, not
  a mocked check. The local issuer's trust boundary is documented (§6).
- Q: What are the negotiation limits and decision rules? (FR-019) → A: Option A.
  - Limits: three counteroffer rounds, not counting the initial quote; five-minute validity for each
    quote, offer and counteroffer.
  - Buyer: counters first at its target price, then moves halfway between its previous counteroffer
    and the seller's latest offer, never above its maximum. It accepts a seller offer at or below
    its maximum.
  - Seller: accepts any counteroffer at or above its floor price. Otherwise it counters at the
    midpoint between its previous offer and the buyer's counteroffer, never below its floor.
  - Outcomes: explicit rejection → `REJECTED`; rounds exhausted → `NO_AGREEMENT`; expired offer →
    `EXPIRED`.
  - These are real decisions executed by the running agents, not simulated behaviour.
- Q: Where does the Personal Agent get the Market Agent's card and endpoint? (FR-003) → A:
  Option A. It uses the Registry's verified Agent Card copy and does not fetch the live card. The
  Registry is responsible for discovery and identity information, never message relaying. The
  counterpart must still be ACTIVE when an interaction starts.
  - **Amendment (D-058, 2026-12-22; approved, not implemented):** the live card is also fetched before every A2A message.
- Q: Which currency, and what is the status of commercial data? → A: USD. Products, inventory,
  USD prices, seller offers and buyer counteroffers are real commercial data from the Market Agent's
  actual owner-maintained catalog. No synthetic fixture prices, invented inventory or sample products
  may be presented as real. The data source and ownership are settled by Q10 below.
- Q: Is the Personal Agent a client only? → A: Yes. It initiates outbound negotiations and does not
  accept inbound business negotiation requests. It keeps only the minimal Agent Card and reachable
  endpoint that Feature 001 registration and verification require.
- Q: How does an observer follow negotiations? → A: Each agent keeps its own real negotiation event
  records. A local CLI command combines them into one chronological timeline. No dashboard and no
  central event service in this feature.
- Q: How are A2A binding, operations and the task-state mapping decided? → A: They are validated
  against the pinned official A2A v1.0.1 specification during planning and recorded in the plan. No
  invented methods, fields or task states.
- Q: What happens if the counterpart is deactivated during a negotiation? → A: The Personal Agent
  checks the Registry before every outgoing A2A message. If the counterpart is no longer ACTIVE, it
  stops and the negotiation ends `FAILED` with reason `COUNTERPART_NOT_ACTIVE`.
- Q: How is the negotiation payload defined? → A: A structured, versioned JSON negotiation contract,
  defined during planning, carried inside standard A2A messages without inventing A2A fields.
- Q: Which truth labels apply? → A: Everything in the marketplace flow is `LIVE`: discovery and
  ACTIVE checks, authentication and authorization, A2A communication, product and inventory data,
  USD prices and offers, negotiation execution, offer expiry, state transitions, persistence and
  event records, the combined timeline, and any later payment or settlement integration once it is
  implemented and separately authorized. Only physical product delivery and fulfillment are
  `SIMULATED`. A component is not simulated just because it runs locally or follows deterministic
  rules.
- Q: Where do the seller's real catalog, inventory and USD prices come from, and who maintains them?
  (FR-015) → A: Option A. The Market Agent's owner maintains the real catalog, inventory, USD list
  prices and floor prices through an owner-only management command. The Market Agent owns and
  persists this data in its own store. Every catalog change requires authenticated owner authority.
  The repository ships no sample products, synthetic inventory or fabricated prices. No external
  retailer integration or provider dependency is introduced.
- Q: How does the token issuer decide who may obtain a token for an agent? (FR-010b) → A: Option A.
  The issuer authenticates the requesting owner with the existing Registry owner-authentication
  mechanism. It verifies through the Registry that this owner owns the requested AEN Agent ID and
  that the agent is ACTIVE. Only then does it issue a signed, short-lived token naming that agent ID
  and bound to the intended audience. A caller can never obtain a token for another owner's agent.
  Signing and verification are real cryptography, with no mock authorization bypass.
- Q: What does the buyer do when the initial quote is acceptable? (FR-019) → A: Option A. If the
  initial quote is at or below the buyer's target price, the buyer accepts it immediately.
  Otherwise it counters at its target price. Later rounds follow the approved halfway rule. The
  buyer accepts later seller offers at or below its maximum and never exceeds its maximum.
- Q: What does an agreement do to inventory, and how are catalog changes during a negotiation
  handled? (FR-027) → A: Option A. An agreement persists the actual agreed commercial terms and
  does not reserve or decrement inventory. Stock is checked again when a later order is created.
  Offers already issued stay valid until their original expiry even if the catalog changes, and an
  outstanding offer is never silently rewritten. Order and fulfillment are specified separately.
- Q: At what price does the seller make its initial quote? (FR-019) → A: Option A. The product's
  current list price. The floor price is the seller's minimum acceptable price, used by the approved
  counteroffer rules. There is no separate opening-price field.
- Owner decision (final LIVE demonstration prerequisite): for the actual LIVE end-to-end
  demonstration, agents use real DNS TXT ownership verification and real, reachable HTTPS endpoints.
  `http://localhost` and Simulated DNS remain development-only capabilities and are visibly labelled.
  Feature 001's historical `SIMULATED` ownership evidence is not altered or relabelled.
- Q: What happens after the buyer's third counteroffer? (I-1) → A: The seller gets exactly one final
  response. If the seller accepts, the outcome is `AGREED`. If it makes a final counteroffer, the buyer
  evaluates it immediately and accepts if it is at or below its maximum; otherwise the outcome is
  `NO_AGREEMENT`. No fourth buyer counteroffer is permitted. An explicit seller rejection remains
  `REJECTED`.
- Q: How do catalog changes affect a negotiation, and when is stock checked? (I-2) → A:
  - **Pricing:** new seller quotes and counteroffers use the current catalog and current floor price.
    Previously issued offers keep their original terms and expiry, and a catalog update never
    rewrites an existing offer.
  - **Product removal:** removing a product prevents new quote requests and new seller offers for it,
    but does not change or revoke an already-issued, unexpired offer. Such an offer may still be
    accepted and recorded as an agreement. If a negotiation needs a new seller response after the
    product was removed, the seller rejects it.
  - **Inventory:** stock is not checked during negotiation and is not reserved or decremented by an
    agreement. It is checked only when a later order is created. An order that cannot be created for
    lack of stock is outside Feature 002.
- Q: Who may change the Market Agent's catalog? (I-3) → A: Only the authenticated owner associated
  with the Market Agent's canonical AEN Agent ID may create, update or remove catalog entries. The
  existing Registry owner authentication and ownership verification are reused. A caller-supplied
  owner identifier is never proof of authority, and no separate identity or authorization system is
  created.

## 3. Actors and responsibilities

| Actor | Responsibility |
|---|---|
| **Personal Agent** | Buyer-side agent and **client only**. Discovers the Market Agent, confirms it is ACTIVE, uses the Registry's verified card copy to select the endpoint, obtains an authentication token, requests a quote, evaluates offers against its owner's real buyer limits, counteroffers, accepts or ends the negotiation, and records its events. It accepts no inbound business negotiation requests. |
| **Market Agent** | Seller-side agent. Exposes an authenticated A2A endpoint advertised in its card, quotes from its actual owner-maintained catalog and inventory, applies the agreed decision rules with the seller's real list and floor prices, and records its events. |
| **Agent owners** (one per agent) | Register and activate their agent (Feature 001), and own its real business data. The seller's owner maintains the catalog, inventory, list and floor prices through the owner-only management command. The buyer's owner sets the target and maximum prices. Owners obtain their agents' tokens from the issuer. |
| **Local token issuer** | A running local service. It authenticates an agent's owner with the existing Registry owner-authentication mechanism, verifies through the Registry that the owner owns the requested ACTIVE agent, and then issues a signed, short-lived bearer token naming that agent's canonical AEN Agent ID for a specific audience. Its trust boundary is in §6. |
| **AEN Registry** (Feature 001, existing) | Source of truth for which agents are ACTIVE and for their verified Agent Card copy and endpoint. Used for discovery and identity lookups only. It never carries, stores or relays negotiation messages. |
| **Observer** | Follows each negotiation in the combined timeline produced by the local CLI command. |

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Discover and validate a negotiation counterpart (Priority: P1)

The Personal Agent finds a Market Agent through the existing Registry discovery API, confirms it is
ACTIVE, and selects a verified A2A endpoint from the Registry's verified card copy.

**Why this priority:** without a verified, active counterpart and endpoint nothing else can happen
safely. This story is the bridge from Feature 001.

**Independent Test:** with one ACTIVE Market Agent registered, start the Personal Agent and confirm
that it selects that agent and endpoint. It must refuse agents that are not ACTIVE or that have no
qualifying interface.

**Acceptance Scenarios:**

1. **Given** an ACTIVE Market Agent whose verified card advertises the negotiation skill, **When**
   the Personal Agent runs discovery, **Then** it selects that agent and records its AEN Agent ID,
   the endpoint and the Registry's ownership truth label. It makes no request to any other URL and
   does not fetch the live card.
   - **Amendment (D-058, 2026-12-22; approved, not implemented):** the Personal Agent also fetches that agent's live card
     before sending, and contacts no other URL from it. If the bootstrap fails, it sends no A2A message and the
     negotiation ends `FAILED`, observed by the buyer only.
2. **Given** discovery returns no matching agent, **When** the Personal Agent runs, **Then** it
   records "no counterpart found" and starts no negotiation.
3. **Given** a Market Agent that is no longer ACTIVE (deactivated, or pending again after an origin
   change), **When** the Personal Agent checks it, **Then** it does not contact it.
4. **Given** a verified card with no interface that satisfies FR-004, **When** the Personal Agent
   selects an endpoint, **Then** the counterpart is rejected with a recorded reason and no A2A
   request is sent.

### User Story 2 — Request a quote and receive a structured offer (Priority: P1)

The Personal Agent asks for a quote for a product and quantity. The Market Agent answers with a
structured offer from its actual catalog (product, quantity, USD unit price, total, offer
identifier, five-minute expiry, round number) or with a structured refusal.

**Why this priority:** the quote is the first commercial exchange and the smallest end-to-end slice
that proves authenticated, direct A2A interaction works.

**Independent Test:** with both agents running, request a quote for a product in the seller's
catalog and verify the offer, the events recorded on both sides, and the `LIVE` labels.

**Acceptance Scenarios:**

1. **Given** a product in the seller's catalog, **When** the Personal Agent requests a quote for a
   valid quantity, **Then** the Market Agent returns an offer at the product's current list price,
   valid for five minutes, labelled `LIVE`. Stock is not checked during negotiation (I-2).
2. **Given** a product that is not in the catalog (never added, or removed), **When** a quote is
   requested, **Then** the Market Agent returns a structured refusal with a stable reason code, and
   the negotiation ends `REJECTED`.
3. **Given** a malformed quote request, **When** it is received, **Then** it is refused with a
   stable error and no negotiation state is created.
4. **Given** the same quote request is resent (same message identifier), **When** the Market Agent
   receives the duplicate, **Then** it returns the original response and creates no second
   negotiation.

### User Story 3 — Counteroffer and reach a final outcome (Priority: P1)

The Personal Agent evaluates offers against its real buyer limits and counteroffers under the
agreed rules (FR-019). The Market Agent accepts, rejects or counters under its rules until a final
outcome is reached.

**Why this priority:** negotiation is the capability this feature exists to demonstrate.

**Independent Test:** drive negotiations whose buyer limits and seller prices lead to each final
outcome (agreement, no agreement after three rounds, rejection, expiry). Verify that both agents
record the same outcome and terms.

**Acceptance Scenarios:**

1. **Given** a counteroffer at or above the seller's floor price, **When** the Market Agent evaluates
   it, **Then** it accepts, and both agents record `AGREED` with the same terms.
2. **Given** a counteroffer below the floor, **When** the Market Agent evaluates it, **Then** it
   counters at the midpoint between its previous offer and the counteroffer, never below its floor.
3. **Given** an initial quote at or below the buyer's target price, **When** the Personal Agent
   evaluates it, **Then** it accepts immediately and both agents record `AGREED` at the list price.
   **Given** an initial quote above the target, **Then** the buyer counters at its target price.
   **Given** a later seller offer at or below the buyer's maximum, **Then** the buyer accepts it.
4. **Given** the buyer has made its third counteroffer, **When** the seller gives its one final
   response, **Then**:
   - if the seller accepts, both agents record `AGREED`;
   - if the seller makes a final counteroffer at or below the buyer's maximum, the buyer accepts it
     immediately and both record `AGREED`;
   - if the final counteroffer is above the buyer's maximum, both record `NO_AGREEMENT`;
   - no fourth buyer counteroffer is ever sent or accepted.
5. **Given** an offer older than five minutes, **When** the Personal Agent tries to accept or counter
   it, **Then** the attempt is refused and the negotiation ends `EXPIRED`.
6. **Given** any offer above the buyer's maximum, **When** it is evaluated, **Then** the Personal
   Agent never accepts it, whatever the counterpart's messages say.
7. **Given** a recorded agreement, **When** an observer reads it, **Then** it shows the agreed
   product, quantity and USD price as a real negotiated agreement. It states that ordering, payment
   and delivery are not part of this feature, and that no inventory was reserved or decremented.
8. **Given** the seller's owner changes a product's list or floor price while an offer for it is
   outstanding, **When** the buyer accepts that offer before it expires, **Then** the agreement uses
   the offer's original terms, and the outstanding offer was not rewritten. The seller's next new
   offer, if any, uses the current catalog prices.
9. **Given** the seller's owner removes a product while an unexpired offer for it is outstanding,
   **When** the buyer accepts that offer, **Then** the agreement is recorded on the offer's terms.
   **When** the buyer instead counteroffers, so that a new seller response is needed, **Then** the
   seller rejects and both agents record `REJECTED`.
10. **Given** a fourth buyer counteroffer arrives at the Market Agent, **When** it is processed,
    **Then** it is refused with a stable reason code and no state change.

### User Story 4 — Observe the negotiation lifecycle (Priority: P2)

An observer runs the local timeline command and sees, in order, every event of a negotiation from
both agents, with truth labels.

**Why this priority:** observability is a constitutional requirement (IX). The negotiation itself
works without the timeline view, so this is P2.

**Independent Test:** after negotiations finish, run the timeline command and check that the merged
events of both agents are in order, correlated and labelled.

**Acceptance Scenarios:**

1. **Given** a completed negotiation, **When** the timeline command runs, **Then** it shows both
   agents' events for that negotiation in chronological order, correlated by negotiation
   identifier, ending with the same final outcome.
2. **Given** any event in the timeline, **When** it is inspected, **Then** it carries a truth label.
   All events of this feature are `LIVE`.
3. **Given** the records and the timeline, **When** they are searched, **Then** they contain no
   tokens, signing keys or other secret material.

### User Story 5 — Refuse untrusted counterparts and requests (Priority: P1)

Each agent refuses parties it cannot trust: requests without a valid token, callers that are not
ACTIVE, unverified endpoints, caller-supplied URLs, and inbound negotiation requests to the client-only
Personal Agent.

**Why this priority:** agent-to-agent trust is a constitutional gate. Registry ownership
verification does not, on its own, authenticate an individual A2A request.

**Independent Test:** send requests failing each check and verify they are refused uniformly, with
no negotiation state and no outbound request to an unverified URL.

**Acceptance Scenarios:**

1. **Given** a request with a missing, malformed, wrongly signed, wrong-issuer, wrong-audience or
   expired token, **When** the Market Agent receives it, **Then** it refuses the request uniformly
   and creates no negotiation state.
2. **Given** a validly signed token whose AEN Agent ID is not ACTIVE in the Registry, **When** the
   Market Agent checks it, **Then** it refuses the request.
3. **Given** a message containing a URL suggesting where to send replies or fetch data, **When** it is
   processed, **Then** the URL is never contacted.
4. **Given** a production-like profile, **When** a counterpart endpoint is `http://localhost`,
   **Then** it is refused. The localhost exception applies only in the guarded local/test profile
   (Feature 001 FR-022, D-020).
5. **Given** an inbound negotiation request sent to the Personal Agent, **When** it arrives, **Then**
   it is refused, because the Personal Agent is client-only.

### Edge Cases

- **Counterpart unreachable, timing out, or answering invalidly:** the negotiation ends `FAILED` with
  a bounded reason code. There is no automatic re-negotiation.
- **Counterpart no longer ACTIVE before an outgoing message (Q8):** the Personal Agent stops, and the
  negotiation ends `FAILED` with `COUNTERPART_NOT_ACTIVE`.
- **Token issuer unavailable:** the Personal Agent cannot obtain a token. No request is sent and the
  negotiation does not start, or ends `FAILED` with a bounded reason.
- **Token expiring during a negotiation:** the Personal Agent obtains a new token before its next
  message. It never sends an expired token knowingly.
- **Duplicate or replayed messages** (same message identifier): processed once; repeats return the
  original result.
- **Stale messages** (referring to a superseded offer): refused as `OFFER_SUPERSEDED`, with no state
  change.
- **Unknown or finished negotiation:** refused, with no state change.
- **Clock differences:** expiry is evaluated by the agent that issued the offer or counteroffer.
- **Numeric edge cases:** zero, negative, over-precise or excessively large prices and quantities are
  rejected. USD amounts use cents precision.
- **Catalog price changes during a negotiation:** offers already issued keep their original terms
  and expiry and are never rewritten. New seller quotes and counteroffers use the current list and
  floor prices.
- **Product removed during a negotiation:** no new quote requests or new seller offers for it. An
  already-issued, unexpired offer can still be accepted and recorded as an agreement. If a new
  seller response is needed, the seller rejects and the negotiation ends `REJECTED`.
- **Stock during negotiation:** not checked, reserved or decremented. Stock changes have no effect on
  negotiation. Stock is checked only when a later order is created, outside this feature.
- **Buyer limits that cannot meet the seller:** if the buyer's maximum is below the seller's floor,
  no agreement is possible, and the negotiation ends `NO_AGREEMENT` after the allowed rounds.
- **Concurrent negotiations between the same two agents:** each is independent and correlated by its
  own identifier.
- **Buyer cancellation before a final outcome:** ends `CANCELED` on both sides.

## Requirements *(mandatory)*

### Functional Requirements

**Discovery and counterpart validation**

- **FR-001:** The Personal Agent MUST find Market Agents only through the existing Registry discovery
  API (Feature 001), filtering by the negotiation skill. It MUST NOT use any other discovery
  mechanism or hard-coded endpoint.
- **FR-002:** The Personal Agent MUST confirm the counterpart is ACTIVE when a negotiation starts and
  before every outgoing A2A message (Q8). It MUST record the counterpart's AEN Agent ID and the
  Registry's ownership truth label.
- **FR-003:** The Personal Agent MUST take the Market Agent's technical card information and A2A
  endpoint from the Registry's verified Agent Card copy. It MUST NOT fetch the live card from the
  agent.
  - **Amendment (D-058, 2026-12-22; approved, not implemented):** the endpoint and discovery information still come from the
    Registry's verified copy. In addition, before every outgoing A2A message the Personal Agent MUST fetch the
    live card from the Registry-verified origin and run the security bootstrap of
    [agent-cards.md](contracts/agent-cards.md#security-bootstrap-d-058). This replaces "MUST NOT fetch the live
    card" once delivered.
- **FR-004:** The A2A endpoint used MUST be a `supportedInterfaces` entry of the verified card that
  satisfies the Feature 001 rules (D-015, D-024): same verified authority as the registered origin,
  `protocolVersion` exactly `"1.0"`, and a binding the Personal Agent supports. If none qualifies,
  the counterpart is rejected.
- **FR-005:** Agents MUST NOT send any request to a URL supplied in a negotiation message or by a
  caller. Outbound A2A requests go only to endpoints selected under FR-004. The only other outbound
  calls are to the Registry and the local token issuer.
  - **Amendment (D-058, 2026-12-22; approved, not implemented):** the bootstrap's card fetch from the Registry-verified
    origin is a further allowed outbound call. URLs in a card are still never contacted.

**A2A interaction**

- **FR-006:** Agents MUST communicate directly using standard A2A v1.0.1 operations and data
  structures (messages with parts, tasks, task states) as defined by the pinned specification
  (D-024). They MUST NOT define new A2A methods, task states or top-level fields. The binding,
  operation names and the mapping to task states are validated against the official specification
  during planning (Q7).
- **FR-007:** Negotiation content (quote request, offer, counteroffer, acceptance, rejection,
  cancellation, outcome) MUST follow a structured, versioned JSON negotiation contract, defined
  during planning, carried inside standard A2A message parts. The receiving agent MUST validate
  it before use.
- **FR-008:** A2A task state MUST reflect the protocol lifecycle as A2A defines it. The AEN
  negotiation state (§4) MUST be carried in the negotiation contract, not expressed by inventing
  task states.
- **FR-009:** The Market Agent's card MUST stay technical only (D-011): it advertises its A2A
  interface, the negotiation skill and its security requirements, never prices, stock or other
  commercial data.
- **FR-009a:** The Personal Agent MUST be client-only. It MUST NOT accept inbound business
  negotiation requests. It keeps only the minimal Agent Card and reachable endpoint required for
  Feature 001 registration and verification.

**Trust and authentication**

- **FR-010:** Every A2A request between the agents MUST carry a signed, short-lived bearer token
  issued by the local demo issuer, identifying the caller by its canonical AEN Agent ID. The Market
  Agent MUST validate the signature, issuer, audience and expiration. It MUST then check the caller's
  current ACTIVE status in the Registry before processing. The requirement MUST be declared in the
  Market Agent's card using the standard A2A security fields. Authentication MUST be real
  cryptographic verification, never a mocked check.
- **FR-010b:** The local token issuer MUST authenticate the requesting owner with the existing
  Registry owner-authentication mechanism (Feature 001). Before issuing, it MUST verify through the
  Registry that this owner owns the requested AEN Agent ID and that the agent is ACTIVE. It MUST
  then issue a signed, short-lived token naming that AEN Agent ID and bound to the intended audience
  (the Market Agent). It MUST refuse to issue a token for an agent owned by anyone else, and MUST
  refuse non-ACTIVE agents. Signing MUST be real cryptography, with no mock authorization bypass.
  Tokens MUST NOT be logged or stored in records.
- **FR-011:** Registry ownership verification of an origin MUST NOT, by itself, be treated as
  authentication of an individual A2A request.
- **FR-012:** Authentication and authorization failures MUST return a uniform, non-revealing refusal
  and MUST create no negotiation state.
- **FR-013:** Outbound requests MUST follow the Feature 001 egress protections (D-014, D-025): resolve
  once and pin, verify the connected peer, no redirects, refuse forbidden destinations, bounded
  timeouts and sizes. `http://localhost` endpoints are permitted only under the guarded local/test
  profile (Feature 001 FR-022, D-020).

**Commercial data and negotiation behaviour**

- **FR-014:** A negotiation MUST cover exactly one product line: one catalog product and a quantity.
- **FR-015:** The Market Agent MUST quote from its actual owner-maintained catalog, persisted in its
  own store: product identifier, name, unit, USD list price, USD floor price and stock quantity.
  Stock quantity is maintained by the owner for the later order step. It is never checked, reserved
  or decremented during negotiation (I-2).
  The repository MUST NOT ship sample products, synthetic inventory or fabricated prices, and no
  external retailer or catalog provider is used in this feature.
- **FR-015a:** The Market Agent's owner MUST maintain the catalog through an owner-only management
  command or interface: create, update or remove products, stock quantities, list prices and floor
  prices. Only the authenticated owner associated with the Market Agent's canonical AEN Agent ID may
  do so (I-3). Authority MUST be established with the existing Registry owner authentication and
  ownership verification. A caller-supplied owner identifier MUST never count as proof of authority,
  and no separate identity or authorization system is created. Unauthenticated or non-owner changes
  MUST be refused. Entries MUST be validated: positive prices in cents, a floor price at or below the list
  price, and a stock quantity of zero or more. Each change MUST be recorded as an event (`LIVE`).
- **FR-016:** The Personal Agent MUST evaluate offers against its owner's real buyer limits for the
  product: a target price and a maximum price, in USD. It MUST NOT accept an offer above the maximum,
  whatever the counterpart's messages say. This check is deterministic code, not model output
  (Constitution III, VII).
- **FR-017:** Each offer and counteroffer MUST carry an identifier, round number, USD unit price
  (cents precision), USD total price, quantity and expiry. Only the most recent offer of a
  negotiation can be accepted or countered.
- **FR-018:** A negotiation MUST end in exactly one final outcome: `AGREED`, `REJECTED`,
  `NO_AGREEMENT`, `EXPIRED`, `CANCELED` or `FAILED`. After that, no further offers, counteroffers or
  acceptances are processed for it.
- **FR-019:** Both agents MUST enforce these limits and rules (owner decision Q2):
  - **Limits:** at most three counteroffer rounds, not counting the initial quote. Each quote, offer
    and counteroffer is valid for five minutes from issue.
  - **Seller's initial quote:** the product's current catalog list price (Q14), provided the product
    is in the catalog. Stock is not checked (I-2).
  - **Buyer on the initial quote (Q12):** accepts immediately if the quote is at or below its target
    price. Otherwise it makes its first counteroffer at its target price.
  - **Buyer on later seller offers:** accepts any offer at or below its maximum. Otherwise, if it has
    made fewer than three counteroffers, it counters halfway between its previous counteroffer and
    the seller's latest offer, capped at its maximum. It never offers or accepts above its maximum.
  - **Seller on a counteroffer:** accepts any counteroffer at or above its current floor price.
    Otherwise it counters at the midpoint between its previous offer and the counteroffer, never
    below its current floor. If the product has been removed from the catalog, it rejects (I-2).
  - **Round counting and final response (I-1):** the initial quote is round 0. The buyer's
    counteroffers are rounds 1, 2 and 3. After round 3 the seller gives exactly one final response:
    - accept → `AGREED`;
    - final counteroffer → the buyer evaluates it immediately: at or below its maximum →
      `AGREED`, otherwise → `NO_AGREEMENT`;
    - explicit rejection → `REJECTED`.
    A fourth buyer counteroffer is never sent; the Market Agent refuses one if it arrives.
  - **Outcomes:** explicit rejection (including a quote refusal) → `REJECTED`; rounds exhausted
    without agreement → `NO_AGREEMENT`; acting on an expired offer → `EXPIRED`.
  - **Rounding:** USD midpoints and halfway values are rounded to cents in a direction fixed in the
    plan, never crossing the floor (seller) or the maximum (buyer).
- **FR-020:** Both agents MUST decide deterministically: the same data and inputs produce the same
  messages and outcome. No external AI or LLM provider is used in this feature.

**Reliability and idempotency**

- **FR-021:** Every negotiation message MUST carry a unique message identifier. A message received
  again with the same identifier MUST be processed once, and repeats return the original result
  without a second state transition.
- **FR-022:** Messages that refer to an unknown, finished or superseded negotiation or offer MUST be
  refused with a stable reason code and no state change.
- **FR-023:** When the counterpart is unreachable or answers invalidly, the negotiation MUST end
  `FAILED` with a bounded reason code. There is no unbounded or automatic re-negotiation.

**Persistence, observability and truth labels**

- **FR-024:** Each agent MUST persist an append-only record of its negotiation events: discovery
  result, counterpart validation, authentication outcome, each message sent and received, each
  decision with the rule that produced it, and the final outcome. Events are correlated by a
  negotiation identifier shared by both agents.
- **FR-024a:** A local CLI command MUST combine both agents' records into one chronological timeline
  per negotiation. No dashboard or central event service is part of this feature.
- **FR-025:** Every recorded event and timeline entry MUST carry a truth label. Discovery, ACTIVE
  checks, authentication, A2A communication, catalog and inventory data, USD prices and offers,
  negotiation decisions, expiry, state transitions, records and the timeline are `LIVE`. Only
  physical delivery and fulfillment are `SIMULATED`, and they do not occur in this feature. The
  counterpart's Registry ownership label (Feature 001) is recorded as the Registry reports it.
- **FR-026:** Records, logs and the timeline MUST NOT contain tokens, signing keys or other secret
  material.
- **FR-027:** A recorded `AGREED` outcome MUST show the agreed product, quantity and USD terms as a
  real negotiated agreement, persisted by both agents. It MUST NOT reserve or decrement inventory.
  Stock is re-checked when a later order is created. It MUST state that order placement, payment and
  delivery are outside this feature.
- **FR-027a:** Offers already issued MUST remain valid on their original terms until their original
  expiry, even if the catalog changes or the product is removed. A catalog change MUST NOT rewrite
  or revoke an outstanding offer. New seller quotes and counteroffers use the current list and floor
  prices. Removing a product prevents new quote requests and new seller offers for it, and a
  negotiation that needs a new seller response for a removed product is rejected.
- **FR-027b:** Stock MUST NOT be checked, reserved or decremented during negotiation or on agreement.
  Stock is checked only when a later order is created, which is outside Feature 002.

**Registry boundary**

- **FR-028:** This feature MUST reuse the Feature 001 Registry APIs as they are. It MUST NOT add
  registration or discovery functionality, and the Registry MUST NOT proxy, store or inspect
  negotiation messages.

### Key Entities

- **Negotiation:** one buyer-seller negotiation over one product line. It has a shared negotiation
  identifier, both AEN Agent IDs, a current state (§4), a round counter and a final outcome. Each
  agent persists its own copy. `LIVE`.
- **Quote request:** product identifier and quantity. The requester's identity comes from the
  validated token, never from the payload.
- **Offer / counteroffer:** identifier, negotiation identifier, round number, product, quantity, USD
  unit and total price, expiry, issuing agent, and for a counteroffer the offer it answers. `LIVE`.
- **Decision:** accept, counter, reject or cancel, with the rule that produced it. `LIVE`.
- **Negotiation outcome:** final state, agreed terms if any, timestamp, and the statement that order,
  payment and delivery are outside this feature. `LIVE`.
- **Negotiation event:** append-only record entry with timestamp, negotiation identifier, message
  identifier where applicable, event type, truth label and a non-secret payload summary.
- **Seller catalog entry** (Market Agent, owner-maintained, persisted in its own store): product identifier, name, unit, USD list price,
  USD floor price, stock quantity (used only at later order creation). Real seller data. `LIVE`.
- **Buyer limits** (Personal Agent): per product, a USD target price and maximum price set by the
  buyer's owner. Real owner data. `LIVE`.
- **Agent access token:** signed, short-lived token from the local issuer naming the caller's AEN
  Agent ID, with an issuer, an audience (the Market Agent) and an expiry. Never persisted in records.

## 4. Negotiation lifecycle and state transitions

AEN negotiation states are carried in the negotiation contract (FR-007, FR-008).

```text
            quote request
  (none) ───────────────▶ QUOTE_REQUESTED
                               │ quote at current list price      refusal (product not in catalog)
                               │ (round 0)                        ─────────────────────────▶ REJECTED
                               ▼
                           OFFERED ◀──────────────────────────┐
   buyer accepts (offer ≤ target │                             │ seller counters (midpoint,
   at round 0, ≤ max later)      │ buyer counters              │ ≥ current floor), rounds 1–2
        ──────────▶ AGREED       ▼ (rounds 1, 2, 3)            │
                           COUNTERED ─────────────────────────┘
                               │ seller accepts (≥ current floor) ───────────▶ AGREED
                               │ seller rejects (incl. product removed) ─────▶ REJECTED
                               │ round 3 only: seller's final counteroffer
                               │   ≤ buyer max → buyer accepts ──────────────▶ AGREED
                               │   > buyer max ──────────────────────────────▶ NO_AGREEMENT

  From OFFERED or COUNTERED: acting on an expired offer ──▶ EXPIRED, buyer cancels ──▶ CANCELED,
  counterpart not ACTIVE, transport or validation failure ──▶ FAILED.
```

- **Non-final states:** `QUOTE_REQUESTED`, `OFFERED`, `COUNTERED`.
- **Final states:** `AGREED`, `REJECTED`, `NO_AGREEMENT`, `EXPIRED`, `CANCELED`, `FAILED`. There are
  no transitions out of a final state.
- **Rounds (I-1):** the initial quote, at the current list price, is round 0 and does not count.
  The buyer accepts it at once if it is at or below its target (Q12, Q14). Each buyer counteroffer is
  one round: rounds 1, 2 and 3. After round 3 the seller gives exactly one final response, and no
  fourth buyer counteroffer is permitted.
- **Offers outlive catalog changes (I-2):** an issued, unexpired offer stays acceptable even if the
  product's prices change or the product is removed.
- **Buyer decline:** the buyer may explicitly decline at any non-final point, ending the negotiation
  `REJECTED`.
- **Final-state agreement:** both agents MUST record the same final state. When a failure prevents
  one side from learning the outcome, the record states which side observed what.

## 5. A2A interaction behaviour

1. The Personal Agent obtains a token from the local issuer for the Market Agent as audience. It
   checks the counterpart is ACTIVE, then sends the quote request as an A2A message to the selected
   endpoint, with a new message identifier and a new conversation context.
2. The Market Agent validates the token and the caller's ACTIVE status, then responds through the
   A2A task lifecycle. Its offer is carried as structured negotiation data in an A2A message part.
3. Counteroffers, acceptance, rejection and cancellation are further A2A messages in the same task
   and context. Each has a new message identifier and references the offer it answers, and each is
   preceded by a fresh ACTIVE check (Q8).
4. At a final outcome, the A2A task ends in the terminal state that corresponds to it. The mapping
   is validated in the plan (Q7). The AEN outcome is included as structured data.
5. Optional A2A capabilities (streaming, push notifications, extended cards) are not required. The
   plan decides and validates any use.
6. The binding (JSON-RPC, gRPC or HTTP+JSON) is chosen in the plan from those the Market Agent
   advertises, and validated against the pinned specification.

## 6. Security and trust boundaries

- **Boundary 1, Registry ↔ agents:** the Registry is trusted for which agents are ACTIVE and for
  their verified card copy and endpoint. Agents read it through existing public APIs. It never
  relays messages.
- **Boundary 2, local token issuer:** the issuer is a trust anchor for agent identity in this
  feature.
  - **Signing key:** held only by the issuer, outside source control and records.
  - **Trust:** the Market Agent trusts tokens signed by that issuer and checks issuer, audience,
    expiry and signature.
  - **Scope:** the issuer is local and the demonstration's trust anchor only. It is not a
    production identity provider, and production federation or external identity providers are
    out of scope.
  - **Issuance:** a token for an agent is issued only to that agent's owner, authenticated with the
    existing Registry owner-authentication mechanism, and only while the agent is ACTIVE (FR-010b).
  - **Risk:** a compromised issuer or signing key would let an attacker impersonate any agent. This
    is the documented residual risk of the local trust anchor.
- **Boundary 2a, catalog management:** only the authenticated owner of the Market Agent can change
  the catalog (FR-015a). Counterpart messages can never modify catalog data.
- **Boundary 3, Personal Agent → Market Agent:** each request carries a valid token and comes from an
  ACTIVE caller (FR-010). Origin ownership is not request authentication (FR-011). Only verified
  endpoints are contacted (FR-004, FR-005), under the egress protections (FR-013).
- **Boundary 4, received messages:** untrusted input. They are schema-validated, size-bounded,
  checked against negotiation state, and never used as a source of URLs.
- **Boundary 5, owner authority:** buyer limits and seller floor prices are owner data enforced in
  deterministic code. Counterpart messages cannot change them (Constitution III, VII).
- **Financial boundary:** this feature performs no payment authorization, payment execution or
  settlement, and creates or funds no wallet (Constitution VIII). Later payment integration needs
  its own specification and explicit authorization.
- **Secrets:** tokens and signing keys are never logged or recorded (FR-026).

## 7. Truth labels and observability

| What | Truth label |
|---|---|
| Registry discovery and ACTIVE checks | `LIVE` |
| Token issuance and verification; authorization checks | `LIVE` |
| A2A communication between independently running agents | `LIVE` |
| Seller catalog, inventory, USD list and floor prices; buyer limits; catalog changes | `LIVE` (real owner-maintained data) |
| Quotes, offers, counteroffers, decisions, expiry, state transitions | `LIVE` |
| Persisted event records and the combined timeline | `LIVE` |
| Counterpart's Registry ownership proof | As reported by the Registry (Feature 001 truth label) |
| Payment and settlement | Not part of this feature. Intended as real in the later end-to-end flow, with separate authorization |
| Physical delivery and fulfillment | `SIMULATED` (and not performed in this feature) |

A component is not labelled `SIMULATED` because it runs locally or follows deterministic rules.

**Prerequisite for the final LIVE demonstration:**
- **Real ownership and endpoints:** the actual LIVE end-to-end demonstration uses agents whose origin
  ownership was verified with real DNS TXT records, and real, reachable HTTPS endpoints.
- **Development only:** `http://localhost` endpoints and Simulated DNS are for development and
  testing, and must be visibly labelled wherever they appear.
- **History preserved:** Feature 001's historical `SIMULATED` ownership evidence for agents activated
  with Simulated DNS is not altered or relabelled.
- **No added scope:** this prerequisite adds no scope to Feature 002, which works in both
  environments.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001:** On a developer machine, a full negotiation completes in under 30 seconds after both
  agents and the token issuer have started. That covers discovery, ACTIVE check, authentication,
  quote, at least one counteroffer and a final outcome.
- **SC-002:** With the same catalog data and buyer limits, ten consecutive runs produce the same
  message sequence and the same final outcome.
- **SC-003:** For 100% of completed negotiations, both agents record the same final outcome and
  terms, correlated by one negotiation identifier, and the timeline shows them in order.
- **SC-004:** 100% of events carry a truth label, and no event in this feature is labelled
  `SIMULATED`.
- **SC-005:** In tests, 100% of requests with an invalid, expired or wrong-audience token, or from a
  non-ACTIVE caller, are refused with no negotiation state created.
- **SC-006:** In tests, no request is ever sent to an endpoint outside FR-004 or to a URL taken from
  a message. A duplicated message never causes a second state transition, and an offer above the
  buyer's maximum is never accepted.
- **SC-007:** An observer who did not run the negotiation can determine its outcome and terms from
  the combined timeline alone within 2 minutes.

## 8. Out of scope

- Payment authorization or execution, settlement, wallet creation or funding. These are intended
  for a later feature with separate authorization.
- AP2, x402 and MCP integrations.
- Base, USDC or any blockchain transaction; production credentials; paid infrastructure.
- Order placement, physical fulfillment and delivery. Delivery remains the only part intended to be
  simulated in the later end-to-end flow.
- A Commerce Registry, a separate catalog service, or commercial data in the Agent Card.
- Supplier Agent interactions, procurement and revenue allocation (D-007).
- External AI or LLM providers.
- Multi-product baskets, add-on proposals and multi-party negotiation.
- Human escalation flows. Exceeding a buyer limit ends the negotiation.
- Inbound negotiation capability for the Personal Agent.
- A dashboard or central event service.
- Production identity providers or federation for agent tokens.
- Changes to the Feature 001 Registry, and any upgrade of the pinned A2A version (D-024).

## Assumptions

- Feature 001 is merged and its APIs are available: discovery, public profile, verified card copy with
  `supportedInterfaces`, and ACTIVE status.
- Both agents are registered and ACTIVE before negotiating. In the local environment their origin
  ownership may be proven with Simulated DNS (Feature 001). The Registry's ownership label is
  recorded as reported and does not change the `LIVE` status of this feature's own activity.
- During development, both agents and the token issuer run as separate local processes under the
  guarded local/test profile, with `http://localhost:<port>` endpoints, labelled as development-only.
  The final LIVE demonstration uses real DNS ownership verification and real HTTPS endpoints (§7).
- Prices are in USD with cents precision. Taxes, fees and currency conversion are not part of a quote.
- Each agent persists its own records locally.
- The negotiation skill identifier advertised in the Market Agent's card is chosen in the plan.
- Automated tests use test-only data and local infrastructure (Constitution VIII). Such test data is
  never presented as real catalog data in the demonstration.

## 9. Decisions and remaining planning items

All owner decisions (Q1–Q14) are recorded under Clarifications and in
[clarifications.md](clarifications.md). No owner decision remains open.

| ID | Item | Classification | Status |
|---|---|---|---|
| Q7 | A2A binding, operation names and the negotiation-to-task-state mapping | External validation (pinned A2A v1.0.1 specification) | During planning |
| Q9 | Negotiation contract format and version identifier | Implementation detail | During planning |
