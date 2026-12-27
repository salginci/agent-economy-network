# Hybrid Capability Model

Architecture for [D-070](../decisions/D-070-hybrid-agent-capability-model.md). The principles there are
accepted. What this document says about data, interfaces and sequence was written as a proposal; only the part
listed below is implemented.

| | Content |
|---|---|
| **Implemented** ([Feature 008](../../specs/008-multi-capability-assistant/spec.md), D-071) | One agent that buys and sells with one identity; several capabilities declared at registration; the `commerce-negotiation` identifier; the Personal Assistant example with price and stock limits in its own code |
| **Accepted direction** (D-070) | One economic actor, roles per transaction, capabilities that authorize nothing, changes only under owner authorization and with an audit record |
| **Deferred** | Capability names in `packages/protocol`; an SDK card builder; an authorization and spending-limit policy in the SDK; capability refresh with its API, audit event and migration; commercial listings |

The tables below describe the state before Feature 008.

## 1. The model

Four questions, four answers:

| Question | Concept | Where it lives |
|---|---|---|
| Who is it? | Agent: ID, owner, signing key, lifecycle | Registry |
| What can it do? | Capabilities | Declared by the agent, adopted by the Registry under owner authorization |
| What is it doing now? | Role in one transaction | The transaction's records at each participant |
| May it do this? | Authorization, spending limits | The acting agent's and the receiving agent's own deterministic policy |

```mermaid
flowchart LR
  owner([Owner]) -->|authorizes changes| reg[Registry: Agent ID, key, capabilities]
  agent[Agent runtime] -->|declares in its Agent Card| reg
  agent -->|takes part as buyer or seller| tx[Transaction]
  policy[Owner policy and limits] -->|allows or refuses each action| tx
```

### Conceptual records

| Record | Fields | Today |
|---|---|---|
| Agent | Agent ID, owner, public signing key, lifecycle state, declared capabilities | All exist |
| Capability | identifier, description, optional version, discovery metadata (tags) | An A2A card **skill**: `id`, `name`, `description`, `tags`. The Registry indexes `id` and `tags` |
| Capability update | Agent ID, added, removed, who authorized it and how, time | Does not exist |
| Transaction participant | Agent ID, transaction ID, role, capability used, authorization context | Orders hold `buyerAgentId` and `sellerAgentId`; a seller's negotiation holds the verified caller |

Proposals that avoid new concepts:

- **A capability is an A2A skill;** its identifier is the skill `id`. No second capability list.
- **A version**, when needed, is part of the identifier.
- **A transaction ID** is the existing negotiation and its order. No new identifier.
- **Role and authorization context are local records.** The Registry does not store transactions, limits or
  permissions, and a request does not claim its own role: the receiver derives it from the message type and
  the stored participants, and checks the verified caller against them.

## 2. Scenario: a personal assistant

One agent, one Agent ID, one signing key. It declares capabilities for buying and selling.

| Step | Assistant's role | Discovery | Authorization |
|---|---|---|---|
| Buys a new laptop | Buyer | Finds agents whose capability and tags match selling laptops | Owner's spending limit; approval as the owner requires |
| Offers the old laptop | Seller | Others find the assistant by its selling capability and tags | Owner approves offering this item and its floor price |
| Negotiates with prospective buyers | Seller | — | Each offer checked against the floor price and stock |
| Manages both orders | Buyer in one, seller in the other | — | Each order operation: verified caller must be the recorded counterparty |

- The two transactions have separate records and roles; the identity is the same.
- Advertising "sells laptops" commits it to nothing: it can refuse any request.
- A compromised or instructed model cannot exceed the limits, because code outside it enforces them.
- It never negotiates with itself (the SDK already refuses this).
- **Gap:** "the old laptop" is a listing (item, price, condition). That is commercial data (D-003, D-011), and
  AEN has no commerce profile yet. Today others could find the assistant only by capability and tags.

## 3. Compatibility and impact

### Already compatible

- Identity, key registration, proof of possession and AEN-Signature have no notion of buyer or seller.
- The Registry already stores several skills per agent and filters by skill ID or tag.
- The receiver authorizes by the verified caller's ID, not by an agent type.
- Orders already name both participants.

### Impact

| Area | Today | Needed | Size |
|---|---|---|---|
| Registry data | `agent_skill`, rebuilt at activation | Update path for `ACTIVE` agents | Medium |
| Registry audit | Closed list of event types, no free-form field (D-018) | Capability-change event recording added and removed IDs: a migration | Small |
| Registry API | No capability update operation | One owner operation, for example "refresh capabilities", in OpenAPI; asynchronous like verification | Medium |
| Discovery API | `skillId`, `tag` | **None** for the first step | — |
| Agent Card | `buildSellerCard` (one negotiation skill, required extension) or `buildBuyerCard` (no skills) | A builder that composes several capabilities and the extensions they need | Small |
| SDK buyer and seller | `createBuyer`, `createSeller` | Test and document one agent using both | Small |
| SDK selection and status | `selectSeller`; `NOT_A_SELLER`; "seller" inferred from the negotiation skill | Keep; describe as "has the negotiation capability" | Small |
| SDK authorization | **No spending limit or action policy in the SDK** (`services/agents` Personal Agent has `buyer_limit`) | A deterministic policy hook before an agent commits to a purchase or sale | Medium; required before an assistant acts for a user |
| Examples | Buyer, seller | Keep both; add a personal assistant | Medium |
| `services/agents` | Role-specific processes and stores | No change | — |
| Protocol | Negotiation and order extensions | No change. Services would need their own contracts later | — |

**Buyer example:** an agent with buying capabilities only. **Seller example:** selling capabilities only.
**Personal assistant:** both. All three are the same kind of Agent.

**Public endpoint:** an agent that accepts requests needs a reachable, verified origin and receiver limits.
SEC-2 and T21 ([threat model](../security/THREAT_MODEL.md)) then apply to a personal assistant too.

### Capability refresh: proposed shape

The owner asks the Registry to re-read the live card from the **already verified origin**. The Registry
validates it, replaces the capability index, and records what was added and removed. The agent stays `ACTIVE`
with the same ID and key. This keeps D-011 (card is authoritative) and gives owner authorization (D-070 item 4).
The Registry copy may be briefly older than the card; the live card check before each message (D-058) already
protects the sender.

Alternative: the owner sends the capability list to the Registry. It is more explicit, but creates a second
source of truth beside the card.

## 4. Proposed implementation sequence

A future feature (Spec Kit: specify, clarify, plan, tasks, analyze, implement). Each phase is usable alone.

| Phase | Work | Changes Registry? |
|---|---|---|
| 0 | Settle the open questions; specify; record amendments for D-070 conflicts 1–3 | No |
| 1 | Capability identifiers and their meaning, in `packages/protocol` | No |
| 2 | SDK card composition; one agent that buys and sells; personal assistant example and end-to-end test. Capabilities are fixed at registration in this phase | No |
| 3 | Deterministic authorization and spending-limit policy in the SDK | No |
| 4 | Owner-authorized capability refresh: API, audit event, migration, SDK command | Yes |
| 5 | Discovery improvements and commercial listings, if a scenario needs them | Yes |

Phase 3 must precede any payment work.

## 5. Open questions

1. Is "read the card again, on the owner's request" the right update mechanism, or an owner-supplied list?
2. Does a refresh need a new domain proof, or is the verified origin enough?
3. What "appropriately authorized mechanism" besides the owner may change capabilities?
4. Who defines identifiers: AEN only, or anyone using namespaced identifiers?
5. Should `negotiate`, `discover` and `manage-orders` be advertised at all? They describe how an agent works
   more than what another agent would search for.
6. Does removing a capability affect open negotiations and orders? Proposed: no; they are honoured, and new
   ones are refused by the agent.
7. Where do listings (the old laptop) live until a commerce profile exists?
8. When the owner's approval is needed per action, how is it asked and recorded?
