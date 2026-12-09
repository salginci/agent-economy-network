# Feature Specification: Agent Registration & Discovery

**Feature ID:** 001  
**Status:** Draft — clarification required  
**Priority:** P0 foundation capability  
**Target:** Initial AEN live demonstration

## 1. Problem statement

AEN's economic scenarios require independently operated agents to find one another and establish a protocol-level interaction. Before negotiation, commerce, or payments can happen, an agent owner needs a way to register an agent and make its technical identity and capabilities discoverable to other participants.

The current repository describes this capability architecturally but does not yet define testable behavior or an implementation contract.

## 2. Goal

Allow an authenticated agent owner to register and maintain an AEN agent profile, and allow another participating agent or user to discover eligible agents and retrieve the public information needed to initiate an A2A interaction.

The AEN Agent ID is the canonical identity. External registry IDs and runtime endpoints are attributes or mappings associated with that identity.

## 3. In scope

- Create an AEN agent record for an authenticated owner.
- Generate and return a stable, unique AEN Agent ID.
- Store the minimum technical profile required for discovery.
- Associate an A2A Agent Card URL with the registered agent.
- Track registration and verification lifecycle state.
- Allow an owner to read, update, and deactivate agents they own.
- Allow consumers to search discoverable agents using declared capabilities.
- Return only information intended for public discovery.
- Provide deterministic validation and authorization behavior.
- Record important registration, verification, and lifecycle events.

## 4. Out of scope

- User sign-up, identity-provider selection, and full owner account management.
- Google Cloud Agent Registry publishing or synchronization.
- Google Agent Gateway traffic governance.
- Commerce catalog, product inventory, pricing, negotiation, or reputation.
- Wallet creation, wallet custody, payment authorization, and blockchain settlement.
- Full multi-tenant organization administration and delegated owner roles.
- Production-grade trust scoring or agent certification.

These are separate features or future integrations.

## 5. Actors

### Agent Owner

An authenticated human or organization principal that creates and manages one or more agents. The owner identity is supplied by the platform authentication context; callers cannot establish ownership by submitting an arbitrary owner_id.

### Discovering Participant

An AEN participant that searches for agents and reads their discoverable technical profile. The final authentication requirement for discovery is an open question; public and unlisted visibility semantics must be clarified.

### AEN Registry

The service that owns canonical AEN Agent IDs, stores technical registration metadata, applies lifecycle rules, and serves discovery queries.

## 6. User stories

### US-001 — Register an agent (P0)

As an Agent Owner, I want to register an agent with its name, description, A2A Agent Card location, and advertised capabilities so that the agent has a persistent AEN identity.

**Acceptance scenarios**

1. Given an authenticated owner and a valid registration request, when the owner creates an agent, then AEN returns a new stable agent_id and records the agent as awaiting verification.
2. Given a request with missing or invalid required fields, when registration is attempted, then AEN returns a deterministic validation error and creates no active discoverable agent.
3. Given a request containing a caller-supplied owner_id, when registration is attempted, then AEN ignores or rejects that field and associates the record only with the authenticated principal.
4. Given an unauthenticated request, when registration is attempted, then AEN rejects it without creating a record.

### US-002 — Verify and activate an agent (P0)

As an Agent Owner, I want AEN to verify the registered agent endpoint before it becomes discoverable so that consumers receive a usable agent destination.

**Acceptance scenarios**

1. Given an agent awaiting verification, when its Agent Card is successfully validated against the supported A2A profile, then its status can become active.
2. Given an unreachable, malformed, or incompatible Agent Card endpoint, when verification runs, then the agent remains non-discoverable and the failure reason is recorded in a safe, bounded form.
3. Given an agent that has not passed verification, when a consumer searches the registry, then the agent is not returned.
4. Given an agent's endpoint or advertised capabilities change, when the owner requests an update, then the change triggers the verification behavior defined by the approved design before the updated profile is discoverable.

**Important security constraint:** fetching owner-supplied URLs creates an SSRF risk. Verification must not be implemented as an unrestricted server-side HTTP request. The technical plan must define safe outbound-fetch controls, including private/reserved address blocking, redirect handling, DNS resolution/rebinding considerations, timeouts, and response-size limits.

### US-003 — Discover agents by capability (P0)

As a Discovering Participant, I want to search active discoverable agents by declared capability so that I can identify agents able to participate in a scenario.

**Acceptance scenarios**

1. Given active agents with different advertised capabilities, when a consumer searches for a capability, then only matching discoverable agents are returned.
2. Given pending, suspended, or deactivated agents, when a consumer searches, then those agents are excluded.
3. Given no matching agent, when a consumer searches, then AEN returns an empty result with a valid response shape.
4. Given a result set larger than the page limit, when a consumer requests subsequent pages, then results are paginated without duplicate or skipped records under the documented consistency model.

### US-004 — Read an agent's discoverable profile (P0)

As a Discovering Participant, I want to retrieve an agent's public technical profile so that I can decide whether and how to initiate an A2A interaction.

**Acceptance scenarios**

1. Given an active discoverable agent, when its profile is requested, then AEN returns its canonical ID, display metadata, Agent Card reference, advertised capabilities, and lifecycle-safe public fields.
2. Given a non-discoverable or unknown agent ID, when a public profile is requested, then AEN does not disclose private owner or internal registry information.
3. Given a profile response, then it does not include secrets, private keys, internal verification details, or other owner-only fields.

### US-005 — Manage an owned agent (P0)

As an Agent Owner, I want to update or deactivate agents I own so that the registry reflects their current endpoint and lifecycle.

**Acceptance scenarios**

1. Given an authenticated owner and an agent they own, when they update editable profile fields, then AEN records the change and updates the modification timestamp.
2. Given an authenticated owner and an agent they own, when they deactivate it, then the agent is excluded from discovery.
3. Given an authenticated owner attempting to modify another owner's agent, then AEN rejects the operation without changing the record.
4. Given an owner deactivates an agent, then the canonical agent_id is not reassigned to another agent.

## 7. Functional requirements

- **FR-001:** AEN MUST generate a unique, stable, opaque canonical agent_id for each successfully created agent record.
- **FR-002:** AEN MUST associate each record with the authenticated owner principal. A caller-supplied owner identifier MUST NOT grant ownership.
- **FR-003:** Registration MUST capture the minimum required technical profile: display name, Agent Card URL, and advertised capability metadata. The exact schema is finalized during clarification and planning.
- **FR-004:** Newly registered agents MUST be non-discoverable until the approved verification process succeeds.
- **FR-005:** AEN MUST validate Agent Card content against a documented, pinned A2A compatibility profile before activation.
- **FR-006:** Registry verification MUST apply SSRF-safe outbound request controls. Untrusted endpoints MUST NOT gain access to loopback, private, link-local, reserved, or cloud metadata addresses.
- **FR-007:** Discovery MUST return only agents that satisfy the approved active-state and visibility rules.
- **FR-008:** Discovery MUST support capability-based filtering and bounded pagination.
- **FR-009:** Public profile reads MUST exclude owner-only data, secrets, and internal verification details.
- **FR-010:** Only the associated owner or an explicitly authorized delegate may update or deactivate an agent.
- **FR-011:** Deactivation MUST preserve the canonical identity and prevent the agent from appearing in discovery.
- **FR-012:** Important lifecycle transitions MUST produce traceable events without exposing secrets.
- **FR-013:** Validation and authorization failures MUST have deterministic, documented response behavior.
- **FR-014:** State-changing requests MUST define retry/idempotency behavior before implementation.

## 8. Data concepts (logical, not final schema)

| Concept | Description |
|---|---|
| agent_id | Stable canonical AEN identity |
| owner_id | Authenticated owner principal reference |
| display_name | Human-readable agent name |
| description | Human-readable purpose |
| agent_card_url | Location of the agent's A2A Agent Card |
| capabilities | Normalized, searchable capability/skill metadata |
| status | Pending verification, active, suspended, or deactivated |
| visibility | Public or unlisted discovery behavior; semantics to clarify |
| created_at, updated_at | Lifecycle timestamps |
| last_verified_at | Timestamp of successful endpoint/profile verification |

The physical database schema, identifier format, indexes, and exact A2A skill mapping belong in the technical plan.

## 9. Non-functional requirements

- **Security:** enforce owner isolation and safe outbound endpoint verification.
- **Interoperability:** use a documented A2A Agent Card compatibility profile; avoid hard-coding an unversioned assumption.
- **Portability:** registry contracts must not require an agent runtime to run on a particular cloud.
- **Reliability:** transient endpoint verification failure must not accidentally activate an agent.
- **Observability:** lifecycle changes and verification outcomes must be auditable.
- **Performance:** discovery queries must have bounded page sizes and documented filtering semantics. Numeric performance targets remain to be set after initial scale assumptions are clarified.
- **Privacy:** discovery responses disclose only the fields needed to initiate an agent interaction.

## 10. Lifecycle model (proposed)

pending_verification → active → suspended/deactivated

- New registrations start as pending_verification.
- Only verified records are eligible for discovery.
- suspended and deactivated records are excluded from discovery.
- Reactivation and re-verification rules need clarification.
- Status transition authority and audit requirements must be finalized in the plan.

This is a proposed model for review, not an accepted implementation contract yet.

## 11. Open questions for clarification

1. **Owner identity:** What authenticated principal contract should the registry consume in the first demo? Is an existing identity service available, or should this feature use a small development-only owner stub behind an interface?
2. **Agent Card verification:** Which A2A specification/profile and validation level should the first version enforce? Should verification be automatic on registration, owner-triggered, or both?
3. **Discovery visibility:** Should agents be public by default, explicitly public/unlisted, or visible only to authenticated AEN participants?
4. **Capability search:** Should MVP discovery use exact A2A skill IDs only, or also support tags/categories and free-text search?
5. **Update and reactivation:** Which fields can an owner change without re-verification, and what is the expected flow to reactivate a deactivated or suspended agent?

## 12. Definition of Ready

This feature is ready for technical planning when:
- the five questions above have explicit answers or approved defaults;
- actor identity and access boundaries are clear;
- Agent Card compatibility and endpoint verification behavior are selected;
- visibility and capability matching are defined;
- acceptance scenarios are testable without inventing missing behavior.

## 13. Definition of Done

This feature is done when:
- all in-scope user stories are implemented;
- acceptance scenarios have automated or recorded verification evidence;
- owner isolation and SSRF protections are tested;
- discovery excludes non-active and non-discoverable records;
- API and data contracts are documented;
- observability and failure behavior are covered;
- Spec Kit convergence reports no outstanding requirement gaps.
