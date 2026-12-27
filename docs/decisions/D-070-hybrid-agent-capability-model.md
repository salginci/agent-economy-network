# D-070 — Hybrid Agent Capability Model

**Status:** Accepted direction (owner, 2026-12-27; "Option C"). **Only a first step is implemented** (one Agent buying and selling,
Feature 008 and D-071); the rest of this record is not. The
data model, identifiers and sequence in [HYBRID_CAPABILITY_MODEL.md](../architecture/HYBRID_CAPABILITY_MODEL.md)
are proposals until a feature specification approves them.

## Context

The demo and examples are written as a buyer and a seller (or a Personal Agent and a Market Agent). A real
participant does both: a personal assistant buys a new laptop and sells the old one. Buyer and seller must not
become identity types.

## Decision

1. **Generic identity.** An Agent is one independent economic actor: one canonical AEN Agent ID, one owner, its
   own signing key and lifecycle. There are no buyer or seller Agent types.
2. **Declared at creation.** Initial capabilities are declared when the agent is created and registered.
3. **Many at once, and changeable.** An agent may have several capabilities. They may be added or removed after
   registration.
4. **Authorized and audited updates.** Only the owner, or a mechanism the owner authorized, changes
   capabilities. Each change is auditable.
5. **Discoverable.** The Registry exposes capabilities of `ACTIVE` agents.
6. **Roles belong to transactions.** Buyer, seller, requester and provider are set explicitly per transaction.
7. **Capability is not authorization.** A capability advertises what an agent can do; a transaction role says
   what it is doing; authorization decides whether an action is permitted. Payment authorization and spending
   limits are further, separate controls. Advertising `buy` or `sell` never authorizes a financial
   transaction. Authorization is enforced by deterministic code, never by model output.
8. **Authentication unchanged.** AEN-Signature, key registration and proof of possession are unchanged. A
   signature proves which agent sent a request, not that it may perform the action.
9. **Google Agent Identity** (initial demo) identifies a workload and maps to one Agent ID. It neither carries
   nor grants capabilities.
10. **Provider independence.** Capabilities do not depend on a cloud, runtime or LLM provider.

The capability names `buy`, `sell`, `negotiate`, `discover`, `manage-orders`, `provide-service` and
`request-service` are illustrative. No taxonomy is decided.

## Related decisions

| Record | Relation |
|---|---|
| D-002, D-010 | Kept: canonical Agent ID and lifecycle |
| D-003, D-011 | Kept: capabilities are technical metadata; offerings, prices and terms stay commercial |
| D-028 | Kept: discovery by skill ID and tag |
| D-054, D-064 | Kept: signed requests; one receiver per Agent ID |
| D-058 | Kept: Google identity beside AEN-Signature; the live card check still precedes every message |
| D-018 | **Needs extension:** the audit record has no capability-change event |
| D-047 | Kept: orders already name a buyer and a seller Agent ID |
| D-053, D-065 item 5 | Not in conflict: they name roles and examples of one demonstration |

## Conflicts with what exists

This record amends none of the following. Each needs an explicit decision when the feature is specified.

| # | Existing rule | Conflicts with | Proposed resolution |
|---|---|---|---|
| 1 | Feature 001: skills are rebuilt only at activation; an `ACTIVE` agent is re-verified only by changing its origin; same-origin refresh is out of scope | Item 3 | Add an owner-authorized capability refresh |
| 2 | D-011: the Agent Card is authoritative, and registration declares no capabilities. The card is served by the runtime, not approved per change by the owner | Items 2 and 4 | Keep the card as the source; the owner authorizes when the Registry adopts it |
| 3 | Skill `grocery-price-negotiation` means "accepts negotiation requests as a seller"; Feature 002 C-005 gives buyers no skills | A generic `negotiate` or `buy` capability | Keep the identifier and its meaning; add new ones beside it |
| 4 | `services/agents`: separate Personal and Market processes with role-specific stores | One identity doing both | Build the combined agent on the SDK; leave `services/agents` as specialised agents |

## Alternatives

- **A: fixed Agent types** (buyer, seller). Rejected: one participant would need two identities.
- **B: capabilities fixed at registration.** Rejected: any change would need a new identity or a new origin.
- **C: hybrid** (chosen): declared at registration and changeable under authorization.

## Consequences

- Buyer and seller examples stay, as specialised agents.
- The Registry needs a way to update capabilities and audit the change; the SDK needs to compose them.
- A combined agent receives requests, so it needs a public endpoint and receiver protections.
