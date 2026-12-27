# Feature: Generic multi-capability Agent and Personal Assistant

**Date:** 2026-12-27 · **Status:** Phase 1 is implemented as
[Feature 008](../../specs/008-multi-capability-assistant/spec.md) (on its feature branch; see its
[evidence](../../specs/008-multi-capability-assistant/checklists/acceptance.md)). Later phases are not. Builds on
[D-070](../decisions/D-070-hybrid-agent-capability-model.md) and the
[Hybrid Capability Model](../architecture/HYBRID_CAPABILITY_MODEL.md).

| | Content |
|---|---|
| **Implemented (Phase 1)** | One agent with one ID, registration and key buys and sells; the Personal Assistant example; `buy`, `sell`, `manage-orders` and `commerce-negotiation` on its card; `commerce-negotiation` in the SDK (D-071); price and stock limits **in the example's own code** |
| **Accepted direction (D-070)** | An Agent is one economic actor; buyer and seller are roles per transaction; a capability authorizes nothing |
| **Deferred** | `buildAgentCard` and `capabilitiesOf` (phase 2); capability changes after registration, with audit (phase 3); `ActionPolicy`, total limits and owner approval in the SDK (phase 4); commerce profiles and listings (phase 5); payment |

The rest of this document is the **design proposal written before Phase 1**. Where it differs from Feature
008, Feature 008 is correct. In particular: the card does not list `discover` or `negotiate`
(`commerce-negotiation` stands for negotiating), decisions 1 to 4 in section 14 are settled, and an over-limit
request is refused and reported, with no approval step.

## 1. Problem statement

A real participant both buys and sells. AEN's identity, keys and signatures already allow that, but the
examples and demo present separate buyer and seller programs, no example runs both, the SDK offers two fixed
card builders, and nothing in the SDK limits what an agent may commit to.

## 2. Goals and non-goals

**Goals**

1. One Agent, with one Agent ID, signing key and registration, buys in one transaction and sells in another.
2. A Personal Assistant example shows both, end to end, on the local network.
3. Hard limits, enforced in code, on what it pays and accepts.
4. Buyer and Seller examples keep working unchanged.

**Non-goals:** payment, settlement, AP2 or x402; delivery; a marketplace, catalog service or inventory system;
a capability taxonomy or registry of types; new negotiation or order protocol messages; sellers that initiate
offers; an LLM; hosted deployment; changes to `services/agents`.

## 3. User scenarios

| # | Story | Priority |
|---|---|---|
| US1 | As an owner, my assistant finds a laptop seller, negotiates within my maximum and places an order | P1 |
| US2 | As an owner, my assistant offers my old laptop; another agent finds it, negotiates, and orders it at or above my floor | P1 |
| US3 | As an owner, my assistant refuses, or asks me about, anything beyond my limits, and commits nothing meanwhile | P1 |
| US4 | As a developer, I run the existing buyer and seller examples exactly as before | P1 |
| US5 | As an owner, I change my agent's capabilities and approve the change | P3 (phase 3) |

**Edge cases:** buying and selling at the same time; two buyers agree a price for the one old laptop; the
assistant appears in its own seller search; an offer expires; an order is retried; a restart during a
negotiation; a counterpart's card or key is not valid; a limit is missing or unreadable (refuse).

## 4. Functional requirements

| ID | Requirement |
|---|---|
| FR-01 | One process with one Agent ID and key MUST be able to send buyer requests and accept seller requests |
| FR-02 | Buyer or seller MUST be determined per transaction, never by an Agent type or a field the caller claims |
| FR-03 | The agent MUST declare its capabilities when it is registered; several at once are allowed |
| FR-04 | Capabilities of an `ACTIVE` agent MUST be discoverable through the existing Registry discovery |
| FR-05 | Declaring a capability MUST NOT permit any action |
| FR-06 | Every commitment MUST pass a deterministic check first: counteroffer, acceptance and order as buyer; offer, agreement and order confirmation as seller |
| FR-07 | An amount above the purchase maximum or below the sale floor MUST never be committed. A missing limit MUST refuse |
| FR-08 | An item MUST NOT be sold twice: the first confirmed order takes the stock; later ones are refused (`INSUFFICIENT_STOCK`) |
| FR-09 | The seller side MUST act only for the verified caller of that negotiation |
| FR-10 | The assistant MUST NOT negotiate with itself |
| FR-11 | Buyer and Seller examples MUST behave as before |
| FR-12 | All output MUST say that goods, payment and delivery are simulated |

## 5. Architecture and data model

One process, one identity, two sides:

```mermaid
flowchart LR
  owner([Owner]) -->|limits file| policy
  subgraph pa [Personal Assistant - one Agent ID, one key]
    policy[Deterministic policy]
    buy[Buyer side: createBuyer]
    sell[Seller side: createSeller + handlers]
    policy --> buy
    policy --> sell
  end
  buy -->|signed requests| shop[Laptop shop agent]
  other[Second-hand buyer agent] -->|signed requests| sell
  buy & sell -.->|lookups| reg[Registry]
```

Four separate things:

| Concept | Meaning | Kept where |
|---|---|---|
| Identity | Who: Agent ID, owner, key, lifecycle | Registry |
| Capability | What it advertises it can do | Agent Card, indexed by the Registry |
| Transaction role | Buyer or seller in one negotiation and its order | Participants' records |
| Authorization | Whether this action is allowed now | Acting agent's policy, outside any model |

**Capability identifiers**

- A capability is an A2A card skill; its identifier is the skill `id` (1–128 characters, unique in the card).
- AEN names are short kebab-case: `buy`, `sell`, `discover`, `negotiate`, `manage-orders`.
- Others should use a reverse-domain prefix (`com.example.repair`).
- A new incompatible meaning gets a new identifier (`sell.v2`). No version field.
- Tags narrow discovery (`laptops`).
- `grocery-price-negotiation` stays what it is today: "accepts negotiation requests as a seller". Its name is
  misleading for laptops (open decision 2).

Only that skill changes behaviour. The five names above are advertisements; nothing reads them to permit
anything. `discover`, `negotiate` and `manage-orders` are behaviours others are unlikely to search for
(open decision 3).

**Transaction participant** (no new store or protocol field): Agent ID; the transaction is the
`negotiationId` and its order; role from the side that handles it (`Session.sellerAgentId` as buyer,
`SellerContext.callerAgentId` as seller); authorization context as the local policy decision and its reason.

**Minimum commerce data** (local to the assistant and the demo counterparts):

| Data | Fields |
|---|---|
| Item for sale | `productId`, name (including condition), unit, list price, floor price, stock (1) |
| Wanted item | `productId`, quantity (1), seller tag, target price, maximum price |

Prices are USD cents. **There is no way to ask a seller what it sells:** a quote names a `productId` the buyer
already knows. The demo configures the identifiers on both sides (open decision 4).

## 6. SDK and API proposal

### Already there, expected to work unchanged

`register`, `requestVerification`, `agentStatus`; `createBuyer` (`quote`, `counter`, `accept`, `reject`,
`placeOrder`, `orderStatus`, `cancelOrder`); `createSeller` with `SellerHandlers` (`negotiate`, `getTask`,
`cancel`, `order`); `selectSeller` (excludes itself); `serveAgent`, which serves any card object.

A seller receives orders and answers for them; it cannot create or cancel an order on the buyer's behalf.
Negotiation is always started by the buyer.

### Proposed additions (examples, not code)

```ts
// Card composition: one builder, no agent types. Existing builders become wrappers with identical output.
export interface Capability {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
}
export function buildAgentCard(
  identity: CardIdentity,
  options: {
    readonly capabilities: readonly Capability[];
    /** Present if the agent accepts negotiations: adds the existing skill and required extensions. */
    readonly receives?: SellerSkill;
  },
): Record<string, unknown>;

// Inspection: what a discovered agent advertises.
export function capabilitiesOf(profile: ActiveProfile): readonly Pick<Capability, 'id' | 'tags'>[];

// Authorization (phase 4).
export type Action =
  | { kind: 'buy.counter' | 'buy.accept' | 'buy.order'; counterparty: string; productId: string;
      quantity: number; unitPriceCents: number }
  | { kind: 'sell.offer' | 'sell.agree' | 'sell.confirm'; counterparty: string; productId: string;
      quantity: number; unitPriceCents: number };
export type Decision =
  | { outcome: 'ALLOW' }
  | { outcome: 'REFUSE' | 'ASK_OWNER'; reason: string };
export interface ActionPolicy {
  decide(action: Action): Decision | Promise<Decision>;
}
```

```ts
// Usage in the assistant
const card = buildAgentCard(identity, {
  capabilities: [BUY, SELL, DISCOVER, NEGOTIATE, MANAGE_ORDERS],
  receives: { name: 'Sells second-hand items', description: '…', tags: ['laptops', 'used'] },
});
const seller = createSeller({ ...sellerDeps, handlers: shopHandlers(policy, items) });
await serveAgent({ port: home.port, host: home.host, card, seller });

const buyer = createBuyer({ ...home, ...(await agentCredentials(home)) });
```

No `createAgent` type is needed for phase 1.

### Capability changes (phase 3, not decided)

The limitation: the Registry indexes skills only at activation, and an `ACTIVE` agent is re-verified only by
changing its origin.

**Option A, owner-approved card refresh:**

1. The agent serves an updated card.
2. The owner asks for a **preview**: the Registry fetches and validates the card and returns added and removed
   capabilities with the card's digest. Nothing changes.
3. The owner **approves that digest**.
4. The Registry fetches again, requires the same digest, adopts the card and capability set, keeps the agent
   `ACTIVE` with the same ID and key.
5. It records an audit event with the added and removed identifiers.

Approving a digest matters: otherwise the card could change between review and adoption.

**Option B, owner submits a capability list** to the Registry.

| | A: card refresh | B: submitted list |
|---|---|---|
| D-011, card is authoritative | Kept | Broken: the list and the card can disagree |
| Owner authorization | Explicit, per digest | Explicit |
| Shows the runtime really serves it | Yes | No |
| Egress and worker work | Needed | None |
| Simplicity | Preview, approve, worker job | One write |

**Recommendation: A.**

| Check | Effect of A |
|---|---|
| D-055 to D-060 (keys, recovery, origin change) | Unchanged: no key, identity or origin change |
| D-058 live card check before each message | Unchanged |
| Origin verification | Relies on the earlier DNS proof. The domain may have changed hands since (open decision 5) |
| D-018 audit | **Needs extension:** new event type, and a place for added and removed identifiers; the table has no free-form field |
| Feature 001 | **Amendment:** same-origin refresh is now out of scope (and C-013) |
| A stolen owner credential | Can adopt only what the origin already serves |

This needs the owner's approval as a new decision record before any work.

## 7. Agent Card and Registry implications

| Topic | Phase 1 | Later |
|---|---|---|
| Card | Seller-type card plus the extra skills. A card with the negotiation skill must keep the signed-request and negotiation extensions | `buildAgentCard` (phase 2) |
| Registration | No change. Skills are read at activation | — |
| Discovery | No change: `GET /v1/agents?skillId=&tag=` (one of each; two capabilities need two queries) | Only if a scenario needs more |
| Signing key, proof of possession, AEN-Signature | No change | — |
| Existing agents | Cannot add capabilities without phase 3, except by re-registering | — |

**New Registry APIs, phase 3 only** (names are placeholders): `POST /v1/agents/{agentId}/capability-previews`
and `POST /v1/agents/{agentId}/capability-updates` (owner authentication, idempotency key, rate limit).

## 8. Authorization model

`buy` does not authorize spending, and `sell` does not authorize accepting any offer. A valid signature proves
who asked, not that the request is allowed.

| Layer | Question | Phase 1 | Later |
|---|---|---|---|
| Owner authorization | Did the owner allow this kind of action for this item? | An entry in the limits file | Owner approval flow (`ASK_OWNER`) |
| Action policy | Is this action allowed now? | Checks in the example's code | `ActionPolicy` in the SDK (phase 4) |
| Spending limit | How much may it pay, per item and in total? | Maximum per item | Totals and periods |
| Offer acceptance limit | What may it accept when selling? | Floor price and stock | Per-counterparty rules |
| Payment authorization | May money move? | **Not applicable: no payment exists** | Separate feature (AP2, x402); never implied by the above |

- A counteroffer is a commitment, because the seller may agree to it: check it like an acceptance.
- On `ASK_OWNER` in phase 1 the assistant prints the request and commits nothing.
- Limits are never taken from a counterpart's message, card or description.

## 9. Personal Assistant demo flow

Three agents on the local network, each with its own owner, port and key: **assistant**, **laptop shop**
(sells), **second-hand buyer** (buys). Goods are fictional; nothing is paid or delivered.

1. Start the local network; register and verify the three agents.
2. **A, assistant as buyer:** it searches for the negotiation skill with tag `laptops`, picks the shop,
   negotiates for `laptop-new` within its maximum, places an order and reads its status.
3. **B, assistant as seller:** `laptop-old` is in its items with a floor. The second-hand buyer finds the
   assistant by skill and tag, negotiates, and places an order. The assistant confirms and marks it sold.
4. **Proof of one identity:** print the Agent ID and key ID used in A and B; the Registry shows one
   registration with both `buy` and `sell`.
5. **Proof of limits:** a price above the maximum and an offer below the floor are both refused.

The existing seller has a fixed oat catalog and the buyer strategy is written for oat prices, so the two
counterparts live in the new example folder rather than changing them.

## 10. Compatibility and migration

- No protocol, Registry, database or identity change in phase 1. No migration.
- Existing registrations, keys and examples keep working.
- The assistant receives requests, so it needs a reachable origin and receiver limits; SEC-2 and T21
  ([threat model](../security/THREAT_MODEL.md)) apply to it.
- A seller search may now return personal assistants. `tag` narrows results; only the 10 lowest qualifying
  Agent IDs are checked (D-065).
- `examples/e2e` keeps its current journey.
- State in the examples is in memory: a restart loses negotiations, orders and "sold". State this in the demo.

## 11. Implementation phases

Sizes are relative (S, M, L). File paths are expected, not fixed.

This order follows the request. It differs from the earlier architecture note, which put authorization before
capability refresh: here phase 1 carries **hard limits in the example**, and phase 4 generalizes them.

| Phase | Scope | Likely files | API | Database | Tests | Depends on | Size |
|---|---|---|---|---|---|---|---|
| 1 | One agent in both roles; demo; limits in the example | `examples/personal-assistant/` (new), `examples/e2e/test/`, `scripts/`, root `package.json`, guide. SDK only if the first test shows a gap | None | None | Section 12, phase 1 | Decisions 1–4 | M |
| 2 | Capability names; `buildAgentCard`, `capabilitiesOf` | `packages/protocol` (constants), `packages/agent-sdk/src/card.ts` | SDK only | None | Card output, compatibility | 1 | S |
| 3 | Owner-approved refresh and audit | Registry `domain/`, `api/`, `worker/`; OpenAPI; SDK and CLI command | Two owner operations | New migration: event type, added and removed IDs | Section 12, phase 3 | 2; a new decision; Feature 001 amendment | L |
| 4 | `ActionPolicy` and limits in the SDK | `packages/agent-sdk`, examples | SDK only | None in the Registry | Every action kind; bypass attempts | 1 | M |
| 5 | Commerce profiles and listings | To be specified | New | New | — | A demo that needs it (D-011) | L |

**Phase acceptance**

1. AC-01 to AC-08 (section 13).
2. Old builders produce identical cards; a composed card registers, activates and is found by each capability.
3. A change is adopted only for the approved digest, keeps ID and key, is audited; non-owners and changed
   cards are refused.
4. No SDK path commits an amount the policy refused; with no policy configured, commitments are refused.
5. Specified when started.

## 12. Test strategy

All tests run locally with simulated sign-in and DNS; no money, no external network.

**Phase 1**

- **First task:** an end-to-end test that one agent both buys and sells. It confirms or disproves the claim
  that no SDK change is needed.
- Journey: scenarios A and B against a real local Registry and separate processes.
- Concurrency: A and B at once; two buyers, one laptop, exactly one order.
- Limits: above maximum, below floor, missing limit, counteroffer above maximum.
- Authorization: another agent cannot read, order or cancel a negotiation that is not its own.
- Retries: a resent message has one effect.
- Regression: the existing suites and check scripts.

**Phase 3:** digest mismatch, card invalid or unreachable, non-owner, deactivated agent, concurrent
approvals, idempotent retry, audit contents, discovery before and after.

## 13. Acceptance criteria (phase 1)

- [ ] AC-01: scenarios A and B complete with the same Agent ID, key ID and registration.
- [ ] AC-02: the assistant's role differs between A and B, shown in the output.
- [ ] AC-03: discovery by `buy`, by `sell`, and by negotiation skill with tag `laptops` returns it.
- [ ] AC-04: no commitment above the maximum or below the floor, including counteroffers.
- [ ] AC-05: the old laptop is sold at most once.
- [ ] AC-06: buyer and seller examples and the existing tests pass unchanged.
- [ ] AC-07: one documented command sequence runs the demo from a fresh clone.
- [ ] AC-08: output and documentation label goods, payment and delivery as simulated.

## 14. Open decisions

All need the owner. "Proposed" is what this document assumes.

| # | Question | Proposed | Blocks |
|---|---|---|---|
| 1 | Is a fixed, in-memory item list with limits in a local file enough for the demo? | Yes | Phase 1 |
| 2 | Keep the skill `grocery-price-negotiation` for laptops, or add a generic one (needs selection and card changes)? | Keep in phase 1; rename by addition in phase 2 | Phase 1 |
| 3 | Advertise all five capabilities, or only `buy` and `sell`? | All five, as in the request; revisit in phase 2 | Phase 1 |
| 4 | Is a pre-agreed `productId` acceptable? | Yes for phase 1 | Phase 1 |
| 5 | Refresh by approved card digest (A), and is a new DNS proof needed? | A, without a new proof | Phase 3 |
| 6 | May anything besides the owner change capabilities? | No | Phase 3 |
| 7 | How is the owner asked for approval (`ASK_OWNER`), and how is it recorded? | Not proposed | Phase 4 |
| 8 | Does removing a capability affect open negotiations and orders? | No; new ones are refused by the agent | Phase 3 |

The request's example ID `aen:agent:personal-assistant` is illustrative: Agent IDs are assigned by the
Registry (D-010), and this design keeps that.
